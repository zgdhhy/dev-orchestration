"""Render deterministic Orca Project Group Chat HTML visuals (and Markdown fallback) from compact JSON."""
import argparse
import hashlib
import html
import json
import os
from pathlib import Path
import re
import secrets
import sys

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import avatar as avatar_mod  # noqa: E402

ROLE_ALIASES = {
    **dict.fromkeys(("coordinator", "owner", "lead", "pm", "群主", "主控", "项目经理"), "coordinator"),
    **dict.fromkeys(("advisor", "参谋"), "advisor"),
    **dict.fromkeys(("worker", "executor", "执行", "执行者"), "worker"),
    **dict.fromkeys(("auditor", "reviewer", "审计", "独立审计"), "auditor"),
}
ROLE_ORDER = ("coordinator", "advisor", "worker", "auditor")
ROLE_META = {
    "coordinator": {"zh": "群主", "en": "Lead", "css": "r-owner"},
    "advisor": {"zh": "参谋", "en": "Advisor", "css": "r-advisor"},
    "worker": {"zh": "执行", "en": "Worker", "css": "r-worker"},
    "auditor": {"zh": "审计", "en": "Auditor", "css": "r-auditor"},
}
_RISK_LOW = {"zh": "低", "en": "Low", "css": "risk-low"}
_RISK_STD = {"zh": "中", "en": "Standard", "css": "risk-standard"}
_RISK_HIGH = {"zh": "高", "en": "High", "css": "risk-high"}
RISK_META = {
    **dict.fromkeys(("low", "低"), _RISK_LOW),
    **dict.fromkeys(("standard", "medium", "中"), _RISK_STD),
    **dict.fromkeys(("high", "高"), _RISK_HIGH),
}

AGENT_LOGO_FILES = {
    "antigravity": ("antigravity.svg", "Antigravity"),
    "codex": ("codex.svg", "Codex"),
    "openai": ("openai.svg", "OpenAI"),
    "gemini": ("gemini.svg", "Gemini"),
}
OPENCODE_INLINE_SVG = (
    '<svg class="agent-logo" viewBox="0 0 24 24" fill="currentColor" '
    'fill-rule="evenodd" aria-label="OpenCode">'
    '<path d="M16 6H8v12h8V6zm4 16H4V2h16v20z"/></svg>'
)
WORKTREE_INLINE_SVG = (
    '<svg class="wt-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" '
    'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    '<circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/>'
    '<circle cx="11.5" cy="6" r="1.6"/>'
    '<path d="M4.5 5.1v5.8M4.5 10.5c0-2.5 7-1.6 7-2.9"/></svg>'
)

CJK_RE = re.compile(r"[\u4e00-\u9fff]")
SAFE_SLUG_RE = re.compile(r"[^A-Za-z0-9_-]+")
INLINE_CODE_RE = re.compile(r"(`[^`]+`)")
EMAIL_OR_AT_RE = re.compile(
    r"(?P<email>[^\s@，,。:：、；;！？!（）()\[\]【】《》]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)"
    r"|(?P<prefix>^|[\s\u4e00-\u9fff（()）\[\]【】《》，,。:：、；;！？!])@(?=[A-Za-z0-9\u4e00-\u9fff{])"
)
MEMBER_REF_RE = re.compile(r"\{([A-Za-z0-9_-]+)\}")


def _strip_at_prefixes(text):
    """Strip group '@' prefixes while keeping complete email addresses intact."""
    return EMAIL_OR_AT_RE.sub(lambda m: m.group("email") if m.group("email") else m.group("prefix"), text)

