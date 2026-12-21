"""Scan and safely archive/delete Orca-dispatched worker conversations across agent CLIs."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

MARKER = "You are working inside Orca, a multi-agent IDE. You are a dispatched worker."
DISPATCH_RE = re.compile(r"\bctx_[a-f0-9]+\b")
TASK_RE = re.compile(r"\btask_[a-f0-9]+\b")
ACTIVE_STATES = {"starting", "running", "waiting", "queued", "pending"}


def _resolve_orca_cli(explicit=None):
    return explicit or os.getenv("ORCA_CLI_COMMAND") or shutil.which("orca-ide")


def _orca_worker_index(cli=None):
    """Index unique Orca dispatches. None means the registry was unavailable."""
    path = _resolve_orca_cli(cli)
    if not path:
        return set(), set(), None
    try:
        proc = subprocess.run(
            [path, "orchestration", "worker-list", "--json"],
            capture_output=True,
            text=True,
            timeout=15,
        )
        body = json.loads(proc.stdout) if proc.stdout.strip() else {}
    except (OSError, subprocess.SubprocessError, ValueError):
        return set(), set(), None
    if proc.returncode != 0 or not isinstance(body, dict) or not body.get("ok"):
        return set(), set(), None

    active = set()
    workspaces = set()
    records = {}
    result = body.get("result")
    if not isinstance(result, dict) or not isinstance(result.get("workers"), list):
        return set(), set(), None
    workers = result["workers"]
    for item in workers:
        if not isinstance(item, dict):
            continue
        did = item.get("dispatchId")
        if not isinstance(did, str) or not did:
            continue
        records[did] = None if did in records else item
        liveness = (item.get("liveness") or "").lower()
        state = (item.get("state") or "").lower()
        if liveness != "exited" or not state or state in ACTIVE_STATES:
            active.add(did)
        ws = item.get("workspace") or ""
        if "::" in ws:
            ws_path = ws.split("::", 1)[1]
            item["project_path"] = ws_path
            if Path(ws_path).is_absolute() and Path(ws_path).is_dir():
                workspaces.add(ws_path)
    return active, workspaces, records


def _extract_ids(text):
    dm = DISPATCH_RE.search(text)
    tm = TASK_RE.search(text)
    return (dm.group(0) if dm else None), (tm.group(0) if tm else None)


def _iso_utc(ts):
    return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _extract_task_hint(text):
    goal = re.search(r'"goal"\s*:\s*"([^"]+)"', text)
    if goal:
        return goal.group(1)[:80]
    role = re.search(r'"role"\s*:\s*"([^"]+)"', text)
    if role:
        return role.group(1)[:80]
    for line in text.splitlines():
        stripped = line.strip()
        if stripped and not stripped.startswith(("You are working inside Orca", "Task ID:", "Dispatch ID:")):
            return stripped[:80]
    return "Orca dispatched worker"


def worker_prompt(text):
    if not isinstance(text, str):
        return False
    header = text.lstrip()
    return header.startswith(MARKER) and all(_extract_ids(header))


def opencode_prompt(raw):
    try:
        data = json.loads(raw)
    except ValueError:
        return raw if worker_prompt(raw) else None
    if not isinstance(data, dict):
        return None
    for msg in data.get("messages") or []:
        if not isinstance(msg, dict):
            continue
        info = msg.get("info") or {}
        if (msg.get("role") or info.get("role") or msg.get("type")) != "user":
            continue
        text = msg.get("text") or next(
            (part.get("text") for part in msg.get("parts", [])
             if isinstance(part, dict) and part.get("type") == "text"), None)
        return text if worker_prompt(text) else None
    return None


def scan_codex(active_dispatches):
    root = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex") / "sessions"
    if not root.exists():
        return []
    found = []
    for path in sorted(root.rglob("*.jsonl")):
        sid = None
        cwd = None
        matched_text = None
        try:
            with path.open(encoding="utf-8", errors="ignore") as handle:
                for idx, line in enumerate(handle):
                    if idx > 80:
                        break
                    try:
                        obj = json.loads(line)
                    except ValueError:
                        continue
                    kind = obj.get("type")
                    pay = obj.get("payload") or {}
                    if kind == "session_meta":
                        sid = pay.get("id") or pay.get("session_id")
                        cwd = pay.get("cwd")
                        continue
                    elif kind == "response_item" and pay.get("role") == "user":
                        text = next((chunk["text"] for chunk in pay.get("content") or []
                                     if isinstance(chunk, dict) and chunk.get("text")), "")
                    elif kind == "event_msg" and pay.get("type") == "user_message":
                        text = pay.get("message") or ""
                    else:
                        continue
                    # Only the initial request can establish a worker session.
                    if not text.strip() or text.lstrip().startswith(("# AGENTS.md instructions", "<environment_context>")):
                        continue
                    if worker_prompt(text):
                        matched_text = text
                    break
        except OSError:
            continue

        if not matched_text or not sid or sid.startswith("-"):
            continue
        dispatch_id, task_id = _extract_ids(matched_text)
        mtime = path.stat().st_mtime
        found.append(
            {
                "agent": "codex",
                "id": sid,
                "target": f"codex:{sid}",
                "dispatch_id": dispatch_id,
                "task_id": task_id,
                "cwd": cwd,
                "title": _extract_task_hint(matched_text),
                "updated_at": _iso_utc(mtime),
                "updated_ts": mtime,
                "active": bool(dispatch_id and dispatch_id in active_dispatches),
                "supported_actions": ["archive", "delete"],
            }
        )
    return found


def scan_opencode(active_dispatches, workspace_dirs, extra_cwd=None):
    binary = shutil.which("opencode")
    if not binary:
        return []
    dirs = set(workspace_dirs)
    if extra_cwd and Path(extra_cwd).is_dir():
        dirs.add(str(Path(extra_cwd).resolve()))
    cwd_now = str(Path.cwd().resolve())
    if Path(cwd_now).is_dir():
        dirs.add(cwd_now)

    candidates = {}
    for folder in sorted(dirs):
        try:
            proc = subprocess.run(
                [binary, "session", "list", "--format", "json", "-n", "100"],
                cwd=folder,
                capture_output=True,
                text=True,
                timeout=20,
            )
            if proc.returncode != 0 or not proc.stdout.strip():
                continue
            items = json.loads(proc.stdout)
        except (OSError, subprocess.SubprocessError, ValueError):
            continue
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict) or not item.get("id"):
                continue
            sid = item["id"]
            if sid not in candidates:
                candidates[sid] = (folder, item)

    def inspect_session(pair):
        sid, (folder, meta) = pair
        try:
            proc = subprocess.run(
                [binary, "session", "export", sid],
                cwd=folder,
                capture_output=True,
                text=True,
                timeout=20,
            )
            if proc.returncode != 0:
                return None
            raw = opencode_prompt(proc.stdout)
            if not raw:
                return None
        except (OSError, subprocess.SubprocessError):
            return None
        dispatch_id, task_id = _extract_ids(raw)
        updated_ms = meta.get("updated") or meta.get("created") or 0
        updated_ts = (updated_ms / 1000.0) if updated_ms > 1e12 else float(updated_ms)
        return {
            "agent": "opencode",
            "id": sid,
            "target": f"opencode:{sid}",
            "dispatch_id": dispatch_id,
            "task_id": task_id,
            "cwd": meta.get("directory"),
            "title": (meta.get("title") or _extract_task_hint(raw))[:80],
            "updated_at": _iso_utc(updated_ts) if updated_ts > 0 else None,
            "updated_ts": updated_ts,
            "active": bool(dispatch_id and dispatch_id in active_dispatches),
            "supported_actions": ["delete"],
            "_scan_cwd": folder,
        }

    if not candidates:
        return []
    workers = min(6, len(candidates))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(inspect_session, candidates.items()))
    return [r for r in results if r is not None]


def scan_claude(active_dispatches):
    root = Path.home() / ".claude" / "projects"
    if not root.exists():
        return []
    found = []
    for path in sorted(root.rglob("*.jsonl")):
        matched_text = None
        sid = path.stem
        cwd = None
        try:
            with path.open(encoding="utf-8", errors="ignore") as handle:
                for idx, line in enumerate(handle):
                    if idx > 40:
                        break
                    try:
                        obj = json.loads(line)
                    except ValueError:
                        continue
                    if not cwd and isinstance(obj.get("cwd"), str):
                        cwd = obj["cwd"]
                    if isinstance(obj.get("sessionId"), str) and obj["sessionId"].strip():
                        sid = obj["sessionId"].strip()
                    msg = obj.get("message")
                    if isinstance(msg, dict) and msg.get("role") == "user":
                        content = msg.get("content")
                        if worker_prompt(content):
                            matched_text = content
                            break
                        if isinstance(content, list):
                            for chunk in content:
                                txt = (chunk.get("text") or "") if isinstance(chunk, dict) else ""
                                if worker_prompt(txt):
                                    matched_text = txt
                                    break
                    if matched_text:
                        break
        except OSError:
            continue
        if not matched_text:
            continue
        dispatch_id, task_id = _extract_ids(matched_text)
        mtime = path.stat().st_mtime
        found.append(
            {
                "agent": "claude",
                "id": sid,
                "target": f"claude:{sid}",
                "dispatch_id": dispatch_id,
                "task_id": task_id,
                "cwd": cwd,
                "title": _extract_task_hint(matched_text),
                "updated_at": _iso_utc(mtime),
                "updated_ts": mtime,
                "active": bool(dispatch_id and dispatch_id in active_dispatches),
                "supported_actions": ["delete"],
                "_file": str(path),
            }
        )
    return found


def _read_agy_transcript(brain_dir):
    logs = brain_dir / ".system_generated" / "logs"
    for name in ("transcript_full.jsonl", "transcript.jsonl"):
        candidate = logs / name
        if candidate.is_file():
            try:
                with candidate.open(encoding="utf-8", errors="ignore") as handle:
                    first_lines = [handle.readline() for _ in range(10)]
                for line in first_lines:
                    if not line.strip():
                        continue
                    try:
                        obj = json.loads(line)
                    except ValueError:
                        continue
                    if not isinstance(obj, dict) or obj.get("role", "user") != "user":
                        continue
                    texts = []
                    def walk(val):
                        if isinstance(val, str):
                            texts.append(val)
                        elif isinstance(val, dict):
                            for v in val.values():
                                walk(v)
                        elif isinstance(val, list):
                            for v in val:
                                walk(v)
                    walk(obj)
                    for txt in texts:
                        if worker_prompt(txt):
                            return candidate, txt, obj.get("cwd")
                return None, "", None
            except OSError:
                return None, "", None
    return None, "", None


def scan_antigravity(active_dispatches):
    found = []
    seen = set()
    current_scratch = os.getenv("ORCA_CHAT_SCRATCH_DIR") or ""
    current_hash = Path(current_scratch).name if current_scratch else ""

    # 1. Orca-isolated Antigravity sessions (read-only inventory; managed by Orca)
    orca_root = Path.home() / ".config" / "orca" / "agy-sessions"
    if orca_root.exists():
        for sess_dir in sorted(orca_root.iterdir()):
            brain_root = sess_dir / "brain"
            if not sess_dir.is_dir() or not brain_root.is_dir():
                continue
            for conv_dir in sorted(brain_root.iterdir()):
                if not conv_dir.is_dir():
                    continue
                tfile, raw, cwd = _read_agy_transcript(conv_dir)
                if not tfile or not worker_prompt(raw):
                    continue
                conv_id = conv_dir.name
                if not conv_id or conv_id.startswith("-") or ("orca", conv_id) in seen:
                    continue
                seen.add(("orca", conv_id))
                dispatch_id, task_id = _extract_ids(raw)
                mtime = tfile.stat().st_mtime
                size_bytes = sum(f.stat().st_size for f in sess_dir.rglob("*") if f.is_file())
                found.append(
                    {
                        "agent": "antigravity",
                        "id": conv_id,
                        "target": f"antigravity:orca:{conv_id}",
                        "dispatch_id": dispatch_id,
                        "task_id": task_id,
                        "cwd": cwd,
                        "title": _extract_task_hint(raw),
                        "updated_at": _iso_utc(mtime),
                        "updated_ts": mtime,
                        "size_mb": round(size_bytes / (1024 * 1024), 2),
                        "managed_by": "orca",
                        "active": bool(
                            (dispatch_id and dispatch_id in active_dispatches)
                            or (current_hash and sess_dir.name == current_hash)
                        ),
                        "supported_actions": [],
                    }
                )

    # 2. Standalone global Antigravity conversations (cleanable via `agy conversations clean`)
    global_brain = Path.home() / ".gemini" / "antigravity" / "brain"
    if global_brain.exists():
        for conv_dir in sorted(global_brain.iterdir()):
            if not conv_dir.is_dir():
                continue
            tfile, raw, cwd = _read_agy_transcript(conv_dir)
            if not tfile or not worker_prompt(raw):
                continue
            conv_id = conv_dir.name
            if not conv_id or conv_id.startswith("-") or ("global", conv_id) in seen:
                continue
            seen.add(("global", conv_id))
            dispatch_id, task_id = _extract_ids(raw)
            mtime = tfile.stat().st_mtime
            found.append(
                {
                    "agent": "antigravity",
                    "id": conv_id,
                    "target": f"antigravity:{conv_id}",
                    "dispatch_id": dispatch_id,
                    "task_id": task_id,
                    "cwd": cwd,
                    "title": _extract_task_hint(raw),
                    "updated_at": _iso_utc(mtime),
                    "updated_ts": mtime,
                    "managed_by": "agy",
                    "active": bool(dispatch_id and dispatch_id in active_dispatches),
                    "supported_actions": ["delete"],
                }
            )
    return found


def verification_error(item, records, counts):
    if records is None:
        return "Orca 派发目录不可用"
    did = item["dispatch_id"]
    if did not in records:
        return "未找到派发记录"
    record = records[did]
    if record is None or counts[did] != 1:
        return "派发记录或本地会话不唯一"
    if record.get("taskId") != item["task_id"]:
        return "任务 ID 不匹配"
    cwd, workspace = item.get("cwd"), record.get("project_path")
    if not all(isinstance(path, str) and Path(path).is_absolute() for path in (cwd, workspace)):
        return "缺少独立工作区路径"
    try:
        if Path(cwd).resolve() != Path(workspace).resolve():
            return "工作区不匹配"
    except (OSError, ValueError, RuntimeError):
        return "工作区路径无法核实"
    return None


def scan_all(cli=None, agents=None, dispatches=None, cwd_filter=None, older_than_hours=None):
    wanted = set(agents) if agents else {"codex", "opencode", "claude", "antigravity"}
    active_dispatches, workspace_dirs, records = _orca_worker_index(cli)

    items = []
    if "codex" in wanted:
        items.extend(scan_codex(active_dispatches))
    if "opencode" in wanted:
        items.extend(scan_opencode(active_dispatches, workspace_dirs, extra_cwd=cwd_filter))
    if "claude" in wanted:
        items.extend(scan_claude(active_dispatches))
    if "antigravity" in wanted:
        items.extend(scan_antigravity(active_dispatches))

    counts = Counter(item["dispatch_id"] for item in items)
    for item in items:
        reason = verification_error(item, records, counts)
        item["verified"] = reason is None
        if reason:
            item["reason"] = reason
        if reason or item["active"]:
            item["supported_actions"] = []

    if dispatches:
        dispatch_set = set(dispatches)
        items = [x for x in items if x.get("dispatch_id") in dispatch_set]

    if cwd_filter:
        norm = str(Path(cwd_filter).resolve())
        items = [
            x
            for x in items
            if x.get("cwd") and (x["cwd"] == norm or x["cwd"].startswith(norm + os.sep))
        ]

    if older_than_hours is not None:
        cutoff = datetime.now(timezone.utc).timestamp() - older_than_hours * 3600.0
        items = [x for x in items if (x.get("updated_ts") or 0) <= cutoff]

    items.sort(key=lambda x: x.get("updated_ts") or 0, reverse=True)
    return items


def _public_item(item):
    return {k: v for k, v in item.items() if not k.startswith("_") and k != "updated_ts"}


def clean_sessions(action, targets, dispatches, execute=False, cli=None, cwd_filter=None, older_than_hours=None):
    if not targets and not dispatches:
        raise ValueError("请显式指定 --targets（如 codex:<id>）或 --dispatches（如 ctx_xxx）")
    all_items = scan_all(cli=cli, cwd_filter=cwd_filter, older_than_hours=older_than_hours)
    by_target = {item["target"]: item for item in all_items}

    selected = []
    if targets:
        seen = set()
        for target in targets:
            if target in seen:
                continue
            seen.add(target)
            if target not in by_target:
                raise ValueError(
                    f"目标 '{target}' 未命中已验证的 Orca 编排子会话（为防止误删普通对话，已拒绝操作）"
                )
            selected.append(by_target[target])
    else:
        dispatch_set = set(dispatches)
        selected = [item for item in all_items if item.get("dispatch_id") in dispatch_set]

    if not selected:
        raise ValueError("没有匹配到可清理的编排子会话")

    results = []
    for item in selected:
        if not item["verified"]:
            raise ValueError(f"目标 {item['target']} 无法核实：{item['reason']}，禁止清理")
        if item["active"]:
            raise ValueError(f"目标 '{item['target']}'（{item['dispatch_id']}）仍在运行或无法确认已退出，禁止清理")
        if not item["supported_actions"]:
            raise ValueError(
                f"目标 '{item['target']}' 由 Orca 内部隔离管理，仅支持只读盘点，不支持外部脚本删除"
            )
        if action not in item["supported_actions"]:
            raise ValueError(
                f"目标 '{item['target']}' 不支持 '{action}' 操作（支持: {', '.join(item['supported_actions'])}）"
            )

    for item in selected:
        agent = item["agent"]
        sid = item["id"]
        if agent == "codex":
            cmd = ["codex", "delete", "--force", sid] if action == "delete" else ["codex", "archive", sid]
            run_cwd = None
        elif agent == "opencode":
            cmd = ["opencode", "session", "delete", sid]
            run_cwd = item.get("_scan_cwd")
        elif agent == "antigravity":
            cmd = ["agy", "conversations", "clean", "--yes", sid]
            run_cwd = None
        elif agent == "claude":
            cmd = None
            run_cwd = None
        else:
            raise ValueError(f"不支持的平台: {agent}")

        entry = {
            "target": item["target"],
            "agent": agent,
            "dispatch_id": item.get("dispatch_id"),
            "title": item.get("title"),
            "action": action,
            "command": cmd if cmd else ["rm", item["_file"]],
            "status": "dry_run",
        }
        if execute:
            if cmd:
                proc = subprocess.run(cmd, cwd=run_cwd, capture_output=True, text=True, timeout=30)
                if proc.returncode == 0:
                    entry["status"] = "ok"
                else:
                    entry["status"] = "failed"
                    entry["error"] = (proc.stderr or proc.stdout).strip()[:200]
            else:
                Path(item["_file"]).unlink()
                entry["status"] = "ok"
        results.append(entry)

    return {
        "execute": execute,
        "action": action,
        "count": len(results),
        "results": results,
    }


def _csv(value):
    return [x.strip() for x in value.split(",") if x.strip()] if value else []


def main():
    if os.getenv("DEV_ORCHESTRATION_WORKER"):
        raise SystemExit("受派执行者禁止管理或清理其他对话")

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cli", help="显式指定 Orca CLI 路径")
    sub = parser.add_subparsers(dest="command", required=True)

    scan_p = sub.add_parser("scan", help="只读扫描并区分 Orca 已核实会话与待核实候选")
    scan_p.add_argument("--agents", help="逗号分隔平台过滤（codex,opencode,claude,antigravity）")
    scan_p.add_argument("--dispatches", help="逗号分隔 Dispatch ID 过滤（用于仅查看本轮编排子会话）")
    scan_p.add_argument("--cwd", help="按工作区路径前缀过滤")
    scan_p.add_argument("--older-than-hours", type=float, help="仅显示早于指定小时数的会话")

    clean_p = sub.add_parser("clean", help="归档或删除已确认的编排子会话（默认预演，加 --execute 才执行）")
    clean_p.add_argument("--action", choices=["archive", "delete"], required=True)
    clean_p.add_argument("--targets", help="逗号分隔目标列表（如 codex:<id>,opencode:<id>）")
    clean_p.add_argument("--dispatches", help="逗号分隔 Dispatch ID 列表（精准清理本轮子会话）")
    clean_p.add_argument("--cwd", help="按工作区路径前缀过滤")
    clean_p.add_argument("--older-than-hours", type=float, help="仅清理早于指定小时数的会话")
    clean_p.add_argument("--execute", action="store_true", help="实际执行清理（不传则仅预演）")

    args = parser.parse_args()
    try:
        if args.command == "scan":
            items = scan_all(
                cli=args.cli,
                agents=_csv(args.agents) or None,
                dispatches=_csv(args.dispatches) or None,
                cwd_filter=args.cwd,
                older_than_hours=args.older_than_hours,
            )
            unverified = [_public_item(x) for x in items if not x["verified"]]
            items = [x for x in items if x["verified"]]
            by_agent = {}
            for item in items:
                by_agent[item["agent"]] = by_agent.get(item["agent"], 0) + 1
            output = {
                "total": len(items),
                "unverified": unverified,
                "by_agent": by_agent,
                "notes": {
                    "antigravity": "Orca 隔离的 Antigravity worker 会话（managed_by=orca）支持只读盘点，不支持外部硬删；独立全局 agy 会话支持官方 clean 删除。",
                    "safety": "仅统计通过 Orca 派发记录核验的会话。未核实项和未确认退出的会话禁止清理。",
                },
                "sessions": [_public_item(x) for x in items],
            }
        else:
            output = clean_sessions(
                action=args.action,
                targets=_csv(args.targets),
                dispatches=_csv(args.dispatches),
                execute=args.execute,
                cli=args.cli,
                cwd_filter=args.cwd,
                older_than_hours=args.older_than_hours,
            )
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        parser.error(str(exc))

    print(json.dumps(output, ensure_ascii=False, indent=2))
    if args.command == "clean" and args.execute and any(r["status"] != "ok" for r in output["results"]):
        sys.exit(1)


if __name__ == "__main__":
    main()
