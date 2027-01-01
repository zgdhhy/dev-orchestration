/** Self-contained Python 3 helper executed remotely via base64 over SSH (no shell interpolation). */
export const REMOTE_PYTHON_SCRIPT = `
import base64, contextlib, fcntl, hashlib, json, os, pathlib, re, secrets, subprocess, sys, time

EV = "events.jsonl"
PTR = ".orca-group.json"
WRITES = {"msg.post", "decision.open", "decision.resolve", "member.upsert", "group.update"}
DEFERRED = {"decision.gate_sync", "delivery.receipt"}
META = {"group.rename"}
AV_RE = re.compile(r"^[A-Za-z0-9._-]+\\.svg$")
SLUG_RE = re.compile(r"[^A-Za-z0-9_-]+")
MAX_AV = 256 * 1024

def out(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False))

def state_root(override):
    if override:
        return pathlib.Path(os.path.expanduser(override)).resolve()
    env = os.environ.get("ORCA_GROUP_STATE_ROOT")
    if env:
        return pathlib.Path(env).expanduser().resolve()
    xdg = os.environ.get("XDG_STATE_HOME")
    base = pathlib.Path(xdg).expanduser() if xdg else (pathlib.Path.home() / ".local" / "state")
    return (base / "dev-orchestration").resolve()

def canon_root(ws):
    base = pathlib.Path(ws).resolve()
    try:
        p = subprocess.run(["git", "rev-parse", "--git-common-dir"], cwd=base, capture_output=True, text=True, timeout=5)
        if p.returncode == 0 and p.stdout.strip():
            c = pathlib.Path(p.stdout.strip())
            c = (base / c).resolve() if not c.is_absolute() else c.resolve()
            return str(c.parent if c.name == ".git" else c)
    except Exception:
        pass
    return str(base)

def ws_hash(root):
    return hashlib.sha1(str(pathlib.Path(root).resolve()).encode("utf-8")).hexdigest()[:12]

def not_symlink(p):
    try:
        if os.path.islink(p):
            raise RuntimeError(f"Refusing symlink: {p}")
    except FileNotFoundError:
        pass

def sig_of(gdir):
    parts = []
    for rel in ("", EV, "avatars"):
        p = os.path.join(gdir, rel) if rel else gdir
        try:
            st = os.stat(p)
            parts.append(f"{rel}:{st.st_dev}:{st.st_ino}:{st.st_size}:{st.st_mtime_ns}:{st.st_ctime_ns}")
        except OSError:
            parts.append(f"{rel}:missing")
    av_dir = os.path.join(gdir, "avatars")
    if os.path.isdir(av_dir) and not os.path.islink(av_dir):
        try:
            for name in sorted(os.listdir(av_dir)):
                if AV_RE.match(name):
                    st = os.stat(os.path.join(av_dir, name))
                    parts.append(f"av:{name}:{st.st_size}:{st.st_mtime_ns}")
        except OSError:
            pass
    return "|".join(parts)

def scan(fp):
    res = {"last_seq": 0, "group_id": None, "init_id": None, "disbanded": False, "client_ids": {}, "missing_lf": False, "tail_bad": False}
    if not os.path.exists(fp):
        return res
    not_symlink(fp)
    raw = pathlib.Path(fp).read_bytes()
    if not raw:
        return res
    if not raw.endswith(b"\\n"):
        res["missing_lf"] = True
    lines = raw.decode("utf-8", errors="replace").split("\\n")
    if lines and lines[-1] == "":
        lines.pop()
    for i, line in enumerate(lines):
        if not line.strip():
            continue
        try:
            evt = json.loads(line)
        except Exception:
            if i == len(lines) - 1:
                res["tail_bad"] = True
            continue
        seq = evt.get("seq")
        if isinstance(seq, int) and seq > res["last_seq"]:
            res["last_seq"] = seq
        t = evt.get("type")
        d = evt.get("data") or {}
        if t == "group.init":
            res["group_id"] = d.get("group_id") or None
            res["init_id"] = evt.get("id") or None
            res["disbanded"] = False
            res["client_ids"] = {}
        elif t == "group.disband":
            res["disbanded"] = True
        cid = evt.get("client_message_id")
        if isinstance(cid, str) and cid:
            res["client_ids"][cid] = evt
    return res

def gkey(gdir, sc):
    if not sc["group_id"] or not sc["init_id"]:
        return None
    return f"{os.path.realpath(gdir)}::{sc['group_id']}::{sc['init_id']}"

@contextlib.contextmanager
def glock(gdir, create=False):
    not_symlink(gdir)
    if create:
        os.makedirs(gdir, mode=0o700, exist_ok=True)
    if not os.path.isdir(gdir):
        raise FileNotFoundError("group_missing")
    fd = os.open(gdir, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        finally:
            os.close(fd)

def append_locked(gdir, etype, data, expected_key=None, cid=None):
    fp = os.path.join(gdir, EV)
    sc = scan(fp)
    if sc["tail_bad"]:
        raise RuntimeError("tail_truncated")
    if (etype in DEFERRED or etype in META) and (not sc["group_id"] or not sc["init_id"]):
        return {"ok": False, "closed": True, "error": "Group is missing"}
    cur_key = gkey(gdir, sc)
    if expected_key is not None and cur_key != expected_key:
        return {"ok": False, "conflict": True, "error": "Group identity changed inside the lock"}
    if (etype in WRITES or etype in DEFERRED) and (not cur_key or sc["disbanded"]):
        return {"ok": False, "closed": True, "error": "Group is disbanded or missing"}
    if cid and cid in sc["client_ids"]:
        return {"ok": True, "idempotent": True, "event": sc["client_ids"][cid], "remoteGroupKey": cur_key}
    evt = {"v": 1, "seq": sc["last_seq"] + 1, "id": f"evt_{secrets.token_hex(6)}", "ts": int(time.time() * 1000), "type": etype, "data": data}
    if cid:
        evt["client_message_id"] = cid
    line = json.dumps(evt, ensure_ascii=False) + "\\n"
    if sc["missing_lf"]:
        line = "\\n" + line
    flags = os.O_WRONLY | os.O_APPEND | (os.O_CREAT if etype == "group.init" else 0) | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(fp, flags, 0o600)
    try:
        os.write(fd, line.encode("utf-8"))
        os.fsync(fd)
    finally:
        os.close(fd)
    sc_after = sc["init_id"] if etype != "group.init" else evt["id"]
    gid_after = sc["group_id"] if etype != "group.init" else data.get("group_id")
    nk = f"{os.path.realpath(gdir)}::{gid_after}::{sc_after}" if (gid_after and sc_after) else None
    return {"ok": True, "idempotent": False, "event": evt, "remoteGroupKey": nk}

def read_avatars(gdir, known):
    av_dir = os.path.join(gdir, "avatars")
    names = []
    blobs = {}
    if os.path.isdir(av_dir) and not os.path.islink(av_dir):
        known_set = set(known or [])
        for name in sorted(os.listdir(av_dir)):
            if not AV_RE.match(name):
                continue
            p = os.path.join(av_dir, name)
            if os.path.islink(p) or not os.path.isfile(p):
                continue
            names.append(name)
            if name not in known_set:
                try:
                    raw = pathlib.Path(p).read_bytes()
                    if len(raw) <= MAX_AV:
                        blobs[name] = base64.b64encode(raw).decode("ascii")
                except OSError:
                    pass
    return names, blobs

def git_exclude(root):
    gp = os.path.join(root, ".git")
    if os.path.isdir(gp):
        return os.path.join(gp, "info", "exclude")
    if os.path.isfile(gp):
        txt = pathlib.Path(gp).read_text(encoding="utf-8", errors="ignore")
        m = re.search(r"^gitdir:\\s*(.+?)\\s*$", txt, re.M)
        if m:
            gd = m.group(1)
            if not os.path.isabs(gd):
                gd = os.path.normpath(os.path.join(root, gd))
            return os.path.join(gd, "info", "exclude")
    return None

def main():
    req = json.loads(sys.stdin.read() or "{}")
    op = req.get("op")
    if op in ("resolve_and_sync", "stat"):
        ws = req["workspace_path"]
        sr = state_root(req.get("state_root"))
        cr = canon_root(ws)
        gdir = str(sr / "groups" / ws_hash(cr))
        sig = sig_of(gdir)
        exists = os.path.isfile(os.path.join(gdir, EV))
        if op == "stat":
            return out({"ok": True, "canonicalRoot": cr, "groupDir": gdir, "sig": sig, "exists": exists})
        prev_sig = req.get("prev_sig")
        changed = (prev_sig != sig)
        resp = {"ok": True, "canonicalRoot": cr, "groupDir": gdir, "sig": sig, "exists": exists, "changed": changed, "avatarNames": [], "remoteGroupKey": None, "groupId": None, "initEventId": None}
        if exists:
            sc = scan(os.path.join(gdir, EV))
            resp["remoteGroupKey"] = gkey(gdir, sc)
            resp["groupId"] = sc["group_id"]
            resp["initEventId"] = sc["init_id"]
            if changed:
                resp["eventsContent"] = pathlib.Path(os.path.join(gdir, EV)).read_text(encoding="utf-8")
            names, blobs = read_avatars(gdir, req.get("known_avatars") or [])
            resp["avatarNames"] = names
            if blobs:
                resp["avatars"] = blobs
        return out(resp)

    gdir = req["group_dir"]
    if op == "append_event":
        try:
            with glock(gdir, create=(req.get("type") == "group.init")):
                return out(append_locked(gdir, req["type"], req.get("data") or {}, req.get("expected_group_key"), req.get("client_message_id")))
        except FileNotFoundError:
            return out({"ok": False, "closed": True, "error": "Group directory missing"})
    if op == "resolve_decision":
        try:
            with glock(gdir):
                fp = os.path.join(gdir, EV)
                sc = scan(fp)
                ck = gkey(gdir, sc)
                if req.get("expected_group_key") is not None and ck != req.get("expected_group_key"):
                    return out({"ok": False, "conflict": True, "error": "Group identity changed inside the lock"})
                if not ck or sc["disbanded"]:
                    return out({"ok": False, "closed": True, "error": "Group is disbanded or missing"})
                did = req["decision_id"]
                dec = None
                resolved = None
                raw = pathlib.Path(fp).read_text(encoding="utf-8")
                for line in raw.split("\\n"):
                    if not line.strip():
                        continue
                    try:
                        e = json.loads(line)
                    except Exception:
                        continue
                    d = e.get("data") or {}
                    if e.get("type") == "group.init":
                        dec = None
                        resolved = None
                    elif e.get("type") == "decision.open" and d.get("decision_id") == did:
                        dec = d
                        resolved = None
                    elif e.get("type") == "decision.resolve" and d.get("decision_id") == did:
                        resolved = d
                if not dec:
                    return out({"ok": False, "error": f"Unknown decision '{did}'."})
                if resolved:
                    return out({"ok": True, "idempotent": True, "choice": str(resolved.get("choice") or ""), "note": str(resolved.get("note") or "") or None, "remoteGroupKey": ck})
                opts = dec.get("options") or []
                choice = req["choice"]
                if opts and choice not in opts:
                    return out({"ok": False, "error": f"Choice '{choice}' is not one of the decision options."})
                note = req.get("note") or ""
                r = append_locked(gdir, "decision.resolve", {"decision_id": did, "choice": choice, "by": req.get("by") or "boss", "note": note, "gate_id": req.get("gate_id") or ""})
                return out({"ok": True, "idempotent": False, "choice": choice, "note": note or None, "remoteGroupKey": ck} if r.get("ok") else r)
        except FileNotFoundError:
            return out({"ok": False, "closed": True, "error": "Group directory missing"})
    if op == "disband":
        try:
            with glock(gdir):
                fp = os.path.join(gdir, EV)
                sc = scan(fp)
                ck = gkey(gdir, sc)
                if req.get("expected_group_key") is not None and ck != req.get("expected_group_key"):
                    return out({"ok": False, "conflict": True, "error": "Group identity changed inside the lock"})
                gid = sc["group_id"]
                if not gid:
                    return out({"ok": False, "error": "Group is missing"})
                cleared = False
                if not sc["disbanded"]:
                    append_locked(gdir, "group.disband", req.get("data") or {})
                if req.get("clear_state"):
                    not_symlink(fp)
                    slug = SLUG_RE.sub("-", gid.strip().lower()).strip("-")[:20] or "group"
                    av_dir = os.path.join(gdir, "avatars")
                    if os.path.isdir(av_dir) and not os.path.islink(av_dir):
                        for name in os.listdir(av_dir):
                            if name.startswith(f"gc-{slug}-") and name.endswith(".svg"):
                                af = os.path.join(av_dir, name)
                                if not os.path.islink(af) and os.path.isfile(af):
                                    os.unlink(af)
                    if os.path.isfile(fp):
                        os.unlink(fp)
                    cleared = True
                for wsp in req.get("workspace_paths") or []:
                    pp = os.path.join(wsp, PTR)
                    try:
                        if os.path.isfile(pp) and not os.path.islink(pp):
                            ptr = json.loads(pathlib.Path(pp).read_text(encoding="utf-8"))
                            if ptr.get("groupId") == gid and os.path.realpath(ptr.get("groupDir", "")) == os.path.realpath(gdir):
                                os.unlink(pp)
                    except Exception:
                        pass
                return out({"ok": True, "cleared": cleared, "remoteGroupKey": ck})
        except FileNotFoundError:
            return out({"ok": False, "error": "Group directory missing"})
    if op == "write_pointer":
        root = os.path.realpath(req["workspace_root"])
        pp = os.path.join(root, PTR)
        not_symlink(pp)
        payload = {"schemaVersion": 1, "groupId": req["group_id"], "title": req["title"], "groupDir": req["group_dir"], "remoteHostId": req["host_id"], "readOnlyPointer": True}
        content = json.dumps(payload, ensure_ascii=False, indent=2) + "\\n"
        flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(pp, flags, 0o600)
        try:
            os.write(fd, content.encode("utf-8"))
        finally:
            os.close(fd)
        exc = git_exclude(root)
        if exc:
            try:
                os.makedirs(os.path.dirname(exc), exist_ok=True)
                cur = pathlib.Path(exc).read_text(encoding="utf-8") if os.path.exists(exc) else ""
                if PTR not in cur.splitlines():
                    sep = "" if (not cur or cur.endswith("\\n")) else "\\n"
                    pathlib.Path(exc).write_text(f"{cur}{sep}{PTR}\\n", encoding="utf-8")
            except Exception:
                pass
        return out({"ok": True, "pointerPath": pp})
    out({"ok": False, "error": f"Unknown op: {op}"})

main()
`

export const REMOTE_COMMAND = `python3 -c 'import base64;exec(base64.b64decode("${Buffer.from(REMOTE_PYTHON_SCRIPT, 'utf8').toString('base64')}").decode())'`