CSS_TEMPLATE = """\
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
  background: var(--background, #ffffff);
  color: var(--foreground, #18181b);
  font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif);
  font-size: 13px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
.group-shell { background: var(--card, #ffffff); border: 1px solid var(--border, #e4e4e7); border-radius: var(--radius, 12px); overflow: hidden; }
.group-header, .pinned, .pending-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.group-title, .roster, .sender, .pending-left { display: flex; align-items: center; }
.roster, .sender, .pending-left, .pending-opts { flex-wrap: wrap; gap: 6px; }
.pending-opts { display: flex; }
.group-header { padding: 13px 16px; border-bottom: 1px solid var(--border, #e4e4e7); background: var(--card, #ffffff); }
.group-title { gap: 8px; font-size: 14px; font-weight: 650; }
.status-dot { width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0; }
.dot-live { background: #10b981; box-shadow: 0 0 0 3px color-mix(in srgb, #10b981 22%, transparent); }
.dot-done { background: #059669; }
.dot-blocked { background: #f59e0b; box-shadow: 0 0 0 3px color-mix(in srgb, #f59e0b 24%, transparent); }
.roster-chip, .risk-pill, .sys-pill, .av-pill, .model-combo, .pending-badge { border-radius: 999px; }
.roster-chip { font-size: 11px; padding: 2px 8px; background: var(--secondary, #f4f4f5); color: var(--secondary-foreground, #3f3f46); border: 1px solid var(--border, #e4e4e7); }
.pinned { margin: 12px 16px 0; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border, #e4e4e7); border-left: 3px solid var(--primary, #2563eb); background: color-mix(in srgb, var(--primary, #2563eb) 5%, var(--background, #ffffff)); font-size: 12px; }
.pinned-main { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: baseline; }
.pinned-main strong { font-weight: 600; }
.risk-pill { font-size: 11px; font-weight: 600; padding: 2px 8px; white-space: nowrap; }
.risk-low { background: color-mix(in srgb, #059669 14%, var(--background, #ffffff)); color: #059669; }
.risk-standard { background: color-mix(in srgb, #0284c7 14%, var(--background, #ffffff)); color: #0284c7; }
.risk-high { background: color-mix(in srgb, #dc2626 14%, var(--background, #ffffff)); color: #dc2626; }
.stream, .fold-body { display: flex; flex-direction: column; gap: 15px; }
.stream { margin: 12px 16px 16px; padding: 16px; border-radius: 10px; background: color-mix(in srgb, var(--muted, #f4f4f5) 68%, var(--background, #ffffff)); }
.history-fold { border: 1px dashed var(--border, #d4d4d8); border-radius: 9px; background: color-mix(in srgb, var(--background, #ffffff) 55%, transparent); }
.history-fold summary { list-style: none; cursor: pointer; padding: 7px 12px; font-size: 11.5px; font-weight: 500; color: var(--muted-foreground, #71717a); display: flex; align-items: center; justify-content: center; gap: 6px; user-select: none; }
.history-fold summary::-webkit-details-marker { display: none; }
.history-fold summary::before { content: "▸"; font-size: 10px; transition: transform 0.15s ease; }
.history-fold[open] summary::before { transform: rotate(90deg); }
.history-fold[open] summary { border-bottom: 1px dashed var(--border, #d4d4d8); }
.fold-body { padding: 14px 12px; }
.sys-pill { align-self: center; font-size: 11px; color: var(--muted-foreground, #71717a); background: color-mix(in srgb, var(--background, #ffffff) 84%, var(--muted, #f4f4f5)); border: 1px solid var(--border, #e4e4e7); padding: 3px 10px; text-align: center; }
.msg { display: flex; align-items: flex-start; gap: 11px; }
.msg.owner { flex-direction: row-reverse; }
.av-wrap { position: relative; width: 40px; height: 40px; flex-shrink: 0; margin-bottom: 5px; }
.av-img { width: 100%; height: 100%; border-radius: 12px; display: block; object-fit: cover; border: 1px solid color-mix(in srgb, var(--border, #e4e4e7) 85%, transparent); }
.av-pill { position: absolute; bottom: -7px; left: 50%; transform: translateX(-50%); border: 2px solid var(--background, #ffffff); font-size: 9.5px; font-weight: 700; line-height: 1; color: #ffffff; padding: 3px 6px; white-space: nowrap; letter-spacing: 0.02em; }
.r-owner { background: linear-gradient(135deg, #2563eb, #3b82f6); }
.r-advisor { background: linear-gradient(135deg, #7c3aed, #9333ea); }
.r-worker { background: linear-gradient(135deg, #059669, #10b981); }
.r-auditor { background: linear-gradient(135deg, #0284c7, #0ea5e9); }
.msg-body { max-width: 82%; display: flex; flex-direction: column; gap: 4px; }
.msg.owner .msg-body { align-items: flex-end; }
.sender { font-size: 12.5px; }
.sender-name { font-weight: 650; color: var(--foreground, #18181b); }
.msg.owner .sender { justify-content: flex-end; }
.agent-logo { width: 14px; height: 14px; display: inline-block; flex-shrink: 0; }
.agent-mono { width: 15px; height: 15px; border-radius: 4px; font-size: 9.5px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; background: var(--secondary, #f4f4f5); color: var(--secondary-foreground, #3f3f46); border: 1px solid var(--border, #e4e4e7); flex-shrink: 0; }
.model-combo, .wt-tag, .meta-tag, .bubble code, .evidence { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); }
.model-combo, .wt-tag, .meta-tag { font-size: 10.5px; font-weight: 500; }
.model-combo, .wt-tag { display: inline-flex; align-items: center; color: var(--muted-foreground, #52525b); }
.model-combo { gap: 5px; padding: 1px 7px; background: var(--background, #ffffff); border: 1px solid var(--border, #e4e4e7); }
.model-combo .sep { opacity: 0.38; }
.model-combo .eff-high { color: #7c3aed; font-weight: 600; }
.model-combo .eff-extreme { color: #b45309; font-weight: 600; }
.wt-tag, .meta-tag { padding: 1px 6px; border-radius: 6px; }
.wt-tag { gap: 3px; background: color-mix(in srgb, var(--secondary, #f4f4f5) 85%, transparent); }
.wt-ico { width: 11px; height: 11px; opacity: 0.72; flex-shrink: 0; }
.meta-tag { color: var(--muted-foreground, #71717a); background: color-mix(in srgb, var(--secondary, #f4f4f5) 75%, transparent); }
.state-tag { font-size: 10.5px; font-weight: 600; padding: 1px 6px; border-radius: 6px; background: color-mix(in srgb, #10b981 14%, var(--background, #ffffff)); color: #059669; }
.state-tag.warn { background: color-mix(in srgb, #f59e0b 16%, var(--background, #ffffff)); color: #b45309; }
.bubble { padding: 9px 12px; border-radius: 12px; background: var(--background, #ffffff); border: 1px solid var(--border, #e4e4e7); font-size: 12.5px; line-height: 1.55; word-break: break-word; }
.msg.owner .bubble { background: color-mix(in srgb, var(--primary, #2563eb) 10%, var(--background, #ffffff)); border-color: color-mix(in srgb, var(--primary, #2563eb) 28%, var(--border, #e4e4e7)); }
.bubble code { font-size: 11.5px; padding: 1px 4px; border-radius: 4px; background: color-mix(in srgb, var(--muted, #f4f4f5) 85%, transparent); }
.member-ref { font-weight: 650; color: var(--primary, #2563eb); }
.evidence { margin-top: 7px; padding: 6px 9px; border-radius: 7px; background: color-mix(in srgb, var(--muted, #f4f4f5) 75%, var(--background, #ffffff)); border: 1px solid var(--border, #e4e4e7); font-size: 11px; color: var(--muted-foreground, #71717a); display: flex; flex-direction: column; gap: 2px; }
.subcard { margin-top: 7px; padding: 7px 10px; border-radius: 8px; background: color-mix(in srgb, var(--muted, #f4f4f5) 60%, var(--background, #ffffff)); border: 1px solid var(--border, #e4e4e7); font-size: 11.5px; }
.subcard-title { font-weight: 600; margin-bottom: 3px; color: var(--foreground, #18181b); }
.subcard ul { padding-left: 16px; color: var(--muted-foreground, #52525b); display: flex; flex-direction: column; gap: 2px; }
.pending-bar { margin: 0 16px 16px; padding: 10px 13px; border-radius: 9px; border: 1px solid color-mix(in srgb, var(--primary, #2563eb) 32%, var(--border, #e4e4e7)); background: color-mix(in srgb, var(--primary, #2563eb) 7%, var(--background, #ffffff)); font-size: 12px; }
.pending-left { gap: 8px; }
.pending-badge { font-size: 10.5px; font-weight: 700; padding: 2px 7px; background: var(--primary, #2563eb); color: var(--primary-foreground, #ffffff); white-space: nowrap; }
.pending-opt { font-size: 11px; padding: 2px 8px; border-radius: 6px; background: var(--background, #ffffff); border: 1px solid var(--border, #e4e4e7); color: var(--foreground, #18181b); }
"""


