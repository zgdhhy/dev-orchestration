"""Project Group Chat atomic event-stream CLI and standalone HTML/Markdown archive exporter (ADR-0003)."""
import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from group_export import ROLE_META, render_markdown, render_standalone_html  # noqa: E402
import group_stream as gs  # noqa: E402


def _print_json(payload):
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def _require_active(state, group_dir):
    if state.get("disbanded"):
        raise ValueError(f"Group at {group_dir} has been disbanded (read-only).")


def _default_sender(args):
    return args.sender or os.environ.get("DEV_ORCHESTRATION_GROUP_MEMBER") or os.environ.get("ORCA_GROUP_MEMBER")


def _cmd_init(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    current = gs.load_state(group_dir)
    if current["active"] and not current["disbanded"] and not args.force:
        _print_json({
            "ok": False,
            "error": "unclosed_group",
            "message": "An active un-disbanded project group exists. Export/disband it first or pass --force.",
            "group_id": current["group_id"],
            "title": current["title"],
            "group_dir": str(group_dir),
        })
        return 2

    spec = {}
    if args.spec:
        spec = json.loads(sys.stdin.read() if args.spec == "-" else Path(args.spec).read_text(encoding="utf-8"))

    title = args.title or spec.get("title") or "项目群"
    background = args.background if args.background is not None else spec.get("background", "")
    goal = args.goal if args.goal is not None else spec.get("goal", "")
    scope = args.scope if args.scope is not None else spec.get("scope", "")
    acceptance = args.acceptance if args.acceptance is not None else spec.get("acceptance", "")
    phase = args.phase if args.phase is not None else spec.get("phase", "")
    summary = args.summary if args.summary is not None else spec.get("summary", "")
    risk = gs.normalize_risk(args.risk or spec.get("risk") or "standard")
    lang = gs.detect_lang(args.lang or spec.get("lang"), title, goal, background, acceptance)
    group_id = gs.derive_group_slug(args.group_id or spec.get("group_id"), title=title, goal=goal)
    workspace_root = str(gs.canonical_workspace_root(args.cwd))

    # Preserve any previous group inside <group_dir>/archive/ so the project group list retains history.
    archived_dir = gs.archive_existing_group(group_dir) if (group_dir / gs.EVENTS_FILENAME).is_file() else None

    init_evt = gs.append_event(
        group_dir,
        "group.init",
        {
            "group_id": group_id,
            "title": title,
            "announcement_title": args.announcement_title or spec.get("announcement_title") or "",
            "background": background,
            "goal": goal,
            "scope": scope,
            "acceptance": acceptance,
            "phase": phase,
            "summary": summary,
            "risk": risk,
            "lang": lang,
            "workspace_root": workspace_root,
        },
    )

    raw_members = spec.get("members") or []
    if args.members_json:
        raw_members = json.loads(args.members_json)
    if not any(gs.normalize_role(m.get("role")) == "boss" for m in raw_members if isinstance(m, dict)):
        raw_members = [{"id": "boss", "role": "boss"}] + list(raw_members)

    env_session_id = (os.environ.get("ORCA_AGENT_SESSION_ID") or "").strip()
    env_terminal_id = (os.environ.get("ORCA_TERMINAL_HANDLE") or "").strip()

    used_names = set()
    registered = []
    for raw in raw_members:
        mid = str(raw["id"]).strip()
        role = gs.normalize_role(raw.get("role"))
        name, av_file = gs.ensure_member_avatar(
            group_dir,
            group_id,
            {"id": mid, "role": role, "name": raw.get("name"), "avatar": raw.get("avatar")},
            lang=lang,
            avoid_names=used_names,
            style=args.style,
            seed=args.seed,
        )
        used_names.add(name)
        m_data = {
            "id": mid,
            "role": role,
            "name": name,
            **{f: raw.get(f) or "" for f in gs.MEMBER_FIELDS if f not in ("name", "avatar")},
            "avatar": av_file,
        }
        if not m_data.get("duty") and raw.get("task"):
            m_data["duty"] = str(raw["task"]).strip()
        # Auto-capture live Orca session/terminal handle for the Coordinator so Boss @mentions interrupt immediately.
        if role == "coordinator":
            if not m_data.get("session_id") and env_session_id:
                m_data["session_id"] = env_session_id
            if not m_data.get("terminal_id") and env_terminal_id:
                m_data["terminal_id"] = env_terminal_id
        gs.append_event(group_dir, "member.upsert", m_data)
        registered.append(m_data)

    pointer_path = str(gs.write_workspace_pointer(workspace_root, group_dir, group_id, title)) if args.write_pointer else None
    _print_json({
        "ok": True,
        "group_id": group_id,
        "group_dir": str(group_dir),
        "events_file": str(group_dir / gs.EVENTS_FILENAME),
        "archived_previous_dir": str(archived_dir) if archived_dir else None,
        "pointer_file": pointer_path,
        "seq": init_evt["seq"],
        "members": registered,
    })
    return 0


def _cmd_member(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if not state["group_id"]:
        raise ValueError(f"No initialized group found at {group_dir}. Run 'group_chat.py init' first.")
    _require_active(state, group_dir)

    members_by_id = {m["id"]: m for m in state["members"]}
    existing = members_by_id.get(args.id)
    role = gs.normalize_role(args.role or (existing["role"] if existing else "worker"))
    avoid = {m["name"] for m in state["members"] if m["id"] != args.id and m.get("name")}
    name, av_file = gs.ensure_member_avatar(
        group_dir,
        state["group_id"],
        {"id": args.id, "role": role, "name": args.name or (existing["name"] if existing else "")},
        lang=state["lang"],
        avoid_names=avoid,
        seed=args.seed,
    )
    payload = {"id": args.id, "role": role, "name": name, "avatar": av_file}
    for field in gs.MEMBER_FIELDS:
        if field in ("name", "avatar"):
            continue
        val = getattr(args, field, None)
        if val is not None:
            payload[field] = val
    if role == "coordinator":
        if "session_id" not in payload and os.environ.get("ORCA_AGENT_SESSION_ID"):
            payload["session_id"] = os.environ["ORCA_AGENT_SESSION_ID"].strip()
        if "terminal_id" not in payload and os.environ.get("ORCA_TERMINAL_HANDLE"):
            payload["terminal_id"] = os.environ["ORCA_TERMINAL_HANDLE"].strip()
    evt = gs.append_event(group_dir, "member.upsert", payload)
    if args.announce:
        role_lbl = ROLE_META[role][state["lang"]]
        txt = f"{name}（{role_lbl}）加入项目群" if state["lang"] == "zh" else f"{name} ({role_lbl}) joined the group"
        gs.append_event(group_dir, "system.notice", {"text": txt})
    _print_json({"ok": True, "seq": evt["seq"], "member": payload})
    return 0


def _member_address(member):
    raw = (member.get("dispatch_id") or "").strip()
    if raw:
        if raw.startswith(("dispatch:", "run:", "orca_session_id:")):
            return raw
        if raw.startswith("run_"):
            return f"run:{raw}"
        if raw.startswith("ctx_"):
            return f"dispatch:{raw}"
        if raw.startswith("term_"):
            return raw
    sid = (member.get("session_id") or "").strip()
    if sid:
        return sid if sid.startswith("orca_session_id:") else f"orca_session_id:{sid}"
    tid = (member.get("terminal_id") or "").strip()
    return tid if tid.startswith("term_") else None


def _orca_cli_path():
    explicit = (os.getenv("ORCA_CLI_COMMAND") or "").strip()
    if explicit:
        return explicit
    for name in ("orca", "orca-ide"):
        found = shutil.which(name)
        if found:
            return found
    return None


def _deliver_direct(cli, environment, address, name, body):
    cmd = [
        cli, "orchestration", "send", "--environment", environment, "--to", address,
        "--type", "handoff", "--subject", f"Project Group message for @{name}",
        "--body", body, "--json",
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return False
    if proc.returncode != 0:
        return False
    try:
        payload = json.loads(proc.stdout) if proc.stdout.strip() else {}
    except ValueError:
        return False
    return bool(payload.get("ok"))


def _route_peer_mentions(group_dir, state, msg_id, sender, mentions, text):
    """Best-effort worker-to-worker @mention delivery; Boss messages are routed by the plugin."""
    if sender.get("role") == "boss" or os.getenv("DEV_ORCHESTRATION_GROUP_ROUTE") == "0":
        return []
    cli = _orca_cli_path()
    if not cli:
        return []
    members_by_id = {m["id"]: m for m in state["members"]}
    environment = (os.getenv("DEV_ORCHESTRATION_ORCA_ENVIRONMENT") or "local").strip() or "local"
    is_zh = state.get("lang") != "en"
    sender_name = sender.get("name") or sender["id"]
    receipts = []
    delivered_targets = []

    def emit(target, mode, status, detail):
        evt = gs.append_event(group_dir, "delivery.receipt", {
            "msg_id": msg_id, "target_member_id": target["id"], "target_name": target["name"],
            "mode": mode, "status": status, "detail": detail,
        })
        receipts.append({"id": evt["id"], "seq": evt["seq"], "target_member_id": target["id"],
                         "target_name": target["name"], "mode": mode, "status": status, "detail": detail})

    for mid in mentions:
        target = members_by_id.get(mid)
        if not target or target["id"] == sender["id"] or target.get("role") == "boss":
            continue
        addr = _member_address(target)
        if not addr:
            continue
        target_name = target.get("name") or target["id"]
        body = (
            f"[群成员 @{sender_name} 点名] @{sender_name} 在项目群中联系了你（@{target_name}），请直接在项目群回复协商：\n{text}"
            if is_zh else
            f"[Group member @{sender_name} mention] @{sender_name} mentioned you (@{target_name}) in the Project Group. Reply directly in the group to coordinate:\n{text}"
        )
        if _deliver_direct(cli, environment, addr, target_name, body):
            emit(target, "orchestration", "delivered", f"群成员直达 @{target_name}")
            delivered_targets.append(target)

    coordinator = next((m for m in state["members"] if m.get("role") == "coordinator"), None)
    if delivered_targets and coordinator and coordinator["id"] != sender["id"] and coordinator["id"] not in mentions:
        cc_addr = _member_address(coordinator)
        if cc_addr:
            coord_name = coordinator.get("name") or coordinator["id"]
            names = " ".join(f"@{t.get('name') or t['id']}" for t in delivered_targets)
            cc_body = (
                f"[项目群抄送主控] @{sender_name} 直接向 {names} 发出协作消息：{text}"
                if is_zh else
                f"[Project Group CC to Coordinator] @{sender_name} sent a direct coordination message to {names}: {text}"
            )
            if _deliver_direct(cli, environment, cc_addr, coord_name, cc_body):
                emit(coordinator, "orchestration", "delivered", f"已抄送主控 @{coord_name}")
    return receipts


def _cmd_say(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if not state["group_id"]:
        raise ValueError(f"No initialized group found at {group_dir}. Run 'group_chat.py init' first.")
    _require_active(state, group_dir)
    members_by_id = {m["id"]: m for m in state["members"]}

    if args.system:
        text = gs.expand_member_refs(args.text, members_by_id)
        evt = gs.append_event(group_dir, "system.notice", {"text": text})
        _print_json({"ok": True, "event": evt})
        return 0

    sender_id = _default_sender(args)
    if not sender_id:
        raise ValueError("Specify --from MEMBER_ID or set DEV_ORCHESTRATION_GROUP_MEMBER.")
    if sender_id not in members_by_id:
        raise ValueError(f"Unknown member id '{sender_id}'. Register it via 'group_chat.py member' first.")

    expanded_text = gs.expand_member_refs(args.text, members_by_id)
    mentions = gs.extract_mentions(expanded_text, members_by_id)
    sender = members_by_id[sender_id]
    data = {
        "from": sender_id,
        "text": expanded_text,
        "mentions": mentions,
        "directive": bool(sender["role"] == "boss" and mentions),
    }
    if args.rationale:
        data["rationale"] = {"summary": args.rationale_title or ("选模与决策依据" if state["lang"] == "zh" else "Decision rationale"), "items": args.rationale}
    if args.evidence:
        data["evidence"] = args.evidence
    if args.card_item:
        data["card"] = {"title": args.card_title or "", "items": args.card_item}
    if args.meta:
        data["meta"] = args.meta
    if args.reply_to:
        data["reply_to"] = args.reply_to

    evt = gs.append_event(group_dir, "msg.post", data)
    routing = _route_peer_mentions(group_dir, state, evt["id"], sender, mentions, expanded_text)
    _print_json({"ok": True, "event": evt, "routing": routing})
    return 0


def _cmd_decision(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if not state["group_id"]:
        raise ValueError(f"No initialized group found at {group_dir}.")
    _require_active(state, group_dir)
    members_by_id = {m["id"]: m for m in state["members"]}
    did = args.decision_id or f"dec_{secrets.token_hex(4)}"
    data = {
        "decision_id": did,
        "from": _default_sender(args) or "owner",
        "title": args.title,
        "text": gs.expand_member_refs(args.text, members_by_id),
        "options": args.option,
    }
    if args.gate_id:
        data["gate_id"] = args.gate_id
    evt = gs.append_event(group_dir, "decision.open", data)
    _print_json({"ok": True, "decision_id": did, "event": evt})
    return 0


def _cmd_resolve(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    _require_active(state, group_dir)
    dec = next((d for d in state["decisions"] if d["decision_id"] == args.decision_id), None)
    if not dec:
        raise ValueError(f"Unknown decision_id '{args.decision_id}'.")
    if dec["status"] == "resolved":
        _print_json({"ok": True, "idempotent": True, "decision": dec})
        return 0
    if dec["options"] and args.choice not in dec["options"]:
        raise ValueError(f"Choice '{args.choice}' not in options {dec['options']}.")
    evt = gs.append_event(
        group_dir,
        "decision.resolve",
        {
            "decision_id": args.decision_id,
            "choice": args.choice,
            "by": args.by,
            "note": args.note or "",
            "gate_id": dec.get("gate_id") or "",
        },
    )
    _print_json({"ok": True, "idempotent": False, "event": evt})
    return 0


def _cmd_status(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if args.member and args.status is not None:
        _require_active(state, group_dir)
        if not any(m["id"] == args.member for m in state["members"]):
            raise ValueError(f"Unknown member id '{args.member}'.")
        evt = gs.append_event(group_dir, "member.upsert", {"id": args.member, "status": args.status})
        _print_json({"ok": True, "seq": evt["seq"], "member": args.member, "status": args.status})
        return 0
    _print_json({
        "group_dir": str(group_dir),
        "active": state["active"],
        "disbanded": state["disbanded"],
        "group_id": state["group_id"],
        "title": state["title"],
        "last_seq": state["last_seq"],
        "message_count": len(state["messages"]),
        "open_decisions": [d for d in state["decisions"] if d["status"] == "open"],
        "members": [
            {"id": m["id"], "name": m["name"], "role": m["role"], "status": m["status"], "dispatch_id": m["dispatch_id"], "worktree": m["worktree"]}
            for m in state["members"]
        ],
    })
    return 0


def _cmd_stats(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    members_by_id = {m["id"]: m for m in state["members"]}

    by_type = {"message": 0, "system": 0, "decision": 0}
    by_role = {role: 0 for role in ("boss", "coordinator", "advisor", "worker", "auditor", "unknown")}
    by_member = {}
    mention_counts = {}
    for msg in state["messages"]:
        mtype = msg.get("type")
        if mtype in by_type:
            by_type[mtype] += 1
        if mtype in ("message", "decision"):
            sender = members_by_id.get(msg.get("from"))
            by_role[sender["role"] if sender else "unknown"] += 1
            sender_id = msg.get("from") or "unknown"
            by_member[sender_id] = by_member.get(sender_id, 0) + 1
        for mid in (msg.get("mentions") or []):
            mention_counts[mid] = mention_counts.get(mid, 0) + 1

    top_mentions = sorted(
        (
            {"id": mid, "name": (members_by_id[mid].get("name") if mid in members_by_id else "") or mid, "count": count}
            for mid, count in mention_counts.items()
        ),
        key=lambda item: (-item["count"], item["id"]),
    )[: max(0, args.top)]

    decisions = state["decisions"]
    _print_json({
        "group_dir": str(group_dir),
        "group_id": state["group_id"],
        "title": state["title"],
        "active": state["active"],
        "disbanded": state["disbanded"],
        "last_seq": state["last_seq"],
        "messages": {"total": len(state["messages"]), "by_type": by_type},
        "by_role": by_role,
        "top_mentions": top_mentions,
        "by_member": by_member,
        "decisions": {
            "total": len(decisions),
            "open": sum(1 for d in decisions if d["status"] == "open"),
            "resolved": sum(1 for d in decisions if d["status"] == "resolved"),
            "avg_resolution_seconds": _avg_resolution_seconds(decisions),
        },
        "dispatches": state["dispatches"],
        "dispatches_count": len(state["dispatches"]),
        "worktrees": state["worktrees"],
        "worktrees_count": len(state["worktrees"]),
        "handoffs": [f.stem for f in sorted(_handoff_dir(group_dir).glob("*.md"))],
    })
    return 0


def _cmd_show(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    if args.since is not None:
        _print_json({"group_dir": str(group_dir), "events": gs.read_events(group_dir, since=args.since)})
        return 0
    _print_json(gs.load_state(group_dir))
    return 0


def _cmd_export(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if not state["group_id"]:
        raise ValueError(f"No group state found at {group_dir}.")
    content = render_markdown(state) if args.format == "markdown" else render_standalone_html(state, group_dir=group_dir)
    if args.out and args.out != "-":
        out_path = Path(args.out).expanduser().resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(content, encoding="utf-8")
        _print_json({"ok": True, "format": args.format, "path": str(out_path), "bytes": len(content.encode("utf-8"))})
    else:
        sys.stdout.write(content)
    return 0


def _handoff_dir(group_dir):
    return Path(group_dir) / "handoff"


def _avg_resolution_seconds(decisions):
    deltas = []
    for d in decisions:
        if d.get("status") != "resolved":
            continue
        created = d.get("ts")
        resolved = d.get("resolved_at")
        if isinstance(created, (int, float)) and isinstance(resolved, (int, float)) and resolved >= created:
            deltas.append(resolved - created)
    if not deltas:
        return None
    # Event timestamps are epoch milliseconds.
    return round(sum(deltas) / len(deltas) / 1000, 3)


def _cmd_handoff(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if not state["group_id"]:
        raise ValueError(f"No initialized group found at {group_dir}.")
    member = str(args.member or "").strip()
    if not member or any(ch in member for ch in "/\\") or member in (".", ".."):
        raise ValueError(f"Invalid member id '{args.member}'.")
    if not any(m["id"] == member for m in state["members"]):
        raise ValueError(f"Unknown member id '{member}'.")
    path = _handoff_dir(group_dir) / f"{member}.md"
    if args.show:
        if not path.is_file():
            _print_json({"ok": False, "error": "missing_handoff", "member": member, "path": str(path)})
            return 2
        _print_json({"ok": True, "member": member, "path": str(path), "content": path.read_text(encoding="utf-8")})
        return 0
    _require_active(state, group_dir)
    if args.file:
        raw = sys.stdin.read() if args.file == "-" else Path(args.file).read_text(encoding="utf-8")
        content = raw.strip()
    else:
        sections = [
            ("done", "已完成"),
            ("next", "下一步"),
            ("blockers", "阻塞/风险"),
            ("key_files", "关键文件"),
            ("tests", "测试命令与结果"),
        ]
        parts = [f"## {label}\n{getattr(args, attr).strip()}\n" for attr, label in sections if getattr(args, attr)]
        content = "\n".join(parts).strip()
    if not content:
        raise ValueError("Provide handoff content via --done/--next/--blockers/--key-files/--tests or --file.")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".md.tmp")
    tmp.write_text(f"# Handoff · {member}\n\n{content}\n", encoding="utf-8")
    os.replace(tmp, path)
    _print_json({"ok": True, "member": member, "path": str(path), "bytes": len(content)})
    return 0


def _cmd_brief(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if not state["group_id"]:
        raise ValueError(f"No initialized group found at {group_dir}.")
    _require_active(state, group_dir)
    payload = {}
    for field in ("title", "announcement_title", "background", "goal", "scope", "acceptance", "phase", "summary", "risk"):
        val = getattr(args, field, None)
        if val is not None:
            payload[field] = val
    if not payload:
        raise ValueError("Provide at least one field (--background/--goal/--scope/--acceptance/--phase/--summary/--title).")
    evt = gs.append_event(group_dir, "group.update", payload)
    _print_json({"ok": True, "seq": evt["seq"], "updated": payload})
    return 0


def _cmd_rename(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if not state["group_id"]:
        raise ValueError(f"No group state found at {group_dir}.")
    title = str(args.title or "").replace("\r", " ").replace("\n", " ").strip()[:80]
    if not title:
        raise ValueError("New title cannot be empty.")
    evt = gs.append_event(group_dir, "group.rename", {"title": title, "by": args.by}, allow_disbanded=True)
    _print_json({"ok": True, "seq": evt["seq"], "title": title})
    return 0


def _cmd_disband(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if not state["group_id"]:
        raise ValueError(f"No group state found at {group_dir}.")

    dispatches = state["dispatches"]
    worktrees = state["worktrees"]
    if not state["disbanded"]:
        gs.append_event(
            group_dir,
            "group.disband",
            {"by": args.by, "reason": args.reason or "", "dispatches": dispatches, "worktrees": worktrees},
        )
    pointer_removed = gs.remove_workspace_pointer(state.get("workspace_root"))
    cleared = gs.clear_group_dir(group_dir) if args.clear else False

    sessions_script = str(SCRIPTS_DIR / "sessions.py")
    _print_json({
        "ok": True,
        "group_id": state["group_id"],
        "disbanded": True,
        "cleared": cleared,
        "pointer_removed": pointer_removed,
        "cleanup_targets": {
            "dispatches": dispatches,
            "worktrees": worktrees,
            "sessions_preview_cmd": f"python3 -B {sessions_script} scan --dispatches {' '.join(dispatches)}" if dispatches else None,
            "sessions_clean_cmd": f"python3 -B {sessions_script} clean --dispatches {' '.join(dispatches)} --execute" if dispatches else None,
            "worktree_rm_cmds": [f"orca worktree rm {wt}" for wt in worktrees],
        },
    })
    return 0


def build_parser():
    parser = argparse.ArgumentParser(
        description="Orca Project Group Chat atomic event-stream CLI and standalone HTML/Markdown archive exporter."
    )
    parser.add_argument("--dir", default=None, help="Explicit group state directory (defaults to $ORCA_GROUP_DIR or out-of-tree workspace hash).")
    parser.add_argument("--cwd", default=None, help="Workspace directory used to resolve the out-of-tree group dir.")
    parser.add_argument("--markdown", action="store_true", help="Shortcut: print current group stream as Markdown fallback to stdout.")
    sub = parser.add_subparsers(dest="cmd")

    p_init = sub.add_parser("init", help="Initialize a single-task Project Group Chat event stream.")
    p_init.add_argument("--group-id", default=None)
    p_init.add_argument("--title", default=None)
    p_init.add_argument("--announcement-title", default=None)
    p_init.add_argument("--background", default=None, help="Context/problem statement so newcomers understand why this task exists.")
    p_init.add_argument("--goal", default=None)
    p_init.add_argument("--scope", default=None, help="Modules/deliverables covered by this task.")
    p_init.add_argument("--acceptance", default=None)
    p_init.add_argument("--phase", default=None, help="Current stage (e.g. 需求对齐 / 并行实现 / 独立审计).")
    p_init.add_argument("--summary", default=None, help="One-line plain-language summary of current progress.")
    p_init.add_argument("--risk", default=None)
    p_init.add_argument("--lang", default=None)
    p_init.add_argument("--spec", default=None, help="Optional JSON file path or '-' for stdin.")
    p_init.add_argument("--members-json", default=None, help="Optional JSON array of initial members.")
    p_init.add_argument("--style", choices=("mix", "lorelei", "nice"), default="mix")
    p_init.add_argument("--seed", type=int, default=None)
    p_init.add_argument("--write-pointer", action="store_true", help="Write read-only .orca-group.json pointer (excluded via .git/info/exclude).")
    p_init.add_argument("--force", action="store_true", help="Overwrite an existing un-disbanded group without error.")

    p_mem = sub.add_parser("member", help="Register or update a group member.")
    p_mem.add_argument("--id", required=True)
    p_mem.add_argument("--role", default=None)
    p_mem.add_argument("--name", default=None)
    p_mem.add_argument("--agent", default=None)
    p_mem.add_argument("--model", default=None)
    p_mem.add_argument("--effort", default=None)
    p_mem.add_argument("--worktree", default=None)
    p_mem.add_argument("--dispatch-id", default=None)
    p_mem.add_argument("--session-id", default=None)
    p_mem.add_argument("--terminal-id", default=None)
    p_mem.add_argument("--status", default=None)
    p_mem.add_argument("--tag", default=None)
    p_mem.add_argument("--duty", default=None, help="One-line responsibility of this member in the task.")
    p_mem.add_argument("--seed", type=int, default=None)
    p_mem.add_argument("--announce", action="store_true", help="Append a system join notice.")

    p_say = sub.add_parser("say", help="Atomically append a message or system notice to the shared group stream.")
    p_say.add_argument("text", help="Message text (supports @nickname and @{member_id}; '@' is preserved).")
    p_say.add_argument("--from", dest="sender", default=None, help="Sender member id (or $ORCA_GROUP_MEMBER).")
    p_say.add_argument("--system", action="store_true", help="Append a centered system notice.")
    p_say.add_argument("--rationale", action="append", default=[], help="Collapsible rationale bullet (repeatable).")
    p_say.add_argument("--rationale-title", default=None)
    p_say.add_argument("--evidence", action="append", default=[], help="Evidence line (repeatable).")
    p_say.add_argument("--card-title", default=None)
    p_say.add_argument("--card-item", action="append", default=[], help="Structured sub-card item (repeatable).")
    p_say.add_argument("--meta", default=None)
    p_say.add_argument("--reply-to", default=None)

    p_dec = sub.add_parser("decision", help="Post an interactive clickable Decision Card.")
    p_dec.add_argument("--id", dest="decision_id", default=None)
    p_dec.add_argument("--from", dest="sender", default=None)
    p_dec.add_argument("--title", required=True)
    p_dec.add_argument("--text", required=True)
    p_dec.add_argument("--option", action="append", required=True, help="Clickable option (repeatable).")
    p_dec.add_argument("--gate-id", default=None, help="Optional Orca orchestration gate ID.")

    p_res = sub.add_parser("resolve", help="Idempotently resolve an open Decision Card.")
    p_res.add_argument("--id", dest="decision_id", required=True)
    p_res.add_argument("--choice", required=True)
    p_res.add_argument("--by", default="boss")
    p_res.add_argument("--note", default=None)

    p_st = sub.add_parser("status", help="Update a member's status or show group summary.")
    p_st.add_argument("--member", default=None)
    p_st.add_argument("--status", default=None)

    p_stats = sub.add_parser("stats", help="Print read-only aggregate stats for the current group.")
    p_stats.add_argument("--top", type=int, default=5, help="Maximum number of top-mentioned members to list (default 5).")

    p_show = sub.add_parser("show", help="Print reconstructed state JSON or events since a sequence number.")
    p_show.add_argument("--since", type=int, default=None)

    p_exp = sub.add_parser("export", help="Export standalone self-contained HTML or Markdown archive.")
    p_exp.add_argument("--format", choices=("html", "markdown"), default="html")
    p_exp.add_argument("--out", default="-", help="Output file path or '-' for stdout.")

    p_handoff = sub.add_parser("handoff", help="Write or read a member's progress/handoff artifact (survives context loss).")
    p_handoff.add_argument("--member", required=True, help="Member id that owns this handoff artifact.")
    p_handoff.add_argument("--done", default=None, help="What is already complete.")
    p_handoff.add_argument("--next", default=None, help="What comes next.")
    p_handoff.add_argument("--blockers", default=None, help="Open blockers or risks.")
    p_handoff.add_argument("--key-files", default=None, help="Key files or artifacts touched.")
    p_handoff.add_argument("--tests", default=None, help="Test commands and their results.")
    p_handoff.add_argument("--file", default=None, help="Read handoff Markdown from a file path or '-' for stdin.")
    p_handoff.add_argument("--show", action="store_true", help="Print the stored handoff artifact instead of writing it.")

    p_brief = sub.add_parser("brief", help="Update the shared Task Brief (background/goal/scope/acceptance/phase/summary).")
    p_brief.add_argument("--title", default=None)
    p_brief.add_argument("--announcement-title", default=None)
    p_brief.add_argument("--background", default=None)
    p_brief.add_argument("--goal", default=None)
    p_brief.add_argument("--scope", default=None)
    p_brief.add_argument("--acceptance", default=None)
    p_brief.add_argument("--phase", default=None)
    p_brief.add_argument("--summary", default=None)
    p_brief.add_argument("--risk", default=None)

    p_ren = sub.add_parser("rename", help="Rename the group (works on active or disbanded groups).")
    p_ren.add_argument("title", help="New group name.")
    p_ren.add_argument("--by", default="boss")

    p_dis = sub.add_parser("disband", help="Disband the group and return targeted worktree/session cleanup commands.")
    p_dis.add_argument("--by", default="boss")
    p_dis.add_argument("--reason", default=None)
    p_dis.add_argument("--clear", action="store_true", help="Delete the ephemeral group state directory after disbanding.")
    return parser


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.markdown:
        args.format = "markdown"
        args.out = "-"
        return _cmd_export(args)
    if not args.cmd:
        parser.print_help()
        return 1
    handlers = {
        "init": _cmd_init,
        "member": _cmd_member,
        "say": _cmd_say,
        "decision": _cmd_decision,
        "resolve": _cmd_resolve,
        "status": _cmd_status,
        "stats": _cmd_stats,
        "show": _cmd_show,
        "brief": _cmd_brief,
        "handoff": _cmd_handoff,
        "rename": _cmd_rename,
        "export": _cmd_export,
        "disband": _cmd_disband,
    }
    return handlers[args.cmd](args)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (ValueError, FileNotFoundError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        raise SystemExit(1)
