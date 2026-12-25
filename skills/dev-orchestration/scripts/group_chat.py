"""Render Orca Project Group Chat zero-script inline HTML (full/delta) and Markdown fallback."""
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
    **dict.fromkeys(("boss", "user", "human", "老板", "用户", "你"), "boss"),
    **dict.fromkeys(("coordinator", "owner", "lead", "pm", "群主", "主控", "项目经理"), "coordinator"),
    **dict.fromkeys(("advisor", "参谋"), "advisor"),
    **dict.fromkeys(("worker", "executor", "执行", "执行者"), "worker"),
    **dict.fromkeys(("auditor", "reviewer", "审计", "独立审计"), "auditor"),
}
ROLE_ORDER = ("coordinator", "advisor", "worker", "auditor")
ROLE_META = {
    "boss": {"zh": "老板", "en": "Boss", "css": "r-boss"},
    "coordinator": {"zh": "主控", "en": "Lead", "css": "r-owner"},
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
STATUS_STYLE = {
    **dict.fromkeys(("working", "running", "active", "auditing", "工作中", "执行中", "思考中", "审计中"), "st-live"),
    **dict.fromkeys(("done", "passed", "delivered", "已交付", "已完成", "通过"), "st-done"),
    **dict.fromkeys(("blocked", "rework", "warn", "failed", "卡点", "返修中", "打回", "阻断"), "st-warn"),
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
  background: var(--background, var(--gc-bg, #ffffff));
  color: var(--foreground, var(--gc-fg, #18181b));
  font-family: var(--font-sans, "Inter", "Noto Sans CJK SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif);
  font-size: 13.5px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
.group-shell {
  background: var(--card, var(--gc-card, #ffffff));
  border: 1px solid var(--border, var(--gc-border, #e4e4e7));
  border-radius: var(--radius, 12px);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
/* 1. Compact IM-style top bar (no "项目群" prefix) */
.chat-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  background: var(--card, var(--gc-card, #ffffff));
  border-bottom: 1px solid var(--border, var(--gc-border, #e4e4e7));
}
.topbar-l { display: flex; align-items: center; gap: 8px; min-width: 0; }
.chat-name { font-size: 14px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-cnt { font-size: 12px; color: var(--muted-foreground, var(--gc-muted-fg, #71717a)); flex-shrink: 0; }
.delta-shell .stream { padding: 14px 16px 16px; }
.status-footer {
  padding: 7px 14px;
  border-top: 1px solid var(--border, var(--gc-border, #e4e4e7));
  background: color-mix(in srgb, var(--muted, var(--gc-muted, #f4f4f5)) 38%, var(--card, var(--gc-card, #ffffff)));
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px;
}
.st-pills { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.st-pill {
  display: inline-flex; align-items: center; gap: 4px;
  font-size: 11px; color: var(--muted-foreground, var(--gc-muted-fg, #71717a));
  padding: 2px 7px; border-radius: 999px;
  background: color-mix(in srgb, var(--muted, var(--gc-muted, #f4f4f5)) 75%, transparent);
}
.st-pill strong { color: var(--foreground, var(--gc-fg, #18181b)); font-weight: 550; }
.st-dot { width: 6px; height: 6px; border-radius: 999px; background: #a1a1aa; flex-shrink: 0; }
.st-live .st-dot { background: #10b981; box-shadow: 0 0 0 2px color-mix(in srgb, #10b981 26%, transparent); }
.st-done .st-dot { background: #059669; }
.st-warn .st-dot { background: #f59e0b; }
/* 2. Full-bleed IM pinned notice strip (Feishu / Telegram style) */
.pinned {
  border-bottom: 1px solid var(--border, var(--gc-border, #e4e4e7));
  background: color-mix(in srgb, var(--muted, var(--gc-muted, #f4f4f5)) 52%, var(--card, var(--gc-card, #ffffff)));
}
.pinned summary {
  list-style: none; cursor: pointer; user-select: none;
  padding: 7px 14px;
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  font-size: 12px;
}
.pinned summary::-webkit-details-marker { display: none; }
.pinned-l { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1; }
.pinned-tag {
  font-size: 10.5px; font-weight: 650; padding: 1px 6px; border-radius: 4px;
  background: color-mix(in srgb, #d97706 16%, transparent);
  color: var(--gc-pin-fg, #b45309); white-space: nowrap; flex-shrink: 0;
}
.pinned-txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--foreground, var(--gc-fg, #18181b)); font-weight: 500; }
.pinned-r { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.pinned-more { font-size: 11px; color: var(--muted-foreground, var(--gc-muted-fg, #71717a)); white-space: nowrap; }
.pinned-more::after { content: " ▾"; display: inline-block; transition: transform 0.15s ease; }
.pinned[open] .pinned-more::after { transform: rotate(180deg); }
.pinned-body {
  padding: 8px 14px 10px;
  border-top: 1px dashed var(--border, var(--gc-border, #e4e4e7));
  font-size: 12px; color: var(--muted-foreground, var(--gc-muted-fg, #52525b));
  display: flex; flex-direction: column; gap: 3px;
}
.pinned-body strong { color: var(--foreground, var(--gc-fg, #18181b)); font-weight: 600; }
.risk-pill { font-size: 10.5px; font-weight: 600; padding: 1px 7px; border-radius: 999px; white-space: nowrap; }
.risk-low { background: color-mix(in srgb, #10b981 15%, transparent); color: var(--gc-rk-low, #059669); }
.risk-standard { background: color-mix(in srgb, #0ea5e9 15%, transparent); color: var(--gc-rk-std, #0284c7); }
.risk-high { background: color-mix(in srgb, #ef4444 15%, transparent); color: var(--gc-rk-high, #dc2626); }
/* 3. Full-bleed chat canvas */
.stream, .fold-body { display: flex; flex-direction: column; gap: 14px; }
.stream {
  padding: 16px 16px 18px;
  background: color-mix(in srgb, var(--muted, var(--gc-muted, #f4f4f5)) 42%, var(--background, var(--gc-bg, #ffffff)));
}
.history-fold { align-self: stretch; }
.history-fold summary {
  list-style: none; cursor: pointer; user-select: none;
  padding: 4px 10px; font-size: 11.5px; color: var(--muted-foreground, var(--gc-muted-fg, #71717a));
  display: flex; align-items: center; justify-content: center; gap: 6px;
}
.history-fold summary::-webkit-details-marker, .rationale summary::-webkit-details-marker { display: none; }
.history-fold summary::before, .history-fold summary::after {
  content: ""; height: 1px; flex: 1; max-width: 90px;
  background: var(--border, var(--gc-border, #e4e4e7));
}
.fold-body { padding-top: 12px; }
/* Pure IM centered system notice (no heavy pill border) */
.sys-pill {
  align-self: center;
  font-size: 11.5px;
  color: var(--muted-foreground, var(--gc-muted-fg, #71717a));
  padding: 2px 8px;
  text-align: center;
}
/* Messages & directional IM bubbles */
.msg { display: flex; align-items: flex-start; gap: 10px; }
.msg.boss { flex-direction: row-reverse; }
.av-wrap { position: relative; width: 38px; height: 38px; flex-shrink: 0; margin-top: 2px; margin-bottom: 5px; }
.av-img { width: 100%; height: 100%; border-radius: 10px; display: block; object-fit: cover; }
.av-pill {
  position: absolute; bottom: -6px; left: 50%; transform: translateX(-50%);
  border: 1.5px solid var(--background, var(--gc-bg, #ffffff));
  border-radius: 999px; font-size: 9px; font-weight: 700; line-height: 1;
  color: #ffffff; padding: 2.5px 5.5px; white-space: nowrap; letter-spacing: 0.02em;
}
.r-boss { background: linear-gradient(135deg, #b45309, #d97706); }
.r-owner { background: linear-gradient(135deg, #2563eb, #3b82f6); }
.r-advisor { background: linear-gradient(135deg, #7c3aed, #9333ea); }
.r-worker { background: linear-gradient(135deg, #059669, #10b981); }
.r-auditor { background: linear-gradient(135deg, #0284c7, #0ea5e9); }
.msg-body { max-width: 76%; display: flex; flex-direction: column; gap: 4px; }
.msg.boss .msg-body { align-items: flex-end; }
.sender { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 12px; padding: 0 2px; }
.msg.boss .sender { justify-content: flex-end; }
.sender-name { font-weight: 650; color: var(--foreground, var(--gc-fg, #18181b)); }
.agent-logo { width: 13px; height: 13px; display: inline-block; flex-shrink: 0; }
.agent-mono { width: 14px; height: 14px; border-radius: 4px; font-size: 9px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; background: var(--secondary, var(--gc-sec, #f4f4f5)); color: var(--secondary-foreground, var(--gc-sec-fg, #3f3f46)); flex-shrink: 0; }
/* Subtle, borderless metadata beside name so chat feels conversational, not tabular */
.model-combo, .wt-tag, .meta-tag, .bubble code, .evidence { font-family: var(--font-mono, "JetBrains Mono", "DejaVu Sans Mono", ui-monospace, SFMono-Regular, Menlo, monospace); }
.model-combo, .wt-tag, .meta-tag { font-size: 10.5px; font-weight: 450; color: var(--muted-foreground, var(--gc-muted-fg, #71717a)); }
.model-combo { display: inline-flex; align-items: center; gap: 3px; opacity: 0.88; }
.model-combo .sep { opacity: 0.45; }
.model-combo .eff-high { color: var(--gc-eff-high, #7c3aed); font-weight: 600; }
.model-combo .eff-extreme { color: var(--gc-eff-ext, #b45309); font-weight: 600; }
.wt-tag { display: inline-flex; align-items: center; gap: 3px; opacity: 0.82; }
.wt-ico { width: 11px; height: 11px; opacity: 0.72; flex-shrink: 0; }
.meta-tag { opacity: 0.78; }
.state-tag { font-size: 10.5px; font-weight: 600; color: var(--gc-rk-low, #059669); }
.state-tag.warn { color: var(--gc-eff-ext, #b45309); }
/* Soft, borderless directional IM bubbles */
.bubble {
  padding: 9px 13px;
  border-radius: 4px 14px 14px 14px;
  background: var(--gc-bubble, #ffffff);
  box-shadow: 0 1px 2px color-mix(in srgb, #000000 6%, transparent);
  font-size: 13px;
  line-height: 1.58;
  word-break: break-word;
}
.msg.coordinator .bubble {
  background: var(--gc-bubble-lead, color-mix(in srgb, #2563eb 8%, #ffffff));
}
.msg.boss .bubble {
  border-radius: 14px 4px 14px 14px;
  background: var(--gc-bubble-boss, color-mix(in srgb, #d97706 14%, #ffffff));
}
.bubble code { font-size: 11.5px; padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--foreground, var(--gc-fg, #18181b)) 8%, transparent); }
.member-ref { font-weight: 650; color: var(--primary, var(--gc-primary, #2563eb)); }
/* Lightweight inline-style collapsible rationale (no heavy box) */
.rationale { margin-top: 7px; padding-top: 6px; border-top: 1px dashed color-mix(in srgb, var(--foreground, var(--gc-fg, #18181b)) 14%, transparent); font-size: 11.5px; }
.rationale summary { list-style: none; cursor: pointer; user-select: none; display: inline-flex; align-items: center; gap: 5px; color: var(--muted-foreground, var(--gc-muted-fg, #71717a)); font-weight: 500; }
.rationale summary::before { content: "▸"; font-size: 10px; transition: transform 0.15s ease; }
.rationale[open] summary::before { transform: rotate(90deg); }
.rationale-body { margin-top: 5px; color: var(--muted-foreground, var(--gc-muted-fg, #52525b)); }
.rationale-body ul { padding-left: 15px; display: flex; flex-direction: column; gap: 2px; }
.evidence { margin-top: 6px; padding-top: 5px; border-top: 1px dashed color-mix(in srgb, var(--foreground, var(--gc-fg, #18181b)) 12%, transparent); font-size: 11px; color: var(--muted-foreground, var(--gc-muted-fg, #71717a)); display: flex; flex-direction: column; gap: 2px; }
.subcard { margin-top: 7px; padding: 6px 9px; border-radius: 8px; background: color-mix(in srgb, var(--foreground, var(--gc-fg, #18181b)) 5%, transparent); font-size: 12px; }
.subcard-title { font-weight: 600; margin-bottom: 2px; color: var(--foreground, var(--gc-fg, #18181b)); }
.subcard ul { padding-left: 15px; color: var(--muted-foreground, var(--gc-muted-fg, #52525b)); display: flex; flex-direction: column; gap: 2px; }
/* 4. IM-style subtle bottom status footer */
.pending-bar {
  padding: 9px 14px;
  border-top: 1px solid var(--border, var(--gc-border, #e4e4e7));
  background: var(--card, var(--gc-card, #ffffff));
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;
  font-size: 12px; color: var(--muted-foreground, var(--gc-muted-fg, #71717a));
}
.pending-left { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
.pending-badge { font-size: 10.5px; font-weight: 650; padding: 1.5px 7px; border-radius: 999px; background: color-mix(in srgb, var(--primary, var(--gc-primary, #2563eb)) 14%, transparent); color: var(--primary, var(--gc-primary, #2563eb)); white-space: nowrap; }
.pending-opts { display: flex; flex-wrap: wrap; gap: 6px; }
.pending-opt { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--secondary, var(--gc-sec, #f4f4f5)); color: var(--foreground, var(--gc-fg, #18181b)); }
@media (prefers-color-scheme: dark) {
  body {
    --gc-bg: #141416;
    --gc-fg: #f4f4f5;
    --gc-card: #1a1b1f;
    --gc-border: #2a2c34;
    --gc-muted: #1e2026;
    --gc-muted-fg: #9ca3af;
    --gc-sec: #262830;
    --gc-sec-fg: #e4e4e7;
    --gc-primary: #60a5fa;
    --gc-pin-fg: #fbbf24;
    --gc-rk-low: #34d399;
    --gc-rk-std: #38bdf8;
    --gc-rk-high: #f87171;
    --gc-eff-high: #a78bfa;
    --gc-eff-ext: #fbbf24;
    --gc-bubble: #24262e;
    --gc-bubble-lead: #1e293b;
    --gc-bubble-boss: #362817;
  }
}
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
    raise ValueError(f"Unknown member role '{raw}'. Use boss, coordinator, advisor, worker, or auditor.")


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
    members_by_id, ordered, auto_targets, auto_stem_to_id, explicit_names, fixed_boss = {}, [], [], {}, {}, []

    for item in raw_members:
        if not isinstance(item, dict) or not item.get("id"):
            raise ValueError("Each member must be an object with a non-empty 'id'.")
        mid = str(item["id"]).strip()
        if mid in members_by_id:
            raise ValueError(f"Duplicate member id: {mid!r}")
        role = normalize_role(item.get("role"))
        raw_name = str(item.get("name") or "").strip()[:3]
        if role == "boss" and not raw_name:
            raw_name = "老板" if lang == "zh" else "Boss"

        custom_avatar = item.get("avatar")
        if custom_avatar:
            av_file = str(custom_avatar).strip()
        elif role == "boss":
            av_file = avatar_mod.sanitize_filename(f"{group_prefix}-{mid}")
            fixed_boss.append((mid, av_file, raw_name))
        else:
            av_stem = f"{group_prefix}-{mid}"
            av_file = avatar_mod.sanitize_filename(av_stem)
            auto_targets.append(av_stem)
            auto_stem_to_id[av_stem] = mid
            if raw_name:
                explicit_names[av_stem] = raw_name

        member = {
            "id": mid,
            "role": role,
            "agent": str(item.get("agent") or "").strip(),
            "name": raw_name,
            "model": str(item.get("model") or "").strip(),
            "effort": str(item.get("effort") or "").strip(),
            "worktree": str(item.get("worktree") or "").strip(),
            "status": str(item.get("status") or "").strip(),
            "tag": str(item.get("tag") or "").strip(),
            "avatar": av_file,
        }
        members_by_id[mid] = member
        ordered.append(member)

    avatar_report = None
    if out_dir is not None:
        out_path = Path(out_dir)
        out_path.mkdir(parents=True, exist_ok=True)
        boss_records = []
        if fixed_boss:
            parts_data = avatar_mod.load_parts()
            for mid, av_file, bname in fixed_boss:
                dest = out_path / av_file
                reused = dest.is_file()
                if not reused:
                    dest.write_text(avatar_mod.render_boss_avatar(parts_data, title=bname), encoding="utf-8")
                boss_records.append({"name": mid, "display_name": bname, "file": av_file, "reused": reused})
        avatar_report = avatar_mod.generate_batch(
            auto_targets, out_dir=out_path, style=style, seed=seed, bg_mode=bg_mode,
            lang=lang, display_names=explicit_names, copy_logos=True, skip_existing=True,
        )
        for av_item in avatar_report["avatars"]:
            mid = auto_stem_to_id.get(av_item["name"])
            if mid and not members_by_id[mid]["name"]:
                members_by_id[mid]["name"] = av_item["display_name"]
        avatar_report["avatars"] = boss_records + avatar_report["avatars"]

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
    if cut > 1 and messages[cut - 1].get("type") == "system":
        cut -= 1
    return messages[:cut], messages[cut:]


def _require_member(msg, members_by_id):
    sender_id = msg.get("from")
    if sender_id not in members_by_id:
        raise ValueError(f"Message references unknown member id: {sender_id!r}")
    return members_by_id[sender_id]


def _normalize_rationale(raw, lang):
    if not raw:
        return None, []
    default_sum = "选模与决策依据" if lang == "zh" else "Decision rationale"
    if isinstance(raw, str):
        text = raw.strip()
        return (default_sum, [text]) if text else (None, [])
    if isinstance(raw, list):
        items = [str(x).strip() for x in raw if str(x).strip()]
        return (default_sum, items) if items else (None, [])
    if isinstance(raw, dict):
        summary = str(raw.get("summary") or raw.get("title") or default_sum).strip()
        raw_items = raw.get("items") or ([raw["text"]] if raw.get("text") else [])
        items = [str(x).strip() for x in raw_items if str(x).strip()]
        return (summary, items) if items else (None, [])
    return None, []


def _render_message_html(msg, members_by_id, lang, msg_idx=0):
    if msg.get("type") == "system":
        return f'<div class="sys-pill">{format_rich_text(str(msg.get("text") or ""), members_by_id)}</div>'

    member = _require_member(msg, members_by_id)
    role = member["role"]
    rm = ROLE_META[role]
    pill_label = rm[lang]
    msg_cls = f"msg {role}" if role in ("boss", "coordinator") else "msg"

    meta_parts = []
    if role != "boss":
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
    rat_sum, rat_items = _normalize_rationale(msg.get("rationale"), lang)
    if rat_items:
        lis = "".join(f"<li>{format_rich_text(it, members_by_id)}</li>" for it in rat_items)
        extras.append(
            f'<details class="rationale" data-fold-id="rat-{msg_idx}">'
            f"<summary>{html.escape(rat_sum)}</summary>"
            f'<div class="rationale-body"><ul>{lis}</ul></div></details>'
        )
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

    logo_html = "" if role == "boss" else render_agent_logo(member["agent"])
    return (
        f'<div class="{msg_cls}">'
        f'<div class="av-wrap"><img class="av-img" src="{html.escape(member["avatar"])}" alt="{html.escape(pill_label)}">'
        f'<span class="av-pill {rm["css"]}">{html.escape(pill_label)}</span></div>'
        f'<div class="msg-body">'
        f'<div class="sender">{logo_html}<span class="sender-name">{html.escape(member["name"])}</span>{"".join(meta_parts)}</div>'
        f'<div class="bubble">{format_rich_text(str(msg.get("text") or ""), members_by_id)}{"".join(extras)}</div>'
        f"</div></div>"
    )


def _clean_title(raw_title, is_zh):
    text = str(raw_title or "").strip()
    for prefix in ("项目群 · ", "项目群·", "Project Group · ", "Project Group·"):
        if text.startswith(prefix):
            text = text[len(prefix):].strip()
    return text or ("任务看板" if is_zh else "Task Board")


def _select_messages(messages, members_by_id, *, view="full", since=0, include_boss=False):
    if view not in ("full", "delta"):
        raise ValueError(f"Invalid --view value '{view}'. Use full or delta.")
    if since < 0:
        raise ValueError("--since must be >= 0.")
    selected = list(messages[since:]) if since else list(messages)
    if view == "delta" and not include_boss:
        filtered = []
        for msg in selected:
            if msg.get("type") == "system":
                filtered.append(msg)
                continue
            sender = members_by_id.get(str(msg.get("from") or ""))
            if sender and sender["role"] == "boss":
                continue
            filtered.append(msg)
        return filtered
    return selected


def render_html(spec, ordered_members, members_by_id, *, fold_after=8, view="full", since=0, include_boss=False):
    is_delta = view == "delta"
    lang = detect_lang(spec)
    is_zh = lang == "zh"
    title = _clean_title(spec.get("title"), is_zh)

    status_pills = []
    for m in ordered_members:
        if m["role"] != "boss" and m["status"]:
            st_cls = STATUS_STYLE.get(m["status"].strip().lower(), "")
            cls_attr = f"st-pill {st_cls}".strip()
            status_pills.append(
                f'<span class="{cls_attr}"><span class="st-dot"></span>'
                f'<strong>{html.escape(m["name"])}</strong>'
                f'<span class="st-txt">{html.escape(m["status"])}</span></span>'
            )

    topbar_html = ""
    pinned_html = ""
    if not is_delta:
        topbar_html = (
            f'<div class="chat-topbar">'
            f'<div class="topbar-l"><span class="chat-name">{html.escape(title)}</span>'
            f'<span class="chat-cnt">({len(ordered_members)})</span></div>'
            f'</div>'
        )
        goal, acceptance = str(spec.get("goal") or "").strip(), str(spec.get("acceptance") or "").strip()
        risk_info = RISK_META.get(str(spec.get("risk") or "standard").strip().lower(), _RISK_STD)
        if goal or acceptance or spec.get("risk"):
            tag_lbl = "群公告" if is_zh else "Pinned"
            more_lbl = "详情" if is_zh else "Details"
            custom_summary = str(spec.get("announcement_title") or spec.get("summary") or "").strip()
            summary_line = custom_summary or title
            if goal and summary_line == goal:
                summary_line = "任务目标与验收标准" if is_zh else "Goal & Acceptance"
            risk_lbl = f"风险 · {risk_info['zh']}" if is_zh else f"Risk · {risk_info['en']}"
            body_rows = []
            if goal:
                body_rows.append(f'<div><strong>{"目标：" if is_zh else "Goal: "}</strong>{html.escape(goal)}</div>')
            if acceptance:
                body_rows.append(f'<div><strong>{"验收：" if is_zh else "Acceptance: "}</strong>{html.escape(acceptance)}</div>')
            pinned_html = (
                f'<details class="pinned"><summary>'
                f'<div class="pinned-l"><span class="pinned-tag">{tag_lbl}</span>'
                f'<span class="pinned-txt">{html.escape(summary_line)}</span></div>'
                f'<div class="pinned-r"><span class="risk-pill {risk_info["css"]}">{html.escape(risk_lbl)}</span>'
                f'<span class="pinned-more">{more_lbl}</span></div></summary>'
                f'<div class="pinned-body">{"".join(body_rows)}</div></details>'
            )

    status_footer_html = (
        f'<div class="status-footer"><div class="st-pills">{"".join(status_pills)}</div></div>'
        if status_pills
        else ""
    )

    selected = _select_messages(
        spec.get("messages") or [], members_by_id, view=view, since=since, include_boss=include_boss,
    )
    folded, recent = split_messages_for_fold(selected, fold_after=0 if is_delta else fold_after)
    stream_parts = []
    if folded:
        summary_text = f"展开早期 {len(folded)} 条群聊记录" if is_zh else f"Show {len(folded)} earlier group updates"
        folded_html = "\n".join(_render_message_html(m, members_by_id, lang, i) for i, m in enumerate(folded))
        stream_parts.append(
            f'<details class="history-fold">'
            f"<summary>{html.escape(summary_text)}</summary>"
            f'<div class="fold-body">{folded_html}</div></details>'
        )
    offset = len(folded)
    stream_parts.extend(_render_message_html(m, members_by_id, lang, offset + i) for i, m in enumerate(recent))

    pending_html = ""
    pending = spec.get("pending")
    if isinstance(pending, dict) and pending.get("text"):
        p_lbl = html.escape(str(pending.get("label") or ("待办" if is_zh else "Pending")))
        p_txt = format_rich_text(str(pending["text"]), members_by_id)
        opts = pending.get("options") or []
        opt_chips = "".join(f'<span class="pending-opt">{html.escape(str(o))}</span>' for o in opts)
        opts_html = f'<div class="pending-opts">{opt_chips}</div>' if opts else ""
        pending_html = f'<div class="pending-bar"><div class="pending-left"><span class="pending-badge">{p_lbl}</span><span>{p_txt}</span></div>{opts_html}</div>'

    shell_cls = "group-shell delta-shell" if is_delta else "group-shell"
    sections = [s for s in (topbar_html, pinned_html, f'<div class="stream">\n    {"".join(stream_parts)}\n  </div>', status_footer_html, pending_html) if s]
    body_inner = "\n  ".join(sections)

    return (
        f'<!DOCTYPE html>\n<html lang="{"zh-CN" if is_zh else "en"}">\n<head>\n'
        f'<meta charset="UTF-8">\n<meta name="viewport" content="width=device-width, initial-scale=1.0">\n'
        f'<title>{html.escape(title)}</title>\n<style>\n{CSS_TEMPLATE}</style>\n</head>\n<body>\n'
        f'<div class="{shell_cls}">\n  {body_inner}\n</div>\n</body>\n</html>\n'
    )


def render_markdown(spec, ordered_members, members_by_id, *, view="full", since=0, include_boss=False):
    is_delta = view == "delta"
    lang = detect_lang(spec)
    is_zh = lang == "zh"
    colon = "：" if is_zh else ": "
    title = str(spec.get("title") or ("项目群" if is_zh else "Project Group"))
    goal, acceptance = str(spec.get("goal") or "").strip(), str(spec.get("acceptance") or "").strip()
    risk_info = RISK_META.get(str(spec.get("risk") or "standard").strip().lower(), _RISK_STD)
    active_status = [f"{m['name']}({m['status']})" for m in ordered_members if m["role"] != "boss" and m["status"]]

    lines = []
    if not is_delta:
        lines.append(
            f"> **📌 置顶群公告 · {title}**（风险：{risk_info['zh']}）"
            if is_zh
            else f"> **📌 Pinned · {title}** (Risk: {risk_info['en']})"
        )
        summary_bits = [
            b for b in (
                f"**{'目标' if is_zh else 'Goal'}**{colon}{goal}" if goal else "",
                f"**{'验收' if is_zh else 'Acceptance'}**{colon}{acceptance}" if acceptance else "",
            ) if b
        ]
        if summary_bits:
            lines.append(f"> {(' ｜ ' if is_zh else ' | ').join(summary_bits)}")
        lines.append("")

    selected = _select_messages(
        spec.get("messages") or [], members_by_id, view=view, since=since, include_boss=include_boss,
    )
    for msg in selected:
        if msg.get("type") == "system":
            lines.append(f"*— {normalize_message_text(str(msg.get('text') or ''), members_by_id)} —*")
            continue
        m = _require_member(msg, members_by_id)
        role_lbl = ROLE_META[m["role"]][lang]
        if m["role"] == "boss":
            spec_bits = [str(msg.get("meta") or "").strip()]
            head = f"{role_lbl}" if m["name"] == role_lbl else f"{role_lbl} · {m['name']}"
        else:
            model_spec = "/".join(b for b in (m["model"], m["effort"]) if b)
            spec_bits = [m["agent"], model_spec, m["worktree"], m["tag"], str(msg.get("meta") or "").strip()]
            head = f"{role_lbl} · {m['name']}" if m["role"] == "coordinator" else f"`[{role_lbl}]` {m['name']}"
        spec_bits = [b for b in spec_bits if b]
        spec_str = (f"（{' · '.join(spec_bits)}）" if is_zh else f" ({' · '.join(spec_bits)})") if spec_bits else ""
        text = normalize_message_text(str(msg.get("text") or "").strip(), members_by_id)
        lines.append(f"- **{head}**{spec_str}{colon}{text}")
        rat_sum, rat_items = _normalize_rationale(msg.get("rationale"), lang)
        if rat_items:
            norm_rat = [normalize_message_text(it, members_by_id) for it in rat_items]
            lines.append(f"  - **{rat_sum}**: " + "; ".join(norm_rat))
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

    if active_status:
        lines.extend(["", f"> **{'状态' if is_zh else 'Status'}**{colon}{' · '.join(active_status)}"])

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
        description="Render Orca Project Group Chat zero-script inline HTML (full or delta) or Markdown fallback."
    )
    parser.add_argument("--input", default="-", help="Path to group state JSON file, or '-' for stdin (default: '-').")
    parser.add_argument("--out", default=None, help="Output directory for HTML & avatars (defaults to $ORCA_CHAT_SCRATCH_DIR).")
    parser.add_argument("--file", default=None, help="Output HTML bare filename (defaults to gc-<group_id>-<view>-<hex>.html).")
    parser.add_argument("--view", choices=("full", "delta"), default="full", help="full: header + pinned announcement + full history (opening/closeout); delta: continuation frame with new messages + bottom status strip.")
    parser.add_argument("--since", type=int, default=0, help="Render messages starting at index N (useful when appending to one state JSON with --view delta).")
    parser.add_argument("--include-boss", action="store_true", help="Include boss bubbles inside --view delta (by default delta omits boss echoes since the user just posted in main chat).")
    parser.add_argument("--style", choices=("mix", "lorelei", "nice"), default="mix", help="Avatar engine passed to avatar.py (default: mix).")
    parser.add_argument("--bg", default="pastel", help="Avatar backdrop style: pastel (default), white, transparent, or #RRGGBB.")
    parser.add_argument("--avatar-prefix", default=None, help="Optional prefix for generated avatar filenames (defaults to gc-<group_id>).")
    parser.add_argument("--fold-after", type=int, default=8, help="Fold earlier messages inside native <details> in full view when total messages exceed N (0 disables, default: 8).")
    parser.add_argument("--seed", type=int, default=None, help="Optional integer seed for reproducible avatar generation.")
    parser.add_argument("--markdown", action="store_true", help="Output silent Markdown fallback to stdout instead of writing HTML/assets.")
    args = parser.parse_args(argv)

    raw_text = sys.stdin.read() if args.input == "-" else Path(args.input).read_text(encoding="utf-8")
    spec = json.loads(raw_text)
    if not isinstance(spec, dict):
        raise ValueError("Top-level JSON value must be an object.")

    if args.markdown:
        ordered, members_by_id, _ = prepare_members(spec, out_dir=None, prefix=args.avatar_prefix)
        sys.stdout.write(
            render_markdown(
                spec, ordered, members_by_id,
                view=args.view, since=args.since, include_boss=args.include_boss,
            )
        )
        return 0

    out_dir = args.out or os.environ.get("ORCA_CHAT_SCRATCH_DIR")
    if not out_dir:
        parser.error("Provide --out DIR (or set ORCA_CHAT_SCRATCH_DIR), or use --markdown.")

    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    ordered, members_by_id, avatar_report = prepare_members(
        spec, out_dir=out_path, style=args.style, bg_mode=args.bg, seed=args.seed, prefix=args.avatar_prefix,
    )

    prefix = derive_group_prefix(spec, explicit_prefix=args.avatar_prefix)
    html_name = sanitize_html_filename(args.file) if args.file else f"{prefix}-{args.view}-{secrets.token_hex(3)}.html"
    dest = out_path / html_name
    dest.write_text(
        render_html(
            spec, ordered, members_by_id,
            fold_after=args.fold_after, view=args.view, since=args.since, include_boss=args.include_boss,
        ),
        encoding="utf-8",
    )

    all_messages = spec.get("messages") or []
    selected = _select_messages(
        all_messages, members_by_id, view=args.view, since=args.since, include_boss=args.include_boss,
    )
    folded, recent = split_messages_for_fold(selected, fold_after=0 if args.view == "delta" else args.fold_after)
    title = _clean_title(spec.get("title"), detect_lang(spec) == "zh").replace('"', "'")
    reused_by_file = {a["file"]: a.get("reused", False) for a in (avatar_report or {}).get("avatars", [])}
    result = {
        "view": args.view,
        "file": html_name,
        "path": str(dest),
        "visual_tag": f'::orca-visual{{file="{html_name}" title="{title}"}}',
        "message_count": len(selected),
        "total_messages": len(all_messages),
        "next_since": len(all_messages),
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