def detect_lang(spec):
    explicit = (spec.get("lang") or "").strip().lower()
    if explicit in ("zh", "zh-cn", "cn"):
        return "zh"
    if explicit in ("en", "en-us"):
        return "en"
    probe = " ".join(str(spec.get(k) or "") for k in ("title", "goal", "acceptance"))
    return "zh" if CJK_RE.search(probe) else "en"


def normalize_role(raw):
    key = (raw or "worker").strip().lower()
    if key in ROLE_ALIASES:
        return ROLE_ALIASES[key]
    raise ValueError(f"Unknown member role '{raw}'. Use coordinator, advisor, worker, or auditor.")


def derive_group_prefix(spec, explicit_prefix=None):
    raw = explicit_prefix or spec.get("group_id") or ""
    if raw:
        slug = SAFE_SLUG_RE.sub("-", str(raw).strip().lower()).strip("-_")[:20]
        if slug:
            return slug if slug.startswith("gc-") else f"gc-{slug}"
    digest = hashlib.sha1(f"{spec.get('title', '')}|{spec.get('goal', '')}".encode("utf-8")).hexdigest()[:6]
    return f"gc-{digest}"


def normalize_message_text(text, members_by_id=None):
    """Strip group '@' prefixes and expand {member_id} placeholders to plain display names."""
    cleaned = _strip_at_prefixes(text)
    if not members_by_id:
        return cleaned
    return MEMBER_REF_RE.sub(
        lambda m: members_by_id[m.group(1)]["name"] if m.group(1) in members_by_id else m.group(0),
        cleaned,
    )


