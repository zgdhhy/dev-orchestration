"""Out-of-tree shared append-only event stream (events.jsonl) for Orca Project Group Chat."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import time

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import avatar as avatar_mod  # noqa: E402
from filelock import group_lock  # noqa: E402

SCHEMA_VERSION = 1
EVENTS_FILENAME = "events.jsonl"
POINTER_FILENAME = ".orca-group.json"

ROLE_ALIASES = {
    **dict.fromkeys(("boss", "user", "human", "老板", "用户", "你"), "boss"),
    **dict.fromkeys(("coordinator", "owner", "lead", "pm", "群主", "主控", "项目经理"), "coordinator"),
    **dict.fromkeys(("advisor", "参谋"), "advisor"),
    **dict.fromkeys(("worker", "executor", "执行", "执行者"), "worker"),
    **dict.fromkeys(("auditor", "reviewer", "审计", "独立审计"), "auditor"),
}
RISK_ALIASES = {
    **dict.fromkeys(("low", "低"), "low"),
    **dict.fromkeys(("standard", "medium", "中"), "standard"),
    **dict.fromkeys(("high", "高"), "high"),
}

CJK_RE = re.compile(r"[\u4e00-\u9fff]")
SAFE_SLUG_RE = re.compile(r"[^A-Za-z0-9_-]+")
MEMBER_REF_RE = re.compile(r"(@?)\{([A-Za-z0-9_-]+)\}")
EMAIL_RE = re.compile(
    r"[^\s@，,。:：、；;！？!（）()\[\]【】《》]+@[^\s@，,。:：、；;！？!（）()\[\]【】《》]+\.[^\s@，,。:：、；;！？!（）()\[\]【】《》]+"
)
MEMBER_FIELDS = (
    "name", "agent", "model", "effort", "worktree",
    "dispatch_id", "session_id", "terminal_id", "status", "tag", "duty", "avatar",
)


def normalize_role(raw):
    key = (raw or "worker").strip().lower()
    if key in ROLE_ALIASES:
        return ROLE_ALIASES[key]
    raise ValueError(f"Unknown member role '{raw}'. Use boss, coordinator, advisor, worker, or auditor.")


def normalize_risk(raw):
    key = (raw or "standard").strip().lower()
    return RISK_ALIASES.get(key, "standard")


def detect_lang(explicit=None, *probes):
    val = (explicit or "").strip().lower()
    if val in ("zh", "zh-cn", "cn"):
        return "zh"
    if val in ("en", "en-us"):
        return "en"
    joined = " ".join(str(p or "") for p in probes)
    return "zh" if CJK_RE.search(joined) else "en"


def canonical_workspace_root(cwd=None):
    """Resolve the shared repo root (via git common dir across worktrees) or canonical cwd."""
    base = Path(cwd).resolve() if cwd else Path.cwd().resolve()
    try:
        proc = subprocess.run(
            ["git", "rev-parse", "--git-common-dir"],
            cwd=base,
            capture_output=True,
            text=True,
            timeout=5,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            common = Path(proc.stdout.strip())
            common = common.resolve() if common.is_absolute() else (base / common).resolve()
            return common.parent if common.name == ".git" else common
    except (OSError, subprocess.SubprocessError):
        pass
    return base


def default_state_root():
    override = os.environ.get("ORCA_GROUP_STATE_ROOT")
    if override:
        return Path(override).expanduser().resolve()
    xdg = os.environ.get("XDG_STATE_HOME")
    base = Path(xdg).expanduser() if xdg else (Path.home() / ".local" / "state")
    return (base / "dev-orchestration").resolve()


def workspace_hash(workspace_root):
    return hashlib.sha1(str(Path(workspace_root).resolve()).encode("utf-8")).hexdigest()[:12]


def resolve_group_dir(explicit_dir=None, cwd=None):
    """Resolve the out-of-tree group directory shared across main and child worktrees."""
    if explicit_dir:
        return Path(explicit_dir).expanduser().resolve()
    env_dir = os.environ.get("DEV_ORCHESTRATION_GROUP_DIR") or os.environ.get("ORCA_GROUP_DIR")
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    root = canonical_workspace_root(cwd=cwd)
    return default_state_root() / "groups" / workspace_hash(root)


def derive_group_slug(raw_id=None, title="", goal=""):
    if raw_id:
        slug = SAFE_SLUG_RE.sub("-", str(raw_id).strip().lower()).strip("-_")[:24]
        if slug:
            return slug
    digest = hashlib.sha1(f"{title}|{goal}|{secrets.token_hex(3)}".encode("utf-8")).hexdigest()[:8]
    return f"grp-{digest}"


def expand_member_refs(text, members_by_id):
    """Expand {id} -> name and @{id} -> @name while preserving '@' mentions intact."""
    if not text or not members_by_id:
        return str(text or "")

    def _sub(match):
        at, mid = match.group(1), match.group(2)
        member = members_by_id.get(mid)
        if not member:
            return match.group(0)
        return f"{at}{member['name']}"

    return MEMBER_REF_RE.sub(_sub, str(text))


def extract_mentions(text, members_by_id):
    """Extract ordered unique member IDs mentioned via '@nickname' or '@id' (ignoring emails)."""
    if not text or not members_by_id:
        return []
    expanded = expand_member_refs(text, members_by_id)
    # Mask email addresses so local@domain never produces false mentions.
    masked = EMAIL_RE.sub(lambda m: " " * len(m.group(0)), expanded)
    candidates = []
    for mid, m in members_by_id.items():
        if m.get("name"):
            candidates.append((m["name"], mid))
        candidates.append((mid, mid))
    candidates.sort(key=lambda pair: len(pair[0]), reverse=True)

    found = []
    seen = set()
    for pos, ch in enumerate(masked):
        if ch != "@":
            continue
        if pos > 0 and re.match(r"[A-Za-z0-9._%+-]", masked[pos - 1]):
            continue
        rest = masked[pos + 1 :]
        for token, mid in candidates:
            if rest.startswith(token):
                after_idx = len(token)
                # For ASCII tokens, ensure word boundary so @w1 does not match @w10.
                if token.isascii() and after_idx < len(rest) and re.match(r"[A-Za-z0-9_-]", rest[after_idx]):
                    continue
                if mid not in seen:
                    seen.add(mid)
                    found.append(mid)
                break
    return found


def _svg_visual_fingerprint(svg_text):
    return re.sub(r"<title>[^<]*</title>", "", svg_text or "", count=1)


def ensure_member_avatar(group_dir, group_id, member, *, lang="zh", avoid_names=None, style="mix", bg_mode="pastel", seed=None):
    """Ensure a member has a stable nickname and distinct SVG avatar under <group_dir>/avatars/."""
    avatars_dir = Path(group_dir) / "avatars"
    avatars_dir.mkdir(parents=True, exist_ok=True)
    prefix = f"gc-{SAFE_SLUG_RE.sub('-', str(group_id).strip().lower()).strip('-_')[:20] or 'group'}"
    mid = member["id"]
    role = member["role"]
    raw_name = str(member.get("name") or "").strip()[:12]

    if role == "boss":
        name = raw_name or ("老板" if lang == "zh" else "Boss")
        av_file = member.get("avatar") or avatar_mod.sanitize_filename(f"{prefix}-{mid}")
        dest = avatars_dir / av_file
        if not dest.is_file():
            parts_data = avatar_mod.load_parts()
            dest.write_text(avatar_mod.render_boss_avatar(parts_data, title=name), encoding="utf-8")
        return name, av_file

    av_stem = f"{prefix}-{mid}"
    av_file = member.get("avatar") or avatar_mod.sanitize_filename(av_stem)
    dest = avatars_dir / av_file
    if dest.is_file():
        existing_name = raw_name or avatar_mod.read_svg_title(dest)
        if not existing_name:
            rng = avatar_mod.random.Random(seed if seed is not None else int(hashlib.sha1(av_stem.encode("utf-8")).hexdigest()[:12], 16))
            existing_name = avatar_mod.pick_short_name(rng, lang=lang, avoid=avoid_names)
        return existing_name[:12] if raw_name else existing_name[:3], av_file

    existing_stems = []
    existing_fingerprints = set()
    for p in sorted(avatars_dir.glob("*.svg")):
        if p.name == av_file or not p.is_file():
            continue
        existing_stems.append(p.stem)
        try:
            existing_fingerprints.add(_svg_visual_fingerprint(p.read_text(encoding="utf-8")))
        except OSError:
            pass

    explicit = {av_stem: raw_name} if raw_name else {}
    targets = existing_stems + [av_stem]
    av_rec = None
    for attempt in range(6):
        attempt_seed = seed if (seed is not None and attempt == 0) else (None if seed is None else f"{seed}-{attempt}")
        if attempt > 0 and dest.is_file():
            try:
                dest.unlink()
            except OSError:
                pass
        report = avatar_mod.generate_batch(
            targets,
            out_dir=avatars_dir,
            style=style,
            seed=attempt_seed,
            bg_mode=bg_mode,
            lang=lang,
            display_names=explicit,
            copy_logos=True,
            skip_existing=True,
        )
        av_rec = report["avatars"][-1]
        if not dest.is_file():
            break
        fp = _svg_visual_fingerprint(dest.read_text(encoding="utf-8"))
        if fp not in existing_fingerprints:
            break

    chosen = raw_name or av_rec["display_name"]
    if avoid_names and chosen in avoid_names and not raw_name:
        rng = avatar_mod.random.Random(secrets.randbits(64))
        chosen = avatar_mod.pick_short_name(rng, lang=lang, avoid=avoid_names)
        svg_text = dest.read_text(encoding="utf-8")
        svg_text = re.sub(r"<title>[^<]*</title>", f"<title>{avatar_mod._xml_escape(chosen)}</title>", svg_text, count=1)
        dest.write_text(svg_text, encoding="utf-8")
    return (chosen[:12] if raw_name else chosen[:3]), av_rec["file"]


def _iter_event_records(path):
    if not path.is_file():
        return
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            stripped = line.strip()
            if not stripped:
                continue
            try:
                evt = json.loads(stripped)
            except json.JSONDecodeError:
                continue
            if isinstance(evt, dict):
                yield evt


def read_events(group_dir, since=0):
    """Read events from events.jsonl (optionally filtering seq > since)."""
    events = []
    for evt in _iter_event_records(Path(group_dir) / EVENTS_FILENAME):
        try:
            if int(evt.get("seq") or 0) > since:
                events.append(evt)
        except (ValueError, TypeError):
            continue
    return events


def _scan_tail(path):
    """Validate the stream tail under lock: reject truncated lines, report missing LF and disband state."""
    if not path.is_file():
        return {"missing_lf": False, "disbanded": False}
    raw = path.read_bytes()
    if not raw:
        return {"missing_lf": False, "disbanded": False}
    missing_lf = not raw.endswith(b"\n")
    lines = raw.split(b"\n")
    tail = next((ln for ln in reversed(lines) if ln.strip()), b"")
    if tail:
        try:
            json.loads(tail.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise ValueError("events.jsonl ends with an invalid or truncated JSON line; refusing to append")
    disbanded = False
    for ln in reversed(lines):
        stripped = ln.strip()
        if not stripped:
            continue
        try:
            obj = json.loads(stripped.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            continue
        etype = obj.get("type") if isinstance(obj, dict) else None
        if etype == "group.disband":
            disbanded = True
            break
        if etype == "group.init":
            break
    return {"missing_lf": missing_lf, "disbanded": disbanded}


def append_event(group_dir, event_type, data, *, event_id=None, ts=None, allow_disbanded=False):
    """Atomically append one versioned event to events.jsonl under the cross-channel group lock."""
    gdir = Path(group_dir)
    gdir.mkdir(parents=True, mode=0o700, exist_ok=True)
    path = gdir / EVENTS_FILENAME
    with group_lock(gdir):
        tail = _scan_tail(path)
        if tail["disbanded"] and not allow_disbanded:
            raise ValueError("Group is disbanded (read-only); refusing to append")
        last_seq = 0
        for parsed in _iter_event_records(path):
            try:
                seq = int(parsed.get("seq") or 0)
            except (ValueError, TypeError):
                continue
            if seq > last_seq:
                last_seq = seq
        evt = {
            "v": SCHEMA_VERSION,
            "seq": last_seq + 1,
            "id": event_id or f"evt_{secrets.token_hex(6)}",
            "ts": int(ts if ts is not None else time.time() * 1000),
            "type": event_type,
            "data": data,
        }
        line = json.dumps(evt, ensure_ascii=False, separators=(",", ":")) + "\n"
        if tail["missing_lf"]:
            line = "\n" + line
        line_bytes = line.encode("utf-8")
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        try:
            os.write(fd, line_bytes)
            os.fsync(fd)
        finally:
            os.close(fd)
        return evt


def reduce_events(events, *, group_dir=None):
    """Replay events.jsonl into a canonical Project Group Chat state snapshot."""
    state = {
        "schema_version": SCHEMA_VERSION,
        "group_dir": str(group_dir) if group_dir else None,
        "active": False,
        "disbanded": False,
        "group_id": None,
        "title": "",
        "announcement_title": "",
        "background": "",
        "goal": "",
        "scope": "",
        "acceptance": "",
        "phase": "",
        "summary": "",
        "risk": "standard",
        "lang": "zh",
        "workspace_root": None,
        "created_at": None,
        "disbanded_at": None,
        "last_seq": 0,
        "members": [],
        "messages": [],
        "decisions": [],
        "receipts": {},
        "dispatches": [],
        "worktrees": [],
    }
    members_map = {}
    member_order = []
    decisions_map = {}
    decision_order = []
    dispatches_seen = set()
    worktrees_seen = set()

    for evt in events:
        seq = int(evt.get("seq") or 0)
        if seq > state["last_seq"]:
            state["last_seq"] = seq
        etype = evt.get("type")
        data = evt.get("data") if isinstance(evt.get("data"), dict) else {}
        ts = evt.get("ts")
        eid = evt.get("id")

        if etype == "group.init":
            state["active"] = True
            state["disbanded"] = False
            state["disbanded_at"] = None
            state["group_id"] = data.get("group_id") or state["group_id"]
            state["title"] = str(data.get("title") or "")
            state["announcement_title"] = str(data.get("announcement_title") or "")
            state["background"] = str(data.get("background") or "")
            state["goal"] = str(data.get("goal") or "")
            state["scope"] = str(data.get("scope") or "")
            state["acceptance"] = str(data.get("acceptance") or "")
            state["phase"] = str(data.get("phase") or "")
            state["summary"] = str(data.get("summary") or "")
            state["risk"] = normalize_risk(data.get("risk"))
            state["lang"] = detect_lang(data.get("lang"), state["title"], state["goal"], state["background"], state["acceptance"])
            state["workspace_root"] = data.get("workspace_root") or state["workspace_root"]
            state["created_at"] = ts
            # Reset timeline cleanly if re-initialized on the same stream file.
            members_map.clear()
            member_order.clear()
            decisions_map.clear()
            decision_order.clear()
            dispatches_seen.clear()
            worktrees_seen.clear()
            state["messages"] = []
            state["receipts"] = {}

        elif etype == "group.rename":
            next_title = str(data.get("title") or "").strip()
            if next_title:
                state["title"] = next_title

        elif etype == "group.update":
            if isinstance(data.get("title"), str) and data["title"].strip():
                state["title"] = data["title"].strip()
            for field in ("announcement_title", "background", "goal", "scope", "acceptance", "phase", "summary"):
                if isinstance(data.get(field), str):
                    state[field] = data[field].strip()
            if data.get("risk"):
                state["risk"] = normalize_risk(data["risk"])

        elif etype == "member.upsert":
            mid = str(data.get("id") or "").strip()
            if not mid:
                continue
            cur = members_map.get(mid)
            if cur is None:
                cur = {"id": mid, "role": normalize_role(data.get("role")), **{k: "" for k in MEMBER_FIELDS}}
                members_map[mid] = cur
                member_order.append(mid)
            elif data.get("role"):
                cur["role"] = normalize_role(data.get("role"))
            for key in MEMBER_FIELDS:
                if key in data and data[key] is not None:
                    cur[key] = str(data[key]).strip()
            if not cur.get("duty") and data.get("task"):
                cur["duty"] = str(data["task"]).strip()
            if cur["dispatch_id"]:
                dispatches_seen.add(cur["dispatch_id"])
            if cur["worktree"] and cur["worktree"] not in ("main", "current", "."):
                worktrees_seen.add(cur["worktree"])

        elif etype == "system.notice":
            state["messages"].append({
                "id": eid,
                "seq": seq,
                "ts": ts,
                "type": "system",
                "text": str(data.get("text") or ""),
            })

        elif etype == "msg.post":
            msg = {
                "id": eid,
                "seq": seq,
                "ts": ts,
                "type": "message",
                "from": str(data.get("from") or ""),
                "text": str(data.get("text") or ""),
                "mentions": list(data.get("mentions") or []),
                "directive": bool(data.get("directive")),
            }
            for opt in ("rationale", "evidence", "card", "meta", "reply_to"):
                if data.get(opt):
                    msg[opt] = data[opt]
            state["messages"].append(msg)

        elif etype == "decision.open":
            did = str(data.get("decision_id") or eid)
            dec = {
                "decision_id": did,
                "id": eid,
                "seq": seq,
                "ts": ts,
                "from": str(data.get("from") or "owner"),
                "title": str(data.get("title") or ""),
                "text": str(data.get("text") or ""),
                "options": [str(o) for o in (data.get("options") or []) if str(o).strip()],
                "gate_id": str(data.get("gate_id") or "").strip() or None,
                "status": "open",
                "choice": None,
                "resolved_by": None,
                "resolved_at": None,
                "note": None,
            }
            if did not in decisions_map:
                decision_order.append(did)
            decisions_map[did] = dec
            state["messages"].append({
                "id": eid,
                "seq": seq,
                "ts": ts,
                "type": "decision",
                "decision_id": did,
                "from": dec["from"],
                "title": dec["title"],
                "text": dec["text"],
                "options": dec["options"],
                "gate_id": dec["gate_id"],
            })

        elif etype == "decision.resolve":
            did = str(data.get("decision_id") or "")
            dec = decisions_map.get(did)
            if dec and dec["status"] == "open":
                dec["status"] = "resolved"
                dec["choice"] = str(data.get("choice") or "")
                dec["resolved_by"] = str(data.get("by") or "boss")
                dec["resolved_at"] = ts
                dec["note"] = str(data.get("note") or "").strip() or None

        elif etype == "delivery.receipt":
            mid = str(data.get("msg_id") or "")
            if mid:
                state["receipts"].setdefault(mid, []).append({
                    "id": eid,
                    "seq": seq,
                    "ts": ts,
                    "target_member_id": data.get("target_member_id"),
                    "target_name": data.get("target_name"),
                    "mode": data.get("mode"),
                    "status": data.get("status"),
                    "detail": data.get("detail"),
                })

        elif etype == "group.disband":
            state["active"] = False
            state["disbanded"] = True
            state["disbanded_at"] = ts
            state["messages"].append({
                "id": eid,
                "seq": seq,
                "ts": ts,
                "type": "system",
                "text": data.get("reason") or ("群聊已解散" if state["lang"] == "zh" else "Project group disbanded"),
            })

    state["members"] = [members_map[mid] for mid in member_order]
    state["decisions"] = [decisions_map[did] for did in decision_order]
    state["dispatches"] = sorted(dispatches_seen)
    state["worktrees"] = sorted(worktrees_seen)
    return state


def load_state(group_dir):
    return reduce_events(read_events(group_dir), group_dir=group_dir)


def _git_info_exclude_paths(root):
    git_path = root / ".git"
    if not git_path.exists():
        return []
    if git_path.is_dir():
        return [git_path / "info" / "exclude"]
    if git_path.is_file():
        try:
            content = git_path.read_text(encoding="utf-8")
            m = re.search(r"^gitdir:\s*(.+?)\s*$", content, re.MULTILINE)
            if m:
                raw_dir = Path(m.group(1))
                git_dir = raw_dir if raw_dir.is_absolute() else (root / raw_dir).resolve()
                paths = [git_dir / "info" / "exclude"]
                commondir_file = git_dir / "commondir"
                if commondir_file.is_file():
                    cd = commondir_file.read_text(encoding="utf-8").strip()
                    if cd:
                        common_dir = Path(cd) if Path(cd).is_absolute() else (git_dir / cd).resolve()
                        common_exclude = common_dir / "info" / "exclude"
                        if common_exclude != paths[0]:
                            paths.append(common_exclude)
                return paths
        except OSError:
            pass
    try:
        proc = subprocess.run(
            ["git", "rev-parse", "--git-path", "info/exclude"],
            cwd=root,
            capture_output=True,
            text=True,
            timeout=3,
        )
        out = proc.stdout.strip()
        if proc.returncode == 0 and out:
            p = Path(out)
            return [p if p.is_absolute() else (root / p).resolve()]
    except (OSError, subprocess.SubprocessError):
        pass
    return []


def write_workspace_pointer(workspace_root, group_dir, group_id, title):
    """Write an immutable read-only Custom Editor trigger pointer and add it to git info/exclude."""
    root = Path(workspace_root).resolve()
    pointer_path = root / POINTER_FILENAME
    payload = {
        "schemaVersion": SCHEMA_VERSION,
        "groupId": group_id,
        "title": title,
        "groupDir": str(Path(group_dir).resolve()),
        "readOnlyPointer": True,
    }
    pointer_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Exclude the pointer from git status (both regular repos and worktree .git files) so tasks.py revision stays clean.
    for exclude in _git_info_exclude_paths(root):
        exclude.parent.mkdir(parents=True, exist_ok=True)
        existing = exclude.read_text(encoding="utf-8") if exclude.is_file() else ""
        if POINTER_FILENAME not in existing.splitlines():
            sep = "" if (not existing or existing.endswith("\n")) else "\n"
            exclude.write_text(existing + sep + POINTER_FILENAME + "\n", encoding="utf-8")
    return pointer_path


def remove_workspace_pointer(workspace_root):
    if not workspace_root:
        return False
    pointer_path = Path(workspace_root).resolve() / POINTER_FILENAME
    if pointer_path.is_file():
        pointer_path.unlink()
        return True
    return False


def archive_existing_group(group_dir):
    """Archive an existing primary group's events.jsonl + avatars into <group_dir>/archive/<ts>-<slug>/."""
    gdir = Path(group_dir)
    events_path = gdir / EVENTS_FILENAME
    if not events_path.is_file():
        return None
    with group_lock(gdir):
        return _archive_existing_group_locked(gdir, prev=load_state(gdir))


