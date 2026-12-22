"""Scan and safely clean Orca-dispatched worker conversations via Orca lineage + domain DB."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys

MARKER = "You are working inside Orca, a multi-agent IDE. You are a dispatched worker."
DISPATCH_RE = re.compile(r"\bctx_[a-f0-9]+\b")
TASK_RE = re.compile(r"\btask_[a-f0-9]+\b")
PANE_SID_RE = re.compile(r"structured-agent-session-([0-9a-f-]+)")
UUID_JSONL_RE = re.compile(r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$")
ACTIVE_STATES = {"starting", "running", "waiting", "queued", "pending"}
ALL_AGENTS = ("codex", "opencode", "claude", "antigravity", "orca")


def _norm_ts(raw):
    v = float(raw or 0)
    return v / 1000.0 if v > 1e12 else v


def _iso_utc(ts):
    return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if ts and ts > 0 else None


def _extract_ids(text):
    if not isinstance(text, str):
        return None, None
    dm, tm = DISPATCH_RE.search(text), TASK_RE.search(text)
    return (dm.group(0) if dm else None), (tm.group(0) if tm else None)


def _worker_prompt(text):
    if not isinstance(text, str):
        return False
    head = text.lstrip()
    if head.startswith("<USER_REQUEST>"):
        head = head[len("<USER_REQUEST>"):].lstrip()
    return head.startswith(MARKER) and all(_extract_ids(head))


def _record_title(rec, text=""):
    if isinstance(text, str) and text:
        m = re.search(r'"(?:goal|role)"\s*:\s*"([^"]+)"', text)
        if m:
            return m.group(1)[:80]
    for raw in (rec.get("providerConversationTitle"), rec.get("conversationName")):
        val = raw.get("title") if isinstance(raw, dict) else raw
        if isinstance(val, str) and val.strip():
            return val.strip()[:80]
    return "Orca dispatched worker"


def _record_cwd(rec):
    for raw in (rec.get("launchDirectory"), (rec.get("location") or {}).get("workspaceId")):
        if isinstance(raw, str) and raw:
            p = raw.split("::", 1)[1] if "::" in raw else raw
            if Path(p).is_absolute():
                return p
    return None


def _run_json(cmd, cwd=None, timeout=15):
    try:
        p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)
        return json.loads(p.stdout) if p.returncode == 0 and p.stdout.strip() else None
    except (OSError, subprocess.SubprocessError, ValueError):
        return None


def _run_cmd(cmd, entry, cwd=None):
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=30)
    entry["status"] = "ok" if p.returncode == 0 else "failed"
    if p.returncode != 0:
        entry["error"] = (p.stderr or p.stdout).strip()[:200]


def _orca_running_pid(orca_root=None):
    root = Path(orca_root) if orca_root else (Path.home() / ".config" / "orca")
    pids = []
    for path, parse in (
        (root / "orcad.lock", lambda p: json.loads(p.read_text(encoding="utf-8", errors="ignore")).get("pid")),
        (root / "SingletonLock", lambda p: int(os.readlink(p).rsplit("-", 1)[-1]) if p.is_symlink() else None),
    ):
        try:
            pid = parse(path)
            if isinstance(pid, int) and pid > 0:
                pids.append(pid)
        except (OSError, ValueError, AttributeError):
            pass
    for pid in pids:
        try:
            os.kill(pid, 0)
            return pid
        except PermissionError:
            return pid
        except OSError:
            continue
    return None


def _orca_workers_and_lineage(cli=None, dset=None):
    """Fetch Orca worker-list and resolve dispatchId -> orca sessionId via parallel worker-show."""
    path = cli or os.getenv("ORCA_CLI_COMMAND") or shutil.which("orca-ide")
    body = _run_json([path, "orchestration", "worker-list", "--json"]) if path else None
    workers = body.get("result", {}).get("workers") if isinstance(body, dict) and body.get("ok") else None
    if not isinstance(workers, list):
        return set(), None, {}

    active, records = set(), {}
    for w in workers:
        did = w.get("dispatchId") if isinstance(w, dict) else None
        if not isinstance(did, str) or not did:
            continue
        records[did] = None if did in records else w
        if (w.get("liveness") or "").lower() != "exited" or (w.get("state") or "").lower() in ACTIVE_STATES or not w.get("state"):
            active.add(did)

    dids = [d for d, r in records.items() if r is not None and (not dset or d in dset)]
    if not dids:
        return active, records, {}

    def show_one(did):
        res = (_run_json([path, "orchestration", "worker-show", "--dispatch", did, "--full", "--json"], timeout=10) or {}).get("result") or {}
        wk, dp = res.get("worker") or {}, res.get("dispatch") or {}
        sid = next((e["sessionId"] for e in wk.get("effects") or [] if isinstance(e, dict) and isinstance(e.get("sessionId"), str) and e["sessionId"]), None)
        if not sid and isinstance(dp.get("processIncarnation"), str) and dp["processIncarnation"].startswith("structured:"):
            sid = dp["processIncarnation"].split(":", 1)[1].strip() or None
        if not sid and isinstance(dp.get("assigneePaneKey"), str):
            m = PANE_SID_RE.search(dp["assigneePaneKey"])
            sid = m.group(1) if m else None
        return (did, (sid, dp.get("taskId"))) if sid else None

    with ThreadPoolExecutor(max_workers=min(8, len(dids))) as pool:
        lineage = dict(r for r in pool.map(show_one, dids) if r)
    return active, records, lineage


def _read_orca_domain(skip_prompt_sids=None):
    """Read agent_session_records, open tabs, and (optionally) first user prompts from Orca domain DB."""
    orca_root = Path.home() / ".config" / "orca"
    db = orca_root / "agent-session-domain.db"
    if not db.is_file():
        return orca_root, db, {}, set(), {}
    try:
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        if "agent_session_records" not in tables:
            conn.close()
            return orca_root, db, {}, set(), {}
        open_tabs = {r[0] for r in conn.execute("SELECT session_id FROM agent_session_tabs").fetchall()} if "agent_session_tabs" in tables else set()
        records = {}
        for sid, rj in conn.execute("SELECT session_id, record_json FROM agent_session_records").fetchall():
            try:
                records[sid] = json.loads(rj) if isinstance(rj, str) else {}
            except ValueError:
                records[sid] = {}
        prompts = {}
        if skip_prompt_sids is not None and "journal_items" in tables:
            cols = {r[1] for r in conn.execute("PRAGMA table_info(journal_items)").fetchall()}
            order = [c for c in ("session_id", "epoch", "ordinal", "sequence", "sequence_index") if c in cols]
            sql = f"SELECT session_id, {'kind' if 'kind' in cols else 'NULL'}, {'message_role' if 'message_role' in cols else 'NULL'}, payload_json FROM journal_items" + (f" ORDER BY {', '.join(order)}" if order else "")
            for sid, kind, role, payload in conn.execute(sql):
                if sid in skip_prompt_sids or sid in prompts or sid not in records:
                    continue
                if role != "user" and kind not in ("message", "user_message", "user", "prompt"):
                    continue
                try:
                    obj = json.loads(payload) if isinstance(payload, str) else None
                except ValueError:
                    obj = None
                body = obj.get("body") if isinstance(obj, dict) else None
                if isinstance(body, dict) and body.get("role") not in (None, "user"):
                    continue
                blocks = [b.get("text") for b in (body.get("blocks") or []) if isinstance(b, dict) and isinstance(b.get("text"), str) and b["text"].strip()] if isinstance(body, dict) else []
                txt = "\n".join(blocks) if blocks else (body.get("text") if isinstance(body, dict) and isinstance(body.get("text"), str) and body["text"].strip() else (obj.get("text") if isinstance(obj, dict) and isinstance(obj.get("text"), str) and obj["text"].strip() else None))
                if txt is not None:
                    prompts[sid] = txt
        conn.close()
        return orca_root, db, records, open_tabs, prompts
    except sqlite3.Error:
        return orca_root, db, {}, set(), {}


def _build_local_indexes(wanted):
    codex_home = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex")
    codex_live = set()
    if "codex" in wanted:
        sroot = codex_home / "sessions"
        if sroot.exists():
            codex_live |= {m.group(1) for p in sroot.rglob("*.jsonl") if (m := UUID_JSONL_RE.search(p.name))}
        for db in sorted(codex_home.glob("state_*.sqlite"), key=lambda p: int(m.group(1)) if (m := re.search(r"state_(\d+)\.sqlite$", p.name)) else -1, reverse=True):
            try:
                conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
                cols = {r[1] for r in conn.execute("PRAGMA table_info(threads)").fetchall()}
                if "id" in cols:
                    arch = "COALESCE(archived, 0)" if "archived" in cols else "0"
                    codex_live.update(r[0] for r in conn.execute(f"SELECT id FROM threads WHERE {arch} = 0").fetchall() if isinstance(r[0], str))
                conn.close()
            except sqlite3.Error:
                continue

    claude_root = Path.home() / ".claude" / "projects"
    agy_by_id = {}
    if "antigravity" in wanted:
        orca_agy, global_agy = Path.home() / ".config" / "orca" / "agy-sessions", Path.home() / ".gemini" / "antigravity"
        sources = ([("orca", s, orca_agy) for s in sorted(orca_agy.iterdir())] if orca_agy.exists() else []) + ([("global", global_agy, None)] if (global_agy / "brain").is_dir() else [])
        for kind, data_dir, o_root in sources:
            brain = data_dir / "brain"
            if data_dir.is_dir() and brain.is_dir():
                for d in sorted(brain.iterdir()):
                    if d.is_dir() and not d.name.startswith("-"):
                        agy_by_id.setdefault(d.name, (kind, data_dir, d, o_root))

    return {
        "codex_home": codex_home, "codex_live": codex_live,
        "claude": {p.stem: p for p in claude_root.rglob("*.jsonl")} if ("claude" in wanted and claude_root.exists()) else {},
        "agy": agy_by_id,
        "oc_bin": shutil.which("opencode") if "opencode" in wanted else None,
        "oc_dirs": {},
    }


def _emit_session_items(orca_sid, rec, did, tid, source, text, wanted, active_dids, open_tabs, orca_root, orca_db, idx, verified, reason=None):
    cur_sid = os.getenv("ORCA_AGENT_SESSION_ID") or ""
    cur_hash = Path(os.getenv("ORCA_CHAT_SCRATCH_DIR") or "").name
    cwd, ts, title = _record_cwd(rec), _norm_ts(rec.get("updatedAt") or rec.get("createdAt")), _record_title(rec, text)

    def build(agent, sid, item_ts, is_active, target=None, item_cwd=cwd, item_title=title, **extra):
        item = {
            "agent": agent, "id": sid, "target": target or f"{agent}:{sid}",
            "dispatch_id": did, "task_id": tid, "cwd": item_cwd, "title": item_title,
            "updated_at": _iso_utc(item_ts), "updated_ts": item_ts or 0.0,
            "source": source, "active": bool(is_active), "verified": verified,
            "status": "active" if is_active else ("ready" if verified else "unverified"),
        }
        if reason:
            item["reason"] = reason
        item.update(extra)
        return item

    out = []
    if "orca" in wanted:
        out.append(build("orca", orca_sid, ts, (did in active_dids) or (orca_sid in open_tabs) or (cur_sid and orca_sid == cur_sid), provider=rec.get("provider"), _orca_db=str(orca_db), _orca_root=str(orca_root)))

    seen_handles = set()
    for link in reversed(rec.get("providerHandleChain") or []):
        h = link.get("handle") if isinstance(link, dict) else None
        if not isinstance(h, dict):
            continue
        prov = h.get("provider") or h.get("agent") or rec.get("provider")
        nid = h.get("threadId") or h.get("nativeId") or h.get("sessionId") or h.get("conversationId")
        if prov not in wanted or not isinstance(nid, str) or not nid or nid.startswith("-") or (prov, nid) in seen_handles:
            continue
        seen_handles.add((prov, nid))
        if prov == "codex":
            suf = link.get("codexRolloutSuffix")
            if nid in idx["codex_live"] or (isinstance(suf, str) and (idx["codex_home"] / "sessions" / suf).is_file()):
                out.append(build("codex", nid, ts, did in active_dids))
        elif prov == "opencode" and idx["oc_bin"] and cwd and Path(cwd).is_dir():
            if cwd not in idx["oc_dirs"]:
                raw = _run_json([idx["oc_bin"], "session", "list", "--format", "json", "-n", "200"], cwd=cwd, timeout=20)
                idx["oc_dirs"][cwd] = {x["id"]: x for x in (raw if isinstance(raw, list) else []) if isinstance(x, dict) and isinstance(x.get("id"), str)}
            meta = idx["oc_dirs"][cwd].get(nid)
            if meta:
                out.append(build("opencode", nid, _norm_ts(meta.get("updated") or meta.get("created")) or ts, did in active_dids, item_cwd=meta.get("directory") or cwd, item_title=(meta.get("title") or title)[:80], _scan_cwd=cwd))
        elif prov == "claude" and nid in idx["claude"] and idx["claude"][nid].is_file():
            cpath = idx["claude"][nid]
            out.append(build("claude", nid, cpath.stat().st_mtime, did in active_dids, _file=str(cpath)))
        elif prov == "antigravity" and nid in idx["agy"]:
            kind, data_dir, conv_dir, o_root = idx["agy"][nid]
            is_orca = kind == "orca"
            out.append(build("antigravity", nid, conv_dir.stat().st_mtime, (did in active_dids) or (is_orca and cur_hash and data_dir.name == cur_hash), target=f"antigravity:orca:{nid}" if is_orca else f"antigravity:{nid}", _orca_agy=is_orca, _orca_root=str(o_root) if is_orca else None, _session_dir=str(data_dir) if is_orca else None, _conv_dir=str(conv_dir) if is_orca else None))
    return out


def scan_all(cli=None, agents=None, dispatches=None):
    wanted, dset = set(agents) if agents else set(ALL_AGENTS), set(dispatches) if dispatches else None
    active, worker_records, lineage = _orca_workers_and_lineage(cli, dset)
    skip_prompts = {sid for sid, _ in lineage.values()} if not (dset and dset <= set(lineage)) else None
    orca_root, orca_db, domain_records, open_tabs, prompts = _read_orca_domain(skip_prompts)
    if not domain_records:
        return []
    orca_stopped = _orca_running_pid(orca_root) is None
    idx = _build_local_indexes(wanted)

    by_target = {}
    for did, (orca_sid, show_tid) in lineage.items():
        rec = domain_records.get(orca_sid)
        if not rec:
            continue
        tid = (worker_records.get(did) or {}).get("taskId") or show_tid
        for item in _emit_session_items(orca_sid, rec, did, tid, "lineage", "", wanted, active, open_tabs, orca_root, orca_db, idx, verified=True):
            by_target[item["target"]] = item

    hits = [(sid, *_extract_ids(txt), txt) for sid, txt in sorted(prompts.items()) if sid and not sid.startswith("-") and _worker_prompt(txt)]
    if dset:
        hits = [h for h in hits if h[1] in dset]
    did_counts = Counter(h[1] for h in hits)
    for orca_sid, did, tid, txt in hits:
        if orca_stopped and worker_records is None:
            reason = None if did_counts[did] == 1 else "Non-unique local session"
        elif worker_records is None:
            reason = "Orca dispatch registry unavailable"
        elif did not in worker_records:
            reason = "Dispatch record not found"
        elif worker_records[did] is None or did_counts[did] != 1:
            reason = "Non-unique dispatch or local session"
        elif worker_records[did].get("taskId") != tid:
            reason = "Task ID mismatch"
        else:
            reason = None
        for item in _emit_session_items(orca_sid, domain_records[orca_sid], did, tid, "domain", txt, wanted, active, open_tabs, orca_root, orca_db, idx, verified=(reason is None), reason=reason):
            by_target.setdefault(item["target"], item)

    return sorted([x for x in by_target.values() if not dset or x["dispatch_id"] in dset], key=lambda x: x["updated_ts"], reverse=True)


def _delete_orca_agy(item):
    orca_root, sess_dir, conv_dir, cid = Path(item["_orca_root"]).resolve(), Path(item["_session_dir"]), Path(item["_conv_dir"]), item["id"]
    if sess_dir.is_symlink() or sess_dir.parent.resolve() != orca_root or conv_dir.is_symlink() or conv_dir.parent.resolve() != (sess_dir / "brain").resolve():
        raise ValueError(f"Path verification failed; refusing to delete: {item['target']}")
    if Path(os.getenv("ORCA_CHAT_SCRATCH_DIR") or "").name == sess_dir.name:
        raise ValueError(f"Belongs to current coordinator session; refusing to delete: {item['target']}")

    other_brains = [p for p in (sess_dir / "brain").iterdir() if p.is_dir() and p.name != cid]
    conv_store = sess_dir / "conversations"
    other_convs = [p for p in conv_store.iterdir() if not p.name.startswith(cid)] if conv_store.is_dir() else []
    if not other_brains and not other_convs:
        scratch = Path.home() / ".config" / "orca" / "chat-scratch" / sess_dir.name
        for p in [sess_dir] + ([scratch] if scratch.exists() and not scratch.is_symlink() and scratch.parent.resolve() == (Path.home() / ".config" / "orca" / "chat-scratch").resolve() else []):
            shutil.rmtree(p) if p.is_dir() else p.unlink(missing_ok=True)
        return

    shutil.rmtree(conv_dir)
    for sub in ("conversations", "annotations"):
        folder = sess_dir / sub
        if folder.is_dir():
            for p in folder.iterdir():
                if p.name == cid or p.name.startswith(cid + "."):
                    shutil.rmtree(p) if p.is_dir() else p.unlink(missing_ok=True)
    db = sess_dir / "conversation_summaries.db"
    if db.is_file():
        with sqlite3.connect(db) as conn:
            conn.execute("DELETE FROM conversation_summaries WHERE conversation_id = ?", (cid,))


def _delete_orca_db(db_path, orca_root, session_ids):
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup = db_path.with_name(f"{db_path.name}.bak.{ts}")
    idx = 1
    while backup.exists():
        backup = db_path.with_name(f"{db_path.name}.bak.{ts}.{idx}")
        idx += 1
    src, dst = sqlite3.connect(db_path), sqlite3.connect(backup)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()

    conn = sqlite3.connect(db_path, timeout=30.0)
    deleted = 0
    try:
        if sqlite3.sqlite_version_info < (3, 43, 0):
            conn.create_function("octet_length", 1, lambda v: None if v is None else (len(v) if isinstance(v, (bytes, bytearray, memoryview)) else len(str(v).encode("utf-8"))), deterministic=True)
        conn.execute("PRAGMA foreign_keys = ON")
        sess_tbls, chat_tbls = [], []
        for (t,) in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall():
            cols = {r[1] for r in conn.execute(f'PRAGMA table_info("{t}")').fetchall()}
            if "session_id" in cols:
                sess_tbls.append(t)
            elif "chat_id" in cols:
                chat_tbls.append(t)
        prio = {"journal_items": 0, "journal_submission_attempts": 1}
        ordered = sorted([t for t in sess_tbls if t != "agent_session_records"], key=lambda t: (prio.get(t, 10), t)) + (["agent_session_records"] if "agent_session_records" in sess_tbls else [])
        ph = ",".join("?" for _ in session_ids)
        conn.execute("BEGIN IMMEDIATE")
        try:
            for t in ordered:
                deleted += max(conn.execute(f'DELETE FROM "{t}" WHERE session_id IN ({ph})', session_ids).rowcount, 0)
            for t in sorted(chat_tbls):
                deleted += max(conn.execute(f'DELETE FROM "{t}" WHERE chat_id IN ({ph})', session_ids).rowcount, 0)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        try:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        except sqlite3.Error:
            pass
    finally:
        conn.close()

    rt_dir = (orca_root / "agent-session-runtimes").resolve()
    if rt_dir.is_dir():
        for sid in session_ids:
            rt = rt_dir / f"{sid}.json"
            if rt.is_file() and not rt.is_symlink() and rt.parent.resolve() == rt_dir:
                rt.unlink(missing_ok=True)
    return str(backup), deleted


def clean_sessions(targets=None, dispatches=None, agents=None, archive=False, include_unverified=False, execute=False, cli=None):
    all_items = scan_all(cli=cli, agents=agents, dispatches=dispatches)
    by_target = {x["target"]: x for x in all_items}
    can_unv = lambda x: include_unverified and x.get("reason") == "Dispatch record not found"

    if targets:
        selected = []
        for t in dict.fromkeys(targets):
            if t not in by_target:
                raise ValueError(f"Target '{t}' did not match an Orca worker session; refused")
            selected.append(by_target[t])
    else:
        selected = [x for x in all_items if not x["active"] and (x["verified"] or can_unv(x))]
    if not selected:
        raise ValueError("No cleanable orchestration worker sessions found")

    running_pid, skipped_orca, runnable = _orca_running_pid(), [], []
    for x in selected:
        if x["active"]:
            raise ValueError(f"Target '{x['target']}' is still running or open; refused")
        if not x["verified"] and not can_unv(x):
            raise ValueError(f"Target '{x['target']}' is unverified ({x.get('reason')}); refused")
        if archive and x["agent"] != "codex":
            raise ValueError(f"Target '{x['target']}' does not support archiving; --archive is codex-only")
        if x["agent"] == "orca" and running_pid is not None:
            if targets or agents == ["orca"]:
                raise ValueError(f"Orca is running (PID {running_pid}); quit Orca completely, then run: python3 -B {Path(__file__).resolve()} clean --agents orca --execute")
            skipped_orca.append(x)
            continue
        runnable.append(x)

    results, orca_batches = [], {}
    for x in runnable:
        ag, sid = x["agent"], x["id"]
        entry = {"target": x["target"], "agent": ag, "dispatch_id": x["dispatch_id"], "action": "archive" if archive else "delete", "status": "dry_run"}
        if execute:
            if ag == "orca":
                orca_batches.setdefault((x["_orca_db"], x["_orca_root"]), []).append((sid, entry))
            elif ag == "codex":
                _run_cmd(["codex", "archive", sid] if archive else ["codex", "delete", "--force", sid], entry)
            elif ag == "opencode":
                _run_cmd(["opencode", "session", "delete", sid], entry, cwd=x.get("_scan_cwd"))
            elif ag == "claude":
                Path(x["_file"]).unlink()
                entry["status"] = "ok"
            elif ag == "antigravity":
                if x.get("_orca_agy"):
                    _delete_orca_agy(x)
                    entry["status"] = "ok"
                else:
                    _run_cmd(["agy", "conversations", "clean", "--yes", sid], entry)
        results.append(entry)

    backups = []
    for (db_str, root_str), pairs in orca_batches.items():
        bak, deleted_rows = _delete_orca_db(Path(db_str), Path(root_str), [s for s, _ in pairs])
        backups.append(bak)
        for _, entry in pairs:
            entry["status"], entry["deleted_rows"] = "ok", deleted_rows

    out = {"execute": execute, "count": len(results), "results": results}
    if backups:
        out["backups"] = backups
    if skipped_orca:
        out["skipped_orca"] = len(skipped_orca)
        out["hint"] = f"Orca is running (PID {running_pid}); skipped {len(skipped_orca)} Orca DB session(s). Quit Orca completely, then run: python3 -B {Path(__file__).resolve()} clean --agents orca --execute"
    return out


def _csv(v):
    return [s.strip() for s in v.split(",") if s.strip()] if v else None


def main():
    if os.getenv("DEV_ORCHESTRATION_WORKER"):
        raise SystemExit("Dispatched workers must not manage or clean other sessions")
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--cli", help="Explicit Orca CLI path")
    sub = p.add_subparsers(dest="cmd", required=True)
    sp = sub.add_parser("scan", help="Read-only scan of orchestration worker sessions")
    sp.add_argument("--agents")
    sp.add_argument("--dispatches")
    cp = sub.add_parser("clean", help="Clean finished worker sessions (dry-run by default; pass --execute to apply)")
    cp.add_argument("--agents")
    cp.add_argument("--targets")
    cp.add_argument("--dispatches")
    cp.add_argument("--archive", action="store_true")
    cp.add_argument("--include-unverified", action="store_true")
    cp.add_argument("--execute", action="store_true")
    args = p.parse_args()
    try:
        if args.cmd == "scan":
            items = scan_all(cli=args.cli, agents=_csv(args.agents), dispatches=_csv(args.dispatches))
            pub = lambda x: {k: v for k, v in x.items() if not k.startswith("_") and k != "updated_ts"}
            verified, unverified = [pub(x) for x in items if x["verified"]], [pub(x) for x in items if not x["verified"]]
            out = {"total": len(verified), "by_agent": dict(Counter(x["agent"] for x in verified)), "by_source": dict(Counter(x["source"] for x in verified)), "orca_running_pid": _orca_running_pid(), "sessions": verified, "unverified": unverified}
        else:
            out = clean_sessions(targets=_csv(args.targets), dispatches=_csv(args.dispatches), agents=_csv(args.agents), archive=args.archive, include_unverified=args.include_unverified, execute=args.execute, cli=args.cli)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        p.error(str(exc))

    print(json.dumps(out, ensure_ascii=False, indent=2))
    if args.cmd == "clean" and args.execute and any(r["status"] != "ok" for r in out["results"]):
        sys.exit(1)


if __name__ == "__main__":
    main()