def format_rich_text(text, members_by_id=None):
    """Escape HTML safely, strip '@', expand {member_id}, highlight member names & `code`."""
    cleaned = _strip_at_prefixes(text)
    name_set = {m["name"] for m in (members_by_id or {}).values() if m.get("name")}
    name_pat = (
        re.compile("(" + "|".join(re.escape(n) for n in sorted(name_set, key=len, reverse=True)) + ")")
        if name_set
        else None
    )

    def _escape_names(val):
        if name_pat is None:
            return html.escape(val)
        out, pos = [], 0
        for m in name_pat.finditer(val):
            if m.start() > pos:
                out.append(html.escape(val[pos : m.start()]))
            out.append(f'<span class="member-ref">{html.escape(m.group(1))}</span>')
            pos = m.end()
        if pos < len(val):
            out.append(html.escape(val[pos:]))
        return "".join(out)

    def _render_plain(seg):
        out, pos = [], 0
        for m in MEMBER_REF_RE.finditer(seg):
            if m.start() > pos:
                out.append(_escape_names(seg[pos : m.start()]))
            mid = m.group(1)
            if members_by_id and mid in members_by_id:
                out.append(f'<span class="member-ref">{html.escape(members_by_id[mid]["name"])}</span>')
            else:
                out.append(_escape_names(m.group(0)))
            pos = m.end()
        if pos < len(seg):
            out.append(_escape_names(seg[pos:]))
        return "".join(out)

    parts, last = [], 0
    for m in INLINE_CODE_RE.finditer(cleaned):
        if m.start() > last:
            parts.append(_render_plain(cleaned[last : m.start()]))
        parts.append(f"<code>{html.escape(m.group(0)[1:-1])}</code>")
        last = m.end()
    if last < len(cleaned):
        parts.append(_render_plain(cleaned[last:]))
    return "".join(parts).replace("\n", "<br>")


def render_agent_logo(agent):
    key = (agent or "").strip().lower()
    if key == "opencode":
        return OPENCODE_INLINE_SVG
    if key in AGENT_LOGO_FILES:
        fname, alt = AGENT_LOGO_FILES[key]
        return f'<img class="agent-logo" src="{fname}" alt="{alt}">'
    return f'<span class="agent-mono" aria-hidden="true">{html.escape((key[:1] or "?").upper())}</span>'