def _archive_existing_group_locked(gdir, *, prev):
    events_path = gdir / EVENTS_FILENAME
    prev_id = prev.get("group_id") or "group"
    slug = SAFE_SLUG_RE.sub("-", str(prev_id).strip().lower()).strip("-_")[:20] or "group"
    ts_tag = str(int(prev.get("disbanded_at") or prev.get("created_at") or int(time.time() * 1000)))
    dest = gdir / "archive" / f"{ts_tag}-{slug}-{secrets.token_hex(2)}"
    dest.mkdir(parents=True, mode=0o700, exist_ok=True)
    shutil.move(str(events_path), str(dest / EVENTS_FILENAME))
    src_av = gdir / "avatars"
    if src_av.is_dir():
        dest_av = dest / "avatars"
        dest_av.mkdir(parents=True, mode=0o700, exist_ok=True)
        for m in prev.get("members") or []:
            av_name = m.get("avatar")
            if av_name:
                av_file = src_av / Path(av_name).name
                if av_file.is_file():
                    shutil.copy2(str(av_file), str(dest_av / av_file.name))
    return dest


def clear_group_dir(group_dir):
    gdir = Path(group_dir)
    if not gdir.exists():
        return False
    with group_lock(gdir):
        if gdir.exists():
            shutil.rmtree(gdir)
            return True
    return False
