"""Standalone HTML and Markdown archive exporter for Orca Project Group Chat (ADR-0003)."""
import base64
from datetime import datetime
import html
from pathlib import Path
import re
import sys

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import avatar as avatar_mod  # noqa: E402
import group_stream as gs  # noqa: E402

ROLE_META = {
    "boss": {"zh": "老板", "en": "Boss", "css": "r-boss"},
    "coordinator": {"zh": "主控", "en": "Lead", "css": "r-owner"},
    "advisor": {"zh": "参谋", "en": "Advisor", "css": "r-advisor"},
    "worker": {"zh": "执行", "en": "Worker", "css": "r-worker"},
    "auditor": {"zh": "审计", "en": "Auditor", "css": "r-auditor"},
}
RISK_META = {
    "low": {"zh": "低", "en": "Low", "css": "risk-low"},
    "standard": {"zh": "中", "en": "Standard", "css": "risk-standard"},
    "high": {"zh": "高", "en": "High", "css": "risk-high"},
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
INLINE_CODE_RE = re.compile(r"(`[^`]+`)")

EXPORT_CSS = """\
* { box-sizing: border-box; margin: 0; padding: 0; }
:root {
  --bg: #f0f2f6; --surface: #ffffff; --fg: #181c24; --muted: #647082;
  --border: rgba(15,23,42,0.07); --subtle: rgba(15,23,42,0.045); --accent: #007aff;
  --bubble: #ffffff; --bubble-lead: #e6f0fc; --bubble-boss: #007aff; --boss-fg: #ffffff;
  --mention-bg: rgba(0,122,255,0.11); --mention-fg: #0062cc;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111215; --surface: #1a1b1f; --fg: #f1f3f7; --muted: #939cab;
    --border: rgba(255,255,255,0.09); --subtle: rgba(255,255,255,0.10); --accent: #409cff;
    --bubble: #2c2e35; --bubble-lead: #253447; --bubble-boss: #0a84ff; --boss-fg: #ffffff;
    --mention-bg: rgba(64,156,255,0.18); --mention-fg: #8ec5ff;
  }
}
body {
  background: var(--bg); color: var(--fg);
  font-family: "Inter", "Noto Sans CJK SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 13.5px; line-height: 1.58; padding: 20px 16px 40px;
}
.shell { max-width: 920px; margin: 0 auto; background: var(--surface); border: 1px solid var(--border); border-radius: 14px; overflow: hidden; }
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 18px; border-bottom: 1px solid var(--border); }
.topbar-l { display: flex; align-items: center; gap: 8px; min-width: 0; }
.title { font-size: 15px; font-weight: 650; }
.cnt { font-size: 12px; color: var(--muted); }
.risk-pill { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; }
.risk-low { background: rgba(16,185,129,.14); color: #059669; }
.risk-standard { background: rgba(14,165,233,.14); color: #0284c7; }
.risk-high { background: rgba(239,68,68,.14); color: #dc2626; }
.pinned { border-bottom: 1px solid var(--border); background: var(--subtle); padding: 10px 18px; font-size: 12.5px; color: var(--muted); }
.pinned strong { color: var(--fg); }
.members-bar { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 18px; border-bottom: 1px solid var(--border); background: var(--surface); }
.m-chip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 9px; border-radius: 999px; background: var(--subtle); font-size: 11.5px; }
.m-chip img { width: 18px; height: 18px; border-radius: 50%; }
.m-chip .meta { color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; }
.stream { display: flex; flex-direction: column; gap: 14px; padding: 18px; background: var(--bg); }
.sys { align-self: center; font-size: 11.5px; color: var(--muted); padding: 2px 10px; }
.msg { display: flex; align-items: flex-start; gap: 10px; }
.msg.right { flex-direction: row-reverse; }
.av-wrap { position: relative; width: 38px; height: 38px; flex-shrink: 0; margin-bottom: 5px; }
.av-img { width: 100%; height: 100%; border-radius: 10px; display: block; object-fit: cover; }
.av-pill { position: absolute; bottom: -6px; left: 50%; transform: translateX(-50%); border: 1.5px solid var(--bg); border-radius: 999px; font-size: 9px; font-weight: 700; color: #fff; padding: 2px 5.5px; white-space: nowrap; }
.r-boss { background: #2563eb; } .r-owner { background: #4f46e5; } .r-advisor { background: #7c3aed; } .r-worker { background: #059669; } .r-auditor { background: #0284c7; }
.msg-body { max-width: 78%; display: flex; flex-direction: column; gap: 4px; }
.msg.right .msg-body { align-items: flex-end; }
.sender { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); }
.msg.right .sender { flex-direction: row-reverse; }
.sender-name { font-weight: 650; color: var(--fg); }
.ts { font-size: 10.5px; opacity: 0.72; }
.agent-logo { width: 13px; height: 13px; display: inline-block; vertical-align: middle; }
.bubble { padding: 10px 14px; border-radius: 4px 14px 14px 14px; background: var(--bubble); border: 1px solid var(--border); word-break: break-word; }
.msg.right .bubble { border-radius: 14px 4px 14px 14px; }
.msg.coordinator .bubble { background: var(--bubble-lead); }
.msg.boss .bubble { background: var(--bubble-boss); color: var(--boss-fg); }
.msg.boss .bubble .mention, .msg.boss .bubble code { background: rgba(255,255,255,0.22); color: #ffffff; }
.bubble p { margin: 0 0 6px; } .bubble p:last-child { margin-bottom: 0; }
.bubble .md-h { font-weight: 700; margin: 7px 0 3px; }
.bubble .md-ul { padding-left: 18px; margin: 4px 0; }
.bubble .md-q { border-left: 2.5px solid var(--accent); padding: 3px 9px; margin: 5px 0; color: var(--muted); }
.bubble .md-pre { margin: 6px 0; padding: 8px 10px; border-radius: 8px; background: var(--subtle); overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.bubble .md-pre code { background: none; padding: 0; }
.bubble code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; padding: 1px 5px; border-radius: 4px; background: rgba(127,127,127,.14); }
.mention { display: inline-block; padding: 0 5px; border-radius: 5px; background: var(--mention-bg); color: var(--mention-fg); font-weight: 600; }
.mention.r-owner { background: rgba(79,70,229,0.12); color: #4f46e5; }
.mention.r-advisor { background: rgba(124,58,237,0.12); color: #7c3aed; }
.mention.r-worker { background: rgba(5,150,105,0.12); color: #059669; }
.mention.r-auditor { background: rgba(2,132,199,0.12); color: #0284c7; }
.mention.r-boss { background: rgba(217,119,6,0.12); color: #b45309; }
@media (prefers-color-scheme: dark) {
  .mention.r-owner { background: rgba(129,140,248,0.16); color: #a5b4fc; }
  .mention.r-advisor { background: rgba(167,139,250,0.15); color: #c4b5fd; }
  .mention.r-worker { background: rgba(52,211,153,0.14); color: #34d399; }
  .mention.r-auditor { background: rgba(56,189,248,0.14); color: #7dd3fc; }
  .mention.r-boss { background: rgba(245,158,11,0.15); color: #fbbf24; }
}
.rationale { margin-top: 8px; padding-top: 6px; border-top: 1px dashed var(--border); font-size: 12px; color: var(--muted); }
.rationale summary { cursor: pointer; font-weight: 550; }
.rationale ul, .subcard ul { padding-left: 16px; margin-top: 4px; }
.evidence { margin-top: 7px; padding: 6px 8px; border-radius: 6px; background: var(--subtle); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--muted); }
.subcard { margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: var(--subtle); font-size: 12px; }
.subcard-title { font-weight: 600; margin-bottom: 3px; }
.decision-card { margin-top: 8px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--border); background: var(--subtle); }
.decision-title { font-weight: 650; margin-bottom: 4px; }
.decision-opts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.decision-opt { font-size: 11.5px; padding: 3px 10px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface); color: var(--muted); }
.decision-opt.chosen { border-color: #059669; background: rgba(16,185,129,.14); color: #059669; font-weight: 600; }
.receipts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 3px; }
.receipt { font-size: 10.5px; color: var(--muted); padding: 1px 7px; border-radius: 999px; background: var(--subtle); }
.footer { padding: 10px 18px; border-top: 1px solid var(--border); font-size: 11.5px; color: var(--muted); display: flex; justify-content: space-between; }
"""


def _svg_data_uri(svg_path):
    if not svg_path or not Path(svg_path).is_file():
        return ""
    encoded = base64.b64encode(Path(svg_path).read_bytes()).decode("ascii")
    return f"data:image/svg+xml;base64,{encoded}"


def _inline_agent_logo(agent):
    key = (agent or "").strip().lower()
    if key == "opencode":
        return OPENCODE_INLINE_SVG
    if key in AGENT_LOGO_FILES:
        fname, alt = AGENT_LOGO_FILES[key]
        src = _svg_data_uri(avatar_mod.LOGOS_DIR / fname)
        if src:
            return f'<img class="agent-logo" src="{src}" alt="{alt}">'
    return ""


def _fmt_ts(ts_ms):
    if not ts_ms:
        return ""
    try:
        return datetime.fromtimestamp(int(ts_ms) / 1000.0).strftime("%H:%M:%S")
    except (ValueError, TypeError, OSError):
        return ""


def _clean_title(raw_title, is_zh):
    text = str(raw_title or "").strip()
    for prefix in ("项目群 · ", "项目群·", "Project Group · ", "Project Group·"):
        if text.startswith(prefix):
            text = text[len(prefix) :].strip()
    return text or ("项目群记录" if is_zh else "Project Group Archive")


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


def _inline_rich_html(text, members_by_id):
    """Escape HTML, expand {id}/@{id}, preserve '@' mentions as styled chips (ignoring emails), and format inline Markdown."""
    expanded = gs.expand_member_refs(text, members_by_id)
    name_to_css = {m["name"]: ROLE_META.get(m.get("role"), ROLE_META["worker"])["css"] for m in (members_by_id or {}).values() if m.get("name")}
    names = sorted(name_to_css.keys(), key=len, reverse=True)
    mention_pat = (
        re.compile(
            r"(?<![A-Za-z0-9._%+-])@("
            + "|".join(re.escape(n) + (r"(?![A-Za-z0-9_-])" if n.isascii() else "") for n in names)
            + r")"
        )
        if names
        else None
    )

    def _style_escaped(escaped):
        escaped = re.sub(r"\*\*\*([^*\n]+?)\*\*\*", r"<strong><em>\1</em></strong>", escaped)
        escaped = re.sub(r"\*\*([^*\n]+?)\*\*", r"<strong>\1</strong>", escaped)
        escaped = re.sub(r"~~([^~\n]+?)~~", r"<del>\1</del>", escaped)
        escaped = re.sub(r"(^|[^\w*])\*([^*\n]+?)\*(?=[^\w*]|$)", r"\1<em>\2</em>", escaped)
        return escaped

    def _render_mentions(seg):
        if not mention_pat:
            return _style_escaped(html.escape(seg))
        slots = []
        out, pos = [], 0
        for m in mention_pat.finditer(seg):
            if m.start() > pos:
                out.append(html.escape(seg[pos : m.start()]))
            key = f"\x00M{len(slots)}\x00"
            rcss = name_to_css.get(m.group(1), "")
            cls = f"mention {rcss}".strip()
            slots.append(f'<span class="{cls}">@{html.escape(m.group(1))}</span>')
            out.append(key)
            pos = m.end()
        if pos < len(seg):
            out.append(html.escape(seg[pos:]))
        styled = _style_escaped("".join(out))
        return re.sub(r"\x00M(\d+)\x00", lambda m: slots[int(m.group(1))], styled)

    def _render_plain(seg):
        out, pos = [], 0
        for em in gs.EMAIL_RE.finditer(seg):
            if em.start() > pos:
                out.append(_render_mentions(seg[pos : em.start()]))
            out.append(html.escape(em.group(0)))
            pos = em.end()
        if pos < len(seg):
            out.append(_render_mentions(seg[pos:]))
        return "".join(out)

    parts, last = [], 0
    for m in INLINE_CODE_RE.finditer(expanded):
        if m.start() > last:
            parts.append(_render_plain(expanded[last : m.start()]))
        parts.append(f"<code>{html.escape(m.group(0)[1:-1])}</code>")
        last = m.end()
    if last < len(expanded):
        parts.append(_render_plain(expanded[last:]))
    return "".join(parts)


def format_rich_html(text, members_by_id):
    """Render block + inline Markdown safely with @mention preservation."""
    lines = str(text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    blocks = []
    i = 0
    while i < len(lines):
        trimmed = lines[i].strip()
        if not trimmed:
            i += 1
            continue
        if re.match(r"^```[A-Za-z0-9_.+-]*\s*$", trimmed):
            code_lines = []
            i += 1
            while i < len(lines) and not re.match(r"^```\s*$", lines[i].strip()):
                code_lines.append(lines[i])
                i += 1
            if i < len(lines):
                i += 1
            blocks.append(f'<pre class="md-pre"><code>{html.escape(chr(10).join(code_lines))}</code></pre>')
            continue
        hm = re.match(r"^(#{1,4})\s+(.+?)\s*#*\s*$", trimmed)
        if hm:
            blocks.append(f'<div class="md-h">{_inline_rich_html(hm.group(2), members_by_id)}</div>')
            i += 1
            continue
        if re.match(r"^>\s?", trimmed):
            qs = []
            while i < len(lines) and re.match(r"^>\s?", lines[i].strip()):
                qs.append(re.sub(r"^>\s?", "", lines[i].strip()))
                i += 1
            blocks.append('<blockquote class="md-q">' + "<br>".join(_inline_rich_html(q, members_by_id) for q in qs) + "</blockquote>")
            continue
        if re.match(r"^[-*+]\s+", trimmed):
            items = []
            while i < len(lines) and re.match(r"^[-*+]\s+", lines[i].strip()):
                item_txt = re.sub(r"^[-*+]\s+", "", lines[i].strip())
                items.append(f"<li>{_inline_rich_html(item_txt, members_by_id)}</li>")
                i += 1
            blocks.append(f'<ul class="md-ul">{"".join(items)}</ul>')
            continue
        if re.match(r"^\d+\.\s+", trimmed):
            items = []
            while i < len(lines) and re.match(r"^\d+\.\s+", lines[i].strip()):
                item_txt = re.sub(r"^\d+\.\s+", "", lines[i].strip())
                items.append(f"<li>{_inline_rich_html(item_txt, members_by_id)}</li>")
                i += 1
            blocks.append(f'<ol class="md-ul">{"".join(items)}</ol>')
            continue
        ps = []
        while i < len(lines) and lines[i].strip() and not re.match(r"^(?:```|#{1,4}\s|>\s?|[-*+]\s|\d+\.\s)", lines[i].strip()):
            ps.append(lines[i])
            i += 1
        if not ps:
            ps.append(lines[i])
            i += 1
        blocks.append("<p>" + "<br>".join(_inline_rich_html(p, members_by_id) for p in ps) + "</p>")
    if len(blocks) == 1 and blocks[0].startswith("<p>") and blocks[0].endswith("</p>"):
        return blocks[0][3:-4]
    return "".join(blocks)


def render_standalone_html(state, *, group_dir=None):
    """Render a self-contained single-file HTML archive (with inlined SVG avatars and logos)."""
    lang = state.get("lang") or "zh"
    is_zh = lang == "zh"
    title = _clean_title(state.get("title"), is_zh)
    risk_info = RISK_META[gs.normalize_risk(state.get("risk"))]
    members = state.get("members") or []
    members_by_id = {m["id"]: m for m in members}
    decisions_by_id = {d["decision_id"]: d for d in (state.get("decisions") or [])}
    receipts_by_msg = state.get("receipts") or {}

    avatars_dir = Path(group_dir) / "avatars" if group_dir else None
    avatar_uris = {
        m["id"]: (_svg_data_uri(avatars_dir / m["avatar"]) if (avatars_dir and m.get("avatar")) else "")
        for m in members
    }

    member_chips = []
    for m in members:
        if m["role"] == "boss":
            continue
        rm = ROLE_META[m["role"]]
        av_html = f'<img src="{avatar_uris[m["id"]]}" alt="">' if avatar_uris.get(m["id"]) else ""
        spec = " / ".join(x for x in (m.get("model"), m.get("effort"), m.get("worktree")) if x)
        meta_html = f'<span class="meta">{html.escape(spec)}</span>' if spec else ""
        member_chips.append(
            f'<span class="m-chip">{av_html}<strong>{html.escape(m["name"])}</strong>'
            f'<span>{html.escape(rm[lang])}</span>{meta_html}</span>'
        )

    stream_items = []
    for msg in state.get("messages") or []:
        mtype = msg.get("type")
        if mtype == "system":
            stream_items.append(f'<div class="sys">— {format_rich_html(msg.get("text") or "", members_by_id)} —</div>')
            continue

        sender = members_by_id.get(msg.get("from")) or {
            "id": msg.get("from") or "unknown",
            "role": "worker",
            "name": msg.get("from") or "?",
            "agent": "",
        }
        role = sender["role"]
        rm = ROLE_META[role]
        msg_cls = f"msg {role} right" if role in ("boss", "coordinator") else "msg"
        av_uri = avatar_uris.get(sender["id"], "")
        av_img = f'<img class="av-img" src="{av_uri}" alt="{html.escape(rm[lang])}">' if av_uri else ""
        logo_html = "" if role == "boss" else _inline_agent_logo(sender.get("agent"))
        ts_str = _fmt_ts(msg.get("ts"))

        extras = []
        if mtype == "decision":
            dec = decisions_by_id.get(msg.get("decision_id"), {})
            chosen = dec.get("choice")
            opts_html = "".join(
                f'<span class="decision-opt{" chosen" if o == chosen else ""}">'
                f'{"✓ " if o == chosen else ""}{html.escape(o)}</span>'
                for o in (dec.get("options") or msg.get("options") or [])
            )
            status_note = ""
            if dec.get("status") == "resolved":
                status_note = (
                    f'<div style="margin-top:6px;font-size:11.5px;color:#059669">'
                    f'{"已拍板" if is_zh else "Resolved"}: {html.escape(chosen or "")}'
                    f'{(" · " + html.escape(dec["note"])) if dec.get("note") else ""}</div>'
                )
            extras.append(
                f'<div class="decision-card">'
                f'<div class="decision-title">{html.escape(msg.get("title") or ("待拍板" if is_zh else "Decision"))}</div>'
                f'<div>{format_rich_html(msg.get("text") or "", members_by_id)}</div>'
                f'<div class="decision-opts">{opts_html}</div>{status_note}</div>'
            )
            body_text = ""
        else:
            body_text = format_rich_html(msg.get("text") or "", members_by_id)
            rat_sum, rat_items = _normalize_rationale(msg.get("rationale"), lang)
            if rat_items:
                lis = "".join(f"<li>{format_rich_html(it, members_by_id)}</li>" for it in rat_items)
                extras.append(f'<details class="rationale"><summary>{html.escape(rat_sum)}</summary><ul>{lis}</ul></details>')
            ev = msg.get("evidence")
            if ev:
                lines = ev if isinstance(ev, list) else [ev]
                ev_html = "".join(f"<div>{html.escape(str(x))}</div>" for x in lines if str(x).strip())
                if ev_html:
                    extras.append(f'<div class="evidence">{ev_html}</div>')
            card = msg.get("card")
            if isinstance(card, dict) and (card.get("title") or card.get("items")):
                ct = f'<div class="subcard-title">{html.escape(str(card.get("title") or ""))}</div>' if card.get("title") else ""
                lis = "".join(f"<li>{format_rich_html(str(x), members_by_id)}</li>" for x in (card.get("items") or []))
                extras.append(f'<div class="subcard">{ct}{f"<ul>{lis}</ul>" if lis else ""}</div>')

        receipt_list = receipts_by_msg.get(msg.get("id") or "") or []
        receipts_html = ""
        if receipt_list:
            chips = "".join(
                f'<span class="receipt">{html.escape(r.get("detail") or (str(r.get("status") or "") + " · " + str(r.get("target_name") or "")))}</span>'
                for r in receipt_list
            )
            receipts_html = f'<div class="receipts">{chips}</div>'

        stream_items.append(
            f'<div class="{msg_cls}">'
            f'<div class="av-wrap">{av_img}<span class="av-pill {rm["css"]}">{html.escape(rm[lang])}</span></div>'
            f'<div class="msg-body">'
            f'<div class="sender">{logo_html}<span class="sender-name">{html.escape(sender["name"])}</span>'
            f'{f"<span class=ts>{html.escape(ts_str)}</span>" if ts_str else ""}</div>'
            f'<div class="bubble">{body_text}{"".join(extras)}</div>{receipts_html}'
            f'</div></div>'
        )

    pinned_rows = []
    if state.get("phase"):
        pinned_rows.append(f'<div><strong>{"当前阶段：" if is_zh else "Phase: "}</strong>{html.escape(state["phase"])}</div>')
    if state.get("background"):
        pinned_rows.append(f'<div><strong>{"背景：" if is_zh else "Background: "}</strong>{html.escape(state["background"])}</div>')
    if state.get("goal"):
        pinned_rows.append(f'<div><strong>{"目标：" if is_zh else "Goal: "}</strong>{html.escape(state["goal"])}</div>')
    if state.get("scope"):
        pinned_rows.append(f'<div><strong>{"范围：" if is_zh else "Scope: "}</strong>{html.escape(state["scope"])}</div>')
    if state.get("acceptance"):
        pinned_rows.append(f'<div><strong>{"验收：" if is_zh else "Acceptance: "}</strong>{html.escape(state["acceptance"])}</div>')
    if state.get("summary"):
        pinned_rows.append(f'<div><strong>{"最新进展：" if is_zh else "Progress: "}</strong>{html.escape(state["summary"])}</div>')
    pinned_html = f'<div class="pinned">{"".join(pinned_rows)}</div>' if pinned_rows else ""

    risk_lbl = f"风险 · {risk_info['zh']}" if is_zh else f"Risk · {risk_info['en']}"
    footer_l = f'Group ID: {state.get("group_id") or "-"}'
    footer_r = f'{"归档消息数" if is_zh else "Messages"}: {len(state.get("messages") or [])}'

    return (
        f'<!DOCTYPE html>\n<html lang="{"zh-CN" if is_zh else "en"}">\n<head>\n'
        f'<meta charset="UTF-8">\n<meta name="viewport" content="width=device-width, initial-scale=1.0">\n'
        f'<title>{html.escape(title)}</title>\n<style>\n{EXPORT_CSS}</style>\n</head>\n<body>\n'
        f'<div class="shell">\n'
        f'  <div class="topbar"><div class="topbar-l"><span class="title">{html.escape(title)}</span>'
        f'<span class="cnt">({len(members)})</span></div>'
        f'<span class="risk-pill {risk_info["css"]}">{html.escape(risk_lbl)}</span></div>\n'
        f'  {pinned_html}\n'
        f'  {f"<div class=members-bar>{chr(10).join(member_chips)}</div>" if member_chips else ""}\n'
        f'  <div class="stream">\n    {chr(10).join(stream_items)}\n  </div>\n'
        f'  <div class="footer"><span>{html.escape(footer_l)}</span><span>{html.escape(footer_r)}</span></div>\n'
        f'</div>\n</body>\n</html>\n'
    )


def render_markdown(state):
    """Render compact Markdown archive / plain-text fallback preserving '@' mentions."""
    lang = state.get("lang") or "zh"
    is_zh = lang == "zh"
    colon = "：" if is_zh else ": "
    title = _clean_title(state.get("title"), is_zh)
    risk_info = RISK_META[gs.normalize_risk(state.get("risk"))]
    members = state.get("members") or []
    members_by_id = {m["id"]: m for m in members}
    decisions_by_id = {d["decision_id"]: d for d in (state.get("decisions") or [])}
    receipts_by_msg = state.get("receipts") or {}

    lines = [
        f"> **📌 {'群公告' if is_zh else 'Pinned'} · {title}**（{'风险' if is_zh else 'Risk'}{colon}{risk_info[lang]}）"
        if is_zh
        else f"> **📌 Pinned · {title}** (Risk: {risk_info['en']})"
    ]
    bits = []
    if state.get("phase"):
        bits.append(f"**{'阶段' if is_zh else 'Phase'}**{colon}{state['phase']}")
    if state.get("background"):
        bits.append(f"**{'背景' if is_zh else 'Background'}**{colon}{state['background']}")
    if state.get("goal"):
        bits.append(f"**{'目标' if is_zh else 'Goal'}**{colon}{state['goal']}")
    if state.get("scope"):
        bits.append(f"**{'范围' if is_zh else 'Scope'}**{colon}{state['scope']}")
    if state.get("acceptance"):
        bits.append(f"**{'验收' if is_zh else 'Acceptance'}**{colon}{state['acceptance']}")
    if state.get("summary"):
        bits.append(f"**{'进展' if is_zh else 'Summary'}**{colon}{state['summary']}")
    if bits:
        lines.append("> " + (" ｜ " if is_zh else " | ").join(bits))
    lines.append("")

    for msg in state.get("messages") or []:
        mtype = msg.get("type")
        if mtype == "system":
            lines.append(f"*— {gs.expand_member_refs(msg.get('text') or '', members_by_id)} —*")
            continue
        sender = members_by_id.get(msg.get("from")) or {"id": msg.get("from"), "role": "worker", "name": msg.get("from") or "?"}
        role_lbl = ROLE_META[sender["role"]][lang]
        if sender["role"] == "boss":
            head = role_lbl if sender["name"] == role_lbl else f"{role_lbl} · {sender['name']}"
            spec_bits = [str(msg.get("meta") or "").strip()]
        else:
            model_spec = "/".join(x for x in (sender.get("model"), sender.get("effort")) if x)
            spec_bits = [sender.get("agent"), model_spec, sender.get("worktree"), sender.get("tag"), str(msg.get("meta") or "").strip()]
            head = f"{role_lbl} · {sender['name']}" if sender["role"] == "coordinator" else f"`[{role_lbl}]` {sender['name']}"
        spec_bits = [b for b in spec_bits if b]
        spec_str = (f"（{' · '.join(spec_bits)}）" if is_zh else f" ({' · '.join(spec_bits)})") if spec_bits else ""

        if mtype == "decision":
            dec = decisions_by_id.get(msg.get("decision_id"), {})
            dtitle = msg.get("title") or ("待拍板" if is_zh else "Decision")
            dtext = gs.expand_member_refs(msg.get("text") or "", members_by_id)
            lines.append(f"- **{head}**{spec_str}{colon}**[{dtitle}]** {dtext}")
            for idx, opt in enumerate(dec.get("options") or msg.get("options") or [], 1):
                mark = " ✓" if opt == dec.get("choice") else ""
                lines.append(f"  {idx}. {opt}{mark}")
            if dec.get("status") == "resolved":
                lines.append(f"  - **{'已拍板' if is_zh else 'Resolved'}**: {dec.get('choice')}{(' · ' + dec['note']) if dec.get('note') else ''}")
            continue

        text = gs.expand_member_refs(msg.get("text") or "", members_by_id).strip()
        lines.append(f"- **{head}**{spec_str}{colon}{text}")
        rat_sum, rat_items = _normalize_rationale(msg.get("rationale"), lang)
        if rat_items:
            lines.append(f"  - **{rat_sum}**: " + "; ".join(gs.expand_member_refs(it, members_by_id) for it in rat_items))
        ev = msg.get("evidence")
        if ev:
            for item in (ev if isinstance(ev, list) else [ev]):
                if str(item).strip():
                    lines.append(f"  - `{item}`")
        card = msg.get("card")
        if isinstance(card, dict) and card.get("items"):
            citems = [gs.expand_member_refs(str(x), members_by_id) for x in card["items"]]
            if card.get("title"):
                lines.append(f"  - **{card['title']}**: " + "; ".join(citems))
            else:
                lines.extend(f"  - {x}" for x in citems)
        for r in receipts_by_msg.get(msg.get("id") or "") or []:
            lines.append(f"  - _{r.get('detail') or r.get('status')}_")

    statuses = [f"{m['name']}({m['status']})" for m in members if m["role"] != "boss" and m.get("status")]
    if statuses:
        lines.extend(["", f"> **{'状态' if is_zh else 'Status'}**{colon}{' · '.join(statuses)}"])
    return "\n".join(lines).rstrip() + "\n"