def prepare_members(spec, *, out_dir=None, style="mix", bg_mode="pastel", seed=None, prefix=None):
    raw_members = spec.get("members") or []
    if not isinstance(raw_members, list) or not raw_members:
        raise ValueError("Input JSON must contain a non-empty 'members' list.")

    lang = detect_lang(spec)
    group_prefix = derive_group_prefix(spec, explicit_prefix=prefix)
    members_by_id, ordered, auto_targets, auto_stem_to_id, explicit_names = {}, [], [], {}, {}

    for item in raw_members:
        if not isinstance(item, dict) or not item.get("id"):
            raise ValueError("Each member must be an object with a non-empty 'id'.")
        mid = str(item["id"]).strip()
        if mid in members_by_id:
            raise ValueError(f"Duplicate member id: {mid!r}")
        raw_name = str(item.get("name") or "").strip()[:3]

        custom_avatar = item.get("avatar")
        if custom_avatar:
            av_file = str(custom_avatar).strip()
        else:
            av_stem = f"{group_prefix}-{mid}"
            av_file = avatar_mod.sanitize_filename(av_stem)
            auto_targets.append(av_stem)
            auto_stem_to_id[av_stem] = mid
            if raw_name:
                explicit_names[av_stem] = raw_name

        member = {
            "id": mid,
            "role": normalize_role(item.get("role")),
            "agent": str(item.get("agent") or "").strip(),
            "name": raw_name,
            "model": str(item.get("model") or "").strip(),
            "effort": str(item.get("effort") or "").strip(),
            "worktree": str(item.get("worktree") or "").strip(),
            "tag": str(item.get("tag") or "").strip(),
            "avatar": av_file,
        }
        members_by_id[mid] = member
        ordered.append(member)

    avatar_report = None
    if out_dir is not None:
        avatar_report = avatar_mod.generate_batch(
            auto_targets, out_dir=out_dir, style=style, seed=seed, bg_mode=bg_mode,
            lang=lang, display_names=explicit_names, copy_logos=True, skip_existing=True,
        )
        for av_item in avatar_report["avatars"]:
            mid = auto_stem_to_id.get(av_item["name"])
            if mid and not members_by_id[mid]["name"]:
                members_by_id[mid]["name"] = av_item["display_name"]

    # Fill any remaining unnamed members (e.g., --markdown mode or custom avatar without name).
    used_names = {m["name"] for m in ordered if m["name"]}
    fallback_seed = seed if seed is not None else int(hashlib.sha1(group_prefix.encode("utf-8")).hexdigest()[:12], 16)
    name_rng = avatar_mod.random.Random(fallback_seed)
    for m in ordered:
        if not m["name"]:
            m["name"] = avatar_mod.pick_short_name(name_rng, lang=lang, avoid=used_names)
            used_names.add(m["name"])

    return ordered, members_by_id, avatar_report


def split_messages_for_fold(messages, fold_after=8, keep_recent=6):
    if not fold_after or fold_after <= 0 or len(messages) <= fold_after:
        return [], messages
    cut = max(1, len(messages) - keep_recent)
    # Keep a leading system event attached to the visible recent block if it sits right at the boundary.
    if cut > 1 and messages[cut - 1].get("type") == "system":
        cut -= 1
    return messages[:cut], messages[cut:]


def _require_member(msg, members_by_id):
    sender_id = msg.get("from")
    if sender_id not in members_by_id:
        raise ValueError(f"Message references unknown member id: {sender_id!r}")
    return members_by_id[sender_id]


