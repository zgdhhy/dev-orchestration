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
from filelock import exclusive_lock  # noqa: E402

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
EMAIL_RE = re.compile(r"[^\s@，,。:：、；;！？!（）()\[\]【】《》]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")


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
            if not common.is_absolute():
                common = (base / common).resolve()
            else:
                common = common.resolve()
            if common.name == ".git":
                return common.parent
            return common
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


def ensure_member_avatar(group_dir, group_id, member, *, lang="zh", avoid_names=None, style="mix", bg_mode="pastel", seed=None):
    """Ensure a member has a stable short nickname (<=3 chars) and SVG avatar under <group_dir>/avatars/."""
    avatars_dir = Path(group_dir) / "avatars"
    avatars_dir.mkdir(parents=True, exist_ok=True)
    prefix = f"gc-{SAFE_SLUG_RE.sub('-', str(group_id).strip().lower()).strip('-_')[:20] or 'group'}"
    mid = member["id"]
    role = member["role"]
    raw_name = str(member.get("name") or "").strip()[:3]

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
        return existing_name[:3], av_file

    explicit = {av_stem: raw_name} if raw_name else {}
    report = avatar_mod.generate_batch(
        [av_stem],
        out_dir=avatars_dir,
        style=style,
        seed=seed,
        bg_mode=bg_mode,
        lang=lang,
        display_names=explicit,
        copy_logos=True,
        skip_existing=True,
    )
    av_rec = report["avatars"][0]
    chosen = raw_name or av_rec["display_name"]
    if avoid_names and chosen in avoid_names and not raw_name:
        rng = avatar_mod.random.Random(secrets.randbits(64))
        chosen = avatar_mod.pick_short_name(rng, lang=lang, avoid=avoid_names)
        # Update title tag in generated SVG so future reads stay consistent.
        svg_text = dest.read_text(encoding="utf-8")
        svg_text = re.sub(r"<title>[^<]*</title>", f"<title>{avatar_mod._xml_escape(chosen)}</title>", svg_text, count=1)
        dest.write_text(svg_text, encoding="utf-8")
    return chosen[:3], av_rec["file"]


def read_events(group_dir, since=0):
    """Read events from events.jsonl (optionally filtering seq > since)."""
    path = Path(group_dir) / EVENTS_FILENAME
    if not path.is_file():
        return []
    events = []
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            stripped = line.strip()
            if not stripped:
                continue
            try:
                evt = json.loads(stripped)
            except json.JSONDecodeError:
                continue
            if isinstance(evt, dict) and int(evt.get("seq") or 0) > since:
                events.append(evt)
    return events


def append_event(group_dir, event_type, data, *, event_id=None, ts=None):
    """Atomically append one versioned event to events.jsonl under an exclusive cross-platform lock."""
    gdir = Path(group_dir)
    gdir.mkdir(parents=True, mode=0o700, exist_ok=True)
    path = gdir / EVENTS_FILENAME
    with exclusive_lock(gdir):
        last_seq = 0
        if path.is_file():
            with path.open("r", encoding="utf-8") as fh:
                for line in fh:
                    stripped = line.strip()
                    if not stripped:
                        continue
                    try:
                        parsed = json.loads(stripped)
                        seq = int(parsed.get("seq") or 0)
                        if seq > last_seq:
                            last_seq = seq
                    except (ValueError, TypeError):
                        continue
        evt = {
            "v": SCHEMA_VERSION,
            "seq": last_seq + 1,
            "id": event_id or f"evt_{secrets.token_hex(6)}",
            "ts": int(ts if ts is not None else time.time() * 1000),
            "type": event_type,
            "data": data,
        }
        line_bytes = (json.dumps(evt, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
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
        "goal": "",
        "acceptance": "",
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
            state["goal"] = str(data.get("goal") or "")
            state["acceptance"] = str(data.get("acceptance") or "")
            state["risk"] = normalize_risk(data.get("risk"))
            state["lang"] = detect_lang(data.get("lang"), state["title"], state["goal"], state["acceptance"])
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

        elif etype == "member.upsert":
            mid = str(data.get("id") or "").strip()
            if not mid:
                continue
            existing = members_map.get(mid)
            if existing is None:
                entry = {
                    "id": mid,
                    "role": normalize_role(data.get("role")),
                    "name": str(data.get("name") or "").strip(),
                    "agent": str(data.get("agent") or "").strip(),
                    "model": str(data.get("model") or "").strip(),
                    "effort": str(data.get("effort") or "").strip(),
                    "worktree": str(data.get("worktree") or "").strip(),
                    "dispatch_id": str(data.get("dispatch_id") or "").strip(),
                    "session_id": str(data.get("session_id") or "").strip(),
                    "terminal_id": str(data.get("terminal_id") or "").strip(),
                    "status": str(data.get("status") or "").strip(),
                    "tag": str(data.get("tag") or "").strip(),
                    "avatar": str(data.get("avatar") or "").strip(),
                }
                members_map[mid] = entry
                member_order.append(mid)
            else:
                if data.get("role"):
                    existing["role"] = normalize_role(data.get("role"))
                for key in ("name", "agent", "model", "effort", "worktree", "dispatch_id", "session_id", "terminal_id", "status", "tag", "avatar"):
                    if key in data and data[key] is not None:
                        existing[key] = str(data[key]).strip()
            cur = members_map[mid]
            if cur["dispatch_id"] and cur["dispatch_id"] not in dispatches_seen:
                dispatches_seen.add(cur["dispatch_id"])
            if cur["worktree"] and cur["worktree"] not in ("main", "current", ".") and cur["worktree"] not in worktrees_seen:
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


def write_workspace_pointer(workspace_root, group_dir, group_id, title):
    """Write an immutable read-only Custom Editor trigger pointer and add it to .git/info/exclude."""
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

    # Exclude the pointer from git status so tasks.py revision stays 100% clean.
    git_dir = root / ".git"
    if git_dir.is_dir():
        exclude = git_dir / "info" / "exclude"
        exclude.parent.mkdir(parents=True, exist_ok=True)
        existing = exclude.read_text(encoding="utf-8") if exclude.is_file() else ""
        lines = existing.splitlines()
        if POINTER_FILENAME not in lines:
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


def clear_group_dir(group_dir):
    gdir = Path(group_dir)
    if gdir.exists():
        shutil.rmtree(gdir)
        return True
    return False
