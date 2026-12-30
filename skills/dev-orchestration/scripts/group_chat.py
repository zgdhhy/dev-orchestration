"""Project Group Chat atomic event-stream CLI and standalone HTML/Markdown archive exporter (ADR-0003)."""
import argparse
import base64
from datetime import datetime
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
STATUS_STYLE = {
    **dict.fromkeys(("working", "running", "active", "auditing", "工作中", "执行中", "思考中", "审计中"), "st-live"),
    **dict.fromkeys(("done", "passed", "delivered", "已交付", "已完成", "通过"), "st-done"),
    **dict.fromkeys(("blocked", "waiting", "rework", "warn", "failed", "卡点", "返修中", "打回", "阻断", "待确认"), "st-warn"),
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
  --bg: #f8f9fb; --surface: #ffffff; --fg: #18181b; --muted: #71717a;
  --border: #e4e4e7; --subtle: #f4f4f5; --accent: #2563eb;
  --bubble: #ffffff; --bubble-lead: #eff6ff; --bubble-boss: #fffbeb;
  --mention-bg: rgba(37,99,235,0.10); --mention-fg: #1d4ed8;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111215; --surface: #18191d; --fg: #f4f4f5; --muted: #9ca3af;
    --border: #2a2c34; --subtle: #202229; --accent: #60a5fa;
    --bubble: #23252d; --bubble-lead: #1d283a; --bubble-boss: #342615;
    --mention-bg: rgba(96,165,250,0.16); --mention-fg: #93c5fd;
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
.msg.boss { flex-direction: row-reverse; }
.av-wrap { position: relative; width: 38px; height: 38px; flex-shrink: 0; margin-bottom: 5px; }
.av-img { width: 100%; height: 100%; border-radius: 10px; display: block; object-fit: cover; }
.av-pill { position: absolute; bottom: -6px; left: 50%; transform: translateX(-50%); border: 1.5px solid var(--bg); border-radius: 999px; font-size: 9px; font-weight: 700; color: #fff; padding: 2px 5.5px; white-space: nowrap; }
.r-boss { background: #d97706; } .r-owner { background: #2563eb; } .r-advisor { background: #7c3aed; } .r-worker { background: #059669; } .r-auditor { background: #0284c7; }
.msg-body { max-width: 78%; display: flex; flex-direction: column; gap: 4px; }
.msg.boss .msg-body { align-items: flex-end; }
.sender { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); }
.msg.boss .sender { flex-direction: row-reverse; }
.sender-name { font-weight: 650; color: var(--fg); }
.ts { font-size: 10.5px; opacity: 0.72; }
.agent-logo { width: 13px; height: 13px; display: inline-block; vertical-align: middle; }
.bubble { padding: 10px 14px; border-radius: 4px 14px 14px 14px; background: var(--bubble); border: 1px solid var(--border); word-break: break-word; }
.msg.coordinator .bubble { background: var(--bubble-lead); }
.msg.boss .bubble { border-radius: 14px 4px 14px 14px; background: var(--bubble-boss); }
.bubble code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; padding: 1px 5px; border-radius: 4px; background: rgba(127,127,127,.14); }
.mention { display: inline-block; padding: 0 5px; border-radius: 4px; background: var(--mention-bg); color: var(--mention-fg); font-weight: 600; }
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


def format_rich_html(text, members_by_id):
    """Escape HTML, expand {id}/@{id}, preserve '@' mentions as styled chips, and format `code`."""
    expanded = gs.expand_member_refs(text, members_by_id)
    names = sorted({m["name"] for m in (members_by_id or {}).values() if m.get("name")}, key=len, reverse=True)
    mention_pat = (
        re.compile(r"(?<![A-Za-z0-9._%+-])@(" + "|".join(re.escape(n) for n in names) + r")")
        if names
        else None
    )

    def _render_plain(seg):
        if not mention_pat:
            return html.escape(seg)
        out, pos = [], 0
        for m in mention_pat.finditer(seg):
            if m.start() > pos:
                out.append(html.escape(seg[pos : m.start()]))
            out.append(f'<span class="mention">@{html.escape(m.group(1))}</span>')
            pos = m.end()
        if pos < len(seg):
            out.append(html.escape(seg[pos:]))
        return "".join(out)

    parts, last = [], 0
    for m in INLINE_CODE_RE.finditer(expanded):
        if m.start() > last:
            parts.append(_render_plain(expanded[last : m.start()]))
        parts.append(f"<code>{html.escape(m.group(0)[1:-1])}</code>")
        last = m.end()
    if last < len(expanded):
        parts.append(_render_plain(expanded[last:]))
    return "".join(parts).replace("\n", "<br>")


def render_standalone_html(state, *, group_dir=None):
    """Render a self-contained single-file HTML archive (with inlined SVG avatars and logos)."""
    lang = state.get("lang") or "zh"
    is_zh = lang == "zh"
    title = _clean_title(state.get("title"), is_zh)
    risk = gs.normalize_risk(state.get("risk"))
    risk_info = RISK_META[risk]
    members = state.get("members") or []
    members_by_id = {m["id"]: m for m in members}
    decisions_by_id = {d["decision_id"]: d for d in (state.get("decisions") or [])}
    receipts_by_msg = state.get("receipts") or {}

    avatars_dir = Path(group_dir) / "avatars" if group_dir else None
    avatar_uris = {}
    for m in members:
        uri = _svg_data_uri(avatars_dir / m["avatar"]) if (avatars_dir and m.get("avatar")) else ""
        avatar_uris[m["id"]] = uri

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
        msg_cls = f"msg {role}" if role in ("boss", "coordinator") else "msg"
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

    goal = state.get("goal") or ""
    acceptance = state.get("acceptance") or ""
    pinned_rows = []
    if goal:
        pinned_rows.append(f'<div><strong>{"目标：" if is_zh else "Goal: "}</strong>{html.escape(goal)}</div>')
    if acceptance:
        pinned_rows.append(f'<div><strong>{"验收：" if is_zh else "Acceptance: "}</strong>{html.escape(acceptance)}</div>')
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
    if state.get("goal"):
        bits.append(f"**{'目标' if is_zh else 'Goal'}**{colon}{state['goal']}")
    if state.get("acceptance"):
        bits.append(f"**{'验收' if is_zh else 'Acceptance'}**{colon}{state['acceptance']}")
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


def _cmd_init(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    current = gs.load_state(group_dir)
    if current["active"] and not current["disbanded"] and not args.force:
        print(
            json.dumps(
                {
                    "ok": False,
                    "error": "unclosed_group",
                    "message": "An active un-disbanded project group exists. Export/disband it first or pass --force.",
                    "group_id": current["group_id"],
                    "title": current["title"],
                    "group_dir": str(group_dir),
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 2

    spec = {}
    if args.spec:
        spec = json.loads(sys.stdin.read() if args.spec == "-" else Path(args.spec).read_text(encoding="utf-8"))

    title = args.title or spec.get("title") or "项目群"
    goal = args.goal if args.goal is not None else spec.get("goal", "")
    acceptance = args.acceptance if args.acceptance is not None else spec.get("acceptance", "")
    risk = gs.normalize_risk(args.risk or spec.get("risk") or "standard")
    lang = gs.detect_lang(args.lang or spec.get("lang"), title, goal, acceptance)
    group_id = gs.derive_group_slug(args.group_id or spec.get("group_id"), title=title, goal=goal)
    workspace_root = str(gs.canonical_workspace_root(args.cwd))

    # Fresh task group clears any previous disbanded events.jsonl while starting cleanly.
    events_path = group_dir / gs.EVENTS_FILENAME
    if events_path.is_file():
        events_path.unlink()

    init_evt = gs.append_event(
        group_dir,
        "group.init",
        {
            "group_id": group_id,
            "title": title,
            "announcement_title": args.announcement_title or spec.get("announcement_title") or "",
            "goal": goal,
            "acceptance": acceptance,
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
            "agent": raw.get("agent") or "",
            "model": raw.get("model") or "",
            "effort": raw.get("effort") or "",
            "worktree": raw.get("worktree") or "",
            "dispatch_id": raw.get("dispatch_id") or "",
            "session_id": raw.get("session_id") or "",
            "terminal_id": raw.get("terminal_id") or "",
            "status": raw.get("status") or "",
            "tag": raw.get("tag") or "",
            "avatar": av_file,
        }
        gs.append_event(group_dir, "member.upsert", m_data)
        registered.append(m_data)

    pointer_path = None
    if args.write_pointer:
        pointer_path = str(gs.write_workspace_pointer(workspace_root, group_dir, group_id, title))

    print(
        json.dumps(
            {
                "ok": True,
                "group_id": group_id,
                "group_dir": str(group_dir),
                "events_file": str(group_dir / gs.EVENTS_FILENAME),
                "pointer_file": pointer_path,
                "seq": init_evt["seq"],
                "members": registered,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


def _cmd_member(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if not state["group_id"]:
        raise ValueError(f"No initialized group found at {group_dir}. Run 'group_chat.py init' first.")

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
    for field in ("agent", "model", "effort", "worktree", "dispatch_id", "session_id", "terminal_id", "status", "tag"):
        val = getattr(args, field)
        if val is not None:
            payload[field] = val
    evt = gs.append_event(group_dir, "member.upsert", payload)
    if args.announce:
        role_lbl = ROLE_META[role][state["lang"]]
        txt = f"{name}（{role_lbl}）加入项目群" if state["lang"] == "zh" else f"{name} ({role_lbl}) joined the group"
        gs.append_event(group_dir, "system.notice", {"text": txt})
    print(json.dumps({"ok": True, "seq": evt["seq"], "member": payload}, ensure_ascii=False, indent=2))
    return 0


def _cmd_say(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if not state["group_id"]:
        raise ValueError(f"No initialized group found at {group_dir}. Run 'group_chat.py init' first.")
    members_by_id = {m["id"]: m for m in state["members"]}

    if args.system:
        text = gs.expand_member_refs(args.text, members_by_id)
        evt = gs.append_event(group_dir, "system.notice", {"text": text})
        print(json.dumps({"ok": True, "event": evt}, ensure_ascii=False, indent=2))
        return 0

    sender_id = args.sender or os.environ.get("DEV_ORCHESTRATION_GROUP_MEMBER") or os.environ.get("ORCA_GROUP_MEMBER")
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
    print(json.dumps({"ok": True, "event": evt}, ensure_ascii=False, indent=2))
    return 0


def _cmd_decision(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if not state["group_id"]:
        raise ValueError(f"No initialized group found at {group_dir}.")
    members_by_id = {m["id"]: m for m in state["members"]}
    did = args.decision_id or f"dec_{secrets.token_hex(4)}"
    data = {
        "decision_id": did,
        "from": args.sender or os.environ.get("DEV_ORCHESTRATION_GROUP_MEMBER") or os.environ.get("ORCA_GROUP_MEMBER") or "owner",
        "title": args.title,
        "text": gs.expand_member_refs(args.text, members_by_id),
        "options": args.option,
    }
    if args.gate_id:
        data["gate_id"] = args.gate_id
    evt = gs.append_event(group_dir, "decision.open", data)
    print(json.dumps({"ok": True, "decision_id": did, "event": evt}, ensure_ascii=False, indent=2))
    return 0


def _cmd_resolve(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    dec = next((d for d in state["decisions"] if d["decision_id"] == args.decision_id), None)
    if not dec:
        raise ValueError(f"Unknown decision_id '{args.decision_id}'.")
    if dec["status"] == "resolved":
        print(
            json.dumps(
                {"ok": True, "idempotent": True, "decision": dec},
                ensure_ascii=False,
                indent=2,
            )
        )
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
    print(json.dumps({"ok": True, "idempotent": False, "event": evt}, ensure_ascii=False, indent=2))
    return 0


def _cmd_status(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if args.member and args.status is not None:
        if not any(m["id"] == args.member for m in state["members"]):
            raise ValueError(f"Unknown member id '{args.member}'.")
        evt = gs.append_event(group_dir, "member.upsert", {"id": args.member, "status": args.status})
        print(json.dumps({"ok": True, "seq": evt["seq"], "member": args.member, "status": args.status}, ensure_ascii=False, indent=2))
        return 0
    summary = {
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
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


def _cmd_stats(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)

    by_type = {"message": 0, "system": 0, "decision": 0}
    for msg in state["messages"]:
        mtype = msg.get("type")
        if mtype in by_type:
            by_type[mtype] += 1

    members_by_id = {m["id"]: m for m in state["members"]}
    by_role = {role: 0 for role in ("boss", "coordinator", "advisor", "worker", "auditor", "unknown")}
    for msg in state["messages"]:
        if msg.get("type") not in ("message", "decision"):
            continue
        sender = members_by_id.get(msg.get("from"))
        by_role[sender["role"] if sender else "unknown"] += 1

    mention_counts = {}
    for msg in state["messages"]:
        for mid in (msg.get("mentions") or []):
            mention_counts[mid] = mention_counts.get(mid, 0) + 1
    top_mentions = []
    for mid, count in mention_counts.items():
        member = members_by_id.get(mid)
        name = (member.get("name") if member else "") or mid
        top_mentions.append({"id": mid, "name": name, "count": count})
    top_mentions.sort(key=lambda item: (-item["count"], item["id"]))
    top_mentions = top_mentions[: max(0, args.top)]

    decisions = state["decisions"]
    summary = {
        "group_dir": str(group_dir),
        "group_id": state["group_id"],
        "title": state["title"],
        "active": state["active"],
        "disbanded": state["disbanded"],
        "last_seq": state["last_seq"],
        "messages": {"total": len(state["messages"]), "by_type": by_type},
        "by_role": by_role,
        "top_mentions": top_mentions,
        "decisions": {
            "total": len(decisions),
            "open": sum(1 for d in decisions if d["status"] == "open"),
            "resolved": sum(1 for d in decisions if d["status"] == "resolved"),
        },
        "dispatches": state["dispatches"],
        "worktrees": state["worktrees"],
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


def _cmd_show(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    if args.since is not None:
        events = gs.read_events(group_dir, since=args.since)
        print(json.dumps({"group_dir": str(group_dir), "events": events}, ensure_ascii=False, indent=2))
        return 0
    state = gs.load_state(group_dir)
    print(json.dumps(state, ensure_ascii=False, indent=2))
    return 0


def _cmd_export(args):
    group_dir = gs.resolve_group_dir(explicit_dir=args.dir, cwd=args.cwd)
    state = gs.load_state(group_dir)
    if not state["group_id"]:
        raise ValueError(f"No group state found at {group_dir}.")
    if args.format == "markdown":
        content = render_markdown(state)
    else:
        content = render_standalone_html(state, group_dir=group_dir)
    if args.out and args.out != "-":
        out_path = Path(args.out).expanduser().resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(content, encoding="utf-8")
        print(json.dumps({"ok": True, "format": args.format, "path": str(out_path), "bytes": len(content.encode("utf-8"))}, ensure_ascii=False, indent=2))
    else:
        sys.stdout.write(content)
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
    sessions_preview_cmd = (
        f"python3 -B {sessions_script} scan --dispatches {' '.join(dispatches)}"
        if dispatches
        else None
    )
    sessions_clean_cmd = (
        f"python3 -B {sessions_script} clean --dispatches {' '.join(dispatches)} --execute"
        if dispatches
        else None
    )
    worktree_cmds = [f"orca worktree rm {wt}" for wt in worktrees]

    print(
        json.dumps(
            {
                "ok": True,
                "group_id": state["group_id"],
                "disbanded": True,
                "cleared": cleared,
                "pointer_removed": pointer_removed,
                "cleanup_targets": {
                    "dispatches": dispatches,
                    "worktrees": worktrees,
                    "sessions_preview_cmd": sessions_preview_cmd,
                    "sessions_clean_cmd": sessions_clean_cmd,
                    "worktree_rm_cmds": worktree_cmds,
                },
            },
            ensure_ascii=False,
            indent=2,
        )
    )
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
    p_init.add_argument("--goal", default=None)
    p_init.add_argument("--acceptance", default=None)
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