def _render_message_html(msg, members_by_id, lang):
    if msg.get("type") == "system":
        return f'<div class="sys-pill">{format_rich_text(str(msg.get("text") or ""), members_by_id)}</div>'

    member = _require_member(msg, members_by_id)
    rm = ROLE_META[member["role"]]
    pill_label = rm[lang]
    msg_cls = "msg owner" if member["role"] == "coordinator" else "msg"

    meta_parts = []
    if member["model"] or member["effort"]:
        bits = [f"<span>{html.escape(member['model'])}</span>"] if member["model"] else []
        if member["effort"]:
            eff_key = member["effort"].strip().lower()
            eff_cls = ' class="eff-extreme"' if eff_key in ("xhigh", "max", "ultra", "persistent") else (' class="eff-high"' if eff_key == "high" else "")
            if bits:
                bits.append('<span class="sep">/</span>')
            bits.append(f"<span{eff_cls}>{html.escape(member['effort'])}</span>")
        meta_parts.append(f'<span class="model-combo">{"".join(bits)}</span>')
    if member["worktree"]:
        meta_parts.append(f'<span class="wt-tag">{WORKTREE_INLINE_SVG}<span>{html.escape(member["worktree"])}</span></span>')
    if member["tag"]:
        meta_parts.append(f'<span class="meta-tag">{html.escape(member["tag"])}</span>')
    if msg.get("meta"):
        meta_text = str(msg["meta"])
        warn_cls = " warn" if any(k in meta_text.lower() for k in ("warn", "block", "fail", "卡点", "阻断", "失败", "⚠")) else ""
        meta_parts.append(f'<span class="state-tag{warn_cls}">{html.escape(meta_text)}</span>')

    extras = []
    evidence = msg.get("evidence")
    if evidence:
        lines = evidence if isinstance(evidence, list) else [evidence]
        ev_html = "".join(f"<div>{html.escape(str(line))}</div>" for line in lines if str(line).strip())
        if ev_html:
            extras.append(f'<div class="evidence">{ev_html}</div>')
    card = msg.get("card")
    if isinstance(card, dict):
        ctitle = html.escape(str(card.get("title") or ""))
        lis = "".join(f"<li>{format_rich_text(str(it), members_by_id)}</li>" for it in (card.get("items") or []) if str(it).strip())
        if ctitle or lis:
            title_block = f'<div class="subcard-title">{ctitle}</div>' if ctitle else ""
            list_block = f"<ul>{lis}</ul>" if lis else ""
            extras.append(f'<div class="subcard">{title_block}{list_block}</div>')

    return (
        f'<div class="{msg_cls}">'
        f'<div class="av-wrap"><img class="av-img" src="{html.escape(member["avatar"])}" alt="{html.escape(pill_label)}">'
        f'<span class="av-pill {rm["css"]}">{html.escape(pill_label)}</span></div>'
        f'<div class="msg-body">'
        f'<div class="sender">{render_agent_logo(member["agent"])}<span class="sender-name">{html.escape(member["name"])}</span>{"".join(meta_parts)}</div>'
        f'<div class="bubble">{format_rich_text(str(msg.get("text") or ""), members_by_id)}{"".join(extras)}</div>'
        f"</div></div>"
    )


def render_html(spec, ordered_members, members_by_id, *, fold_after=8):
    lang = detect_lang(spec)
    is_zh = lang == "zh"
    title = str(spec.get("title") or ("项目群" if is_zh else "Project Group"))
    dot_cls = {"live": "dot-live", "done": "dot-done", "blocked": "dot-blocked"}.get(
        str(spec.get("status") or "live").strip().lower(), "dot-live"
    )

    counts = {r: 0 for r in ROLE_ORDER}
    for m in ordered_members:
        counts[m["role"]] += 1
    roster_chips = "".join(
        f'<span class="roster-chip">{html.escape(ROLE_META[r][lang])} · {counts[r]}</span>'
        for r in ROLE_ORDER if counts[r] > 0
    )

    goal, acceptance = str(spec.get("goal") or "").strip(), str(spec.get("acceptance") or "").strip()
    risk_info = RISK_META.get(str(spec.get("risk") or "standard").strip().lower(), _RISK_STD)
    pinned_html = ""
    if goal or acceptance or spec.get("risk"):
        segs = [f'<span><strong>{"📌 群公告" if is_zh else "📌 Pinned"}</strong></span>']
        if goal:
            segs.append(f'<span><strong>{"目标：" if is_zh else "Goal: "}</strong>{html.escape(goal)}</span>')
        if acceptance:
            segs.append(f'<span><strong>{"验收：" if is_zh else "Acceptance: "}</strong>{html.escape(acceptance)}</span>')
        risk_lbl = f"风险：{risk_info['zh']}" if is_zh else f"Risk: {risk_info['en']}"
        pinned_html = (
            f'<div class="pinned"><div class="pinned-main">{"".join(segs)}</div>'
            f'<span class="risk-pill {risk_info["css"]}">{html.escape(risk_lbl)}</span></div>'
        )

    folded, recent = split_messages_for_fold(spec.get("messages") or [], fold_after=fold_after)
    stream_parts = []
    if folded:
        summary_text = f"展开早期 {len(folded)} 条群聊记录" if is_zh else f"Show {len(folded)} earlier group updates"
        folded_html = "\n".join(_render_message_html(m, members_by_id, lang) for m in folded)
        stream_parts.append(
            f'<details class="history-fold"><summary>{html.escape(summary_text)}</summary>'
            f'<div class="fold-body">{folded_html}</div></details>'
        )
    stream_parts.extend(_render_message_html(m, members_by_id, lang) for m in recent)

    pending_html = ""
    pending = spec.get("pending")
    if isinstance(pending, dict) and pending.get("text"):
        p_lbl = html.escape(str(pending.get("label") or ("待办" if is_zh else "Pending")))
        p_txt = format_rich_text(str(pending["text"]), members_by_id)
        opts = pending.get("options") or []
        opt_chips = "".join(f'<span class="pending-opt">{html.escape(str(o))}</span>' for o in opts)
        opts_html = f'<div class="pending-opts">{opt_chips}</div>' if opts else ""
        pending_html = f'<div class="pending-bar"><div class="pending-left"><span class="pending-badge">{p_lbl}</span><span>{p_txt}</span></div>{opts_html}</div>'

    return (
        f'<!DOCTYPE html>\n<html lang="{"zh-CN" if is_zh else "en"}">\n<head>\n'
        f'<meta charset="UTF-8">\n<meta name="viewport" content="width=device-width, initial-scale=1.0">\n'
        f'<title>{html.escape(title)}</title>\n<style>\n{CSS_TEMPLATE}</style>\n</head>\n<body>\n'
        f'<div class="group-shell">\n'
        f'  <div class="group-header">\n'
        f'    <div class="group-title"><span class="status-dot {dot_cls}"></span><span>{html.escape(title)}</span></div>\n'
        f'    <div class="roster">{roster_chips}</div>\n  </div>\n'
        f'  {pinned_html}\n  <div class="stream">\n    {"".join(stream_parts)}\n  </div>\n'
        f'  {pending_html}\n</div>\n</body>\n</html>\n'
    )


def render_markdown(spec, ordered_members, members_by_id):
    lang = detect_lang(spec)
    is_zh = lang == "zh"
    colon = "：" if is_zh else ": "
    title = str(spec.get("title") or ("项目群" if is_zh else "Project Group"))
    goal, acceptance = str(spec.get("goal") or "").strip(), str(spec.get("acceptance") or "").strip()
    risk_info = RISK_META.get(str(spec.get("risk") or "standard").strip().lower(), _RISK_STD)

    lines = [
        f"> **📌 置顶群公告 · {title}**（风险：{risk_info['zh']}）"
        if is_zh
        else f"> **📌 Pinned · {title}** (Risk: {risk_info['en']})"
    ]
    summary_bits = [
        b for b in (
            f"**{'目标' if is_zh else 'Goal'}**{colon}{goal}" if goal else "",
            f"**{'验收' if is_zh else 'Acceptance'}**{colon}{acceptance}" if acceptance else "",
        ) if b
    ]
    if summary_bits:
        lines.append(f"> {(' ｜ ' if is_zh else ' | ').join(summary_bits)}")
    lines.append("")

    for msg in spec.get("messages") or []:
        if msg.get("type") == "system":
            lines.append(f"*— {normalize_message_text(str(msg.get('text') or ''), members_by_id)} —*")
            continue
        m = _require_member(msg, members_by_id)
        role_lbl = ROLE_META[m["role"]][lang]
        model_spec = "/".join(b for b in (m["model"], m["effort"]) if b)
        spec_bits = [b for b in (m["agent"], model_spec, m["worktree"], m["tag"], str(msg.get("meta") or "").strip()) if b]
        spec_str = (f"（{' · '.join(spec_bits)}）" if is_zh else f" ({' · '.join(spec_bits)})") if spec_bits else ""
        head = f"{role_lbl} · {m['name']}" if m["role"] == "coordinator" else f"`[{role_lbl}]` {m['name']}"
        text = normalize_message_text(str(msg.get("text") or "").strip(), members_by_id)
        lines.append(f"- **{head}**{spec_str}{colon}{text}")
        ev = msg.get("evidence")
        if ev:
            lines.extend(f"  - `{e}`" for e in (ev if isinstance(ev, list) else [ev]))
        card = msg.get("card")
        if isinstance(card, dict) and card.get("items"):
            items = [normalize_message_text(str(x), members_by_id) for x in card["items"]]
            if card.get("title"):
                ct = normalize_message_text(str(card["title"]), members_by_id)
                lines.append(f"  - **{ct}**: " + "; ".join(items))
            else:
                lines.extend(f"  - {x}" for x in items)

    pending = spec.get("pending")
    if isinstance(pending, dict) and pending.get("text"):
        lbl = pending.get("label") or ("待办" if is_zh else "Pending")
        lines.extend(["", f"**{lbl}**{colon}{normalize_message_text(str(pending['text']), members_by_id)}"])
        lines.extend(f"{idx}. {opt}" for idx, opt in enumerate(pending.get("options") or [], 1))

    return "\n".join(lines).rstrip() + "\n"


def sanitize_html_filename(name):
    raw = name.strip()
    if raw.lower().endswith(".html"):
        raw = raw[:-5]
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", raw).strip(".-")
    if not cleaned:
        raise ValueError(f"Invalid HTML filename: {name!r}")
    return f"{cleaned}.html"


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Render Orca Project Group Chat HTML visual (or Markdown fallback) from JSON."
    )
    parser.add_argument("--input", default="-", help="Path to group state JSON file, or '-' for stdin (default: '-').")
    parser.add_argument("--out", default=None, help="Output directory for HTML & avatars (defaults to $ORCA_CHAT_SCRATCH_DIR).")
    parser.add_argument("--file", default=None, help="Output HTML bare filename (default: project-group-<hex>.html).")
    parser.add_argument("--style", choices=("mix", "lorelei", "nice"), default="mix", help="Avatar engine passed to avatar.py (default: mix).")
    parser.add_argument("--bg", default="pastel", help="Avatar backdrop style: pastel (default), white, transparent, or #RRGGBB.")
    parser.add_argument("--avatar-prefix", default=None, help="Optional prefix for generated avatar filenames (defaults to gc-<group_id>).")
    parser.add_argument("--fold-after", type=int, default=8, help="Fold earlier messages inside native <details> when total messages exceed N (0 disables, default: 8).")
    parser.add_argument("--seed", type=int, default=None, help="Optional integer seed for reproducible avatar generation.")
    parser.add_argument("--markdown", action="store_true", help="Output silent Markdown fallback to stdout instead of writing HTML/assets.")
    args = parser.parse_args(argv)

    raw_text = sys.stdin.read() if args.input == "-" else Path(args.input).read_text(encoding="utf-8")
    spec = json.loads(raw_text)
    if not isinstance(spec, dict):
        raise ValueError("Top-level JSON value must be an object.")

    if args.markdown:
        ordered, members_by_id, _ = prepare_members(spec, out_dir=None, prefix=args.avatar_prefix)
        sys.stdout.write(render_markdown(spec, ordered, members_by_id))
        return 0

    out_dir = args.out or os.environ.get("ORCA_CHAT_SCRATCH_DIR")
    if not out_dir:
        parser.error("Provide --out DIR (or set ORCA_CHAT_SCRATCH_DIR), or use --markdown.")

    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    ordered, members_by_id, avatar_report = prepare_members(
        spec, out_dir=out_path, style=args.style, bg_mode=args.bg, seed=args.seed, prefix=args.avatar_prefix,
    )

    html_name = sanitize_html_filename(args.file) if args.file else f"project-group-{secrets.token_hex(3)}.html"
    dest = out_path / html_name
    dest.write_text(render_html(spec, ordered, members_by_id, fold_after=args.fold_after), encoding="utf-8")

    title = str(spec.get("title") or "Project Group").replace('"', "'")
    folded, recent = split_messages_for_fold(spec.get("messages") or [], fold_after=args.fold_after)
    reused_by_file = {a["file"]: a.get("reused", False) for a in (avatar_report or {}).get("avatars", [])}
    result = {
        "file": html_name,
        "path": str(dest),
        "visual_tag": f'::orca-visual{{file="{html_name}" title="{title}"}}',
        "message_count": len(spec.get("messages") or []),
        "folded_count": len(folded),
        "visible_count": len(recent),
        "avatars": [
            {"id": m["id"], "name": m["name"], "file": m["avatar"], "reused": reused_by_file.get(m["avatar"], False)}
            for m in ordered
        ],
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (ValueError, FileNotFoundError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        raise SystemExit(1)
