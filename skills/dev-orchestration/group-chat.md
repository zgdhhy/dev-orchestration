# Project Group Chat UI Guide (Coordinator)

Present multi-agent orchestration to the user as a **Project Group Chat**: the Coordinator acts as **Group Owner (群主)** inviting authorized models into a project group with script-generated short nicknames (`<=3` chars), pinning goals and acceptance criteria, dispatching tasks by direct nickname (no `@` symbol), and surfacing real member outcomes as concise bubbles.

## Ownership, Storage & Honesty Rules

- **Coordinator only**: Only the user-facing coordinator renders group-chat visuals. Advisors, workers, and auditors still report compact structured text back to the coordinator.
- **Ephemeral scratch only**: Save generated HTML visuals strictly in `ORCA_CHAT_SCRATCH_DIR` (check `orca-chat-visuals` before the first visual in an Orca session). Never write temporary visual HTML into the user's project workspace.
- **Zero-duplication prose & truth-only bubbles**: Keep accompanying chat prose to **2–4 lines** (headline status + explicit decision needed) without repeating the group stream. Every member bubble must summarize **real deliverables, verification evidence, or blockers** in 1–2 crisp sentences — never invent filler banter.
- **Trigger & timeline continuity**: Render the group view at key milestones (group creation/dry-run, member deliveries/decisions, audit/delivery closeout); skip on trivial one-line acknowledgments. **Preserve the complete group timeline** in a flat, single-glance stream (**no tabs**; threads exceeding 8 messages fold earlier updates into a native HTML `<details>` toggle while keeping the latest round open). Pair user decisions with interactive question cards (`ask_question`) when available.

## Deterministic Renderer (`scripts/group_chat.py`, Preferred)

Do **not** hand-write 200 lines of HTML/CSS on every update. Pipe a compact JSON payload into `group_chat.py` to render consistent Orca-adaptive HTML (zero `<script>`, zero CSS drift, automatic avatar reuse/generation, official Agent logos, OpenCode light/dark SVG adaptation, and native `<details>` history folding for long threads):

```bash
python3 "$SKILL_DIR/scripts/group_chat.py" \
  --out "$ORCA_CHAT_SCRATCH_DIR" \
  --file "group-milestone.html" <<'JSON'
{
  "group_id": "auth-refactor",
  "title": "项目群 · 鉴权模块改造",
  "status": "live",
  "goal": "完成 OAuth2 回调校验与单测",
  "acceptance": "全量单测通过且独立审计通过",
  "risk": "standard",
  "members": [
    {"id": "owner", "role": "coordinator", "agent": "antigravity", "model": "gemini-4-neon", "effort": "high", "worktree": "main"},
    {"id": "advisor", "role": "advisor", "agent": "codex", "model": "gpt-6.3-astra", "effort": "high", "worktree": "current", "tag": "read-only"},
    {"id": "w1", "role": "worker", "agent": "opencode", "model": "DeepSeek-V4-Pro", "effort": "medium", "worktree": "wt-auth"},
    {"id": "audit", "role": "auditor", "agent": "antigravity", "model": "gemini-helium", "effort": "medium", "worktree": "current", "tag": "independent"}
  ],
  "messages": [
    {"type": "system", "text": "群主 {owner} 拉入 {advisor}（参谋）与 {w1}（执行）加入项目群"},
    {"from": "owner", "text": "请 {w1} 在 `wt-auth` 完成回调验签与边界测试。"},
    {"from": "w1", "text": "已完成验签实现与 12 条单测。", "evidence": "✓ pytest tests/test_oauth.py (12/12)", "meta": "✓ 已交付"}
  ],
  "pending": {"label": "等待拍板", "text": "确认合入 wt-auth 并启动独立审计"}
}
JSON
```

The command prints JSON including `visual_tag` (e.g., `::orca-visual{file="group-milestone.html" title="..."}`) ready to paste on its own line in your reply.

- **Sender header convention (`Icon · Nickname · Model/Effort · Worktree`)**: Omit `name` so `group_chat.py` automatically generates unique, natural `<=3`-char nicknames (persisted inside each member's SVG `<title>` so names stay stable across rounds of the same group). Include `agent`, `model`, `effort` (rendered as one unified pill `model / effort`), and `worktree` (rendered with a branch icon, e.g., `main` / `current` / `wt-auth`), plus optional `tag`. Address collaborators directly by `{member_id}` placeholder or nickname (rendered as clean colored semibold text, **never with `@` symbols** — any accidental leading `@` is stripped automatically).
- **Key flags**: `--style mix|lorelei|nice` (default `mix`), `--bg pastel|white|transparent|#RRGGBB`, `--fold-after N` (default `8`; `0` disables folding), `--markdown` (prints compact group-chat Markdown to stdout instead of HTML).
- **Optional message fields**: `meta` (short status badge like `✓ 已交付` / `⚠ 卡点`), `evidence` (string or list of monospace verification lines), `card` (`{"title": "...", "items": [...]}` for shared contracts or checklists).
- **Role alignment**: Stick strictly to the four roles (`coordinator` / `advisor` / `worker` / `auditor`) — never invent separate backend/frontend avatar pills.

## Fresh Dual-Engine Avatars (`scripts/avatar.py`)

`group_chat.py` automatically invokes `avatar.py --skip-existing --copy-logos` using `gc-<group_id>-<member_id>.svg`:
- **New project group** (new `group_id`): generates brand-new offline SVG avatars by mixing **Lorelei** (CC0 1.0, full expression set) and **React Nice Avatar** (MIT) from `assets/avatar-parts.json.gz` (58 KB) on shared soft pastel backdrops, with zero duplicate hairstyles/hats/backgrounds.
- **Same project group** (subsequent milestones): keeps existing member faces stable; newly added collaborators automatically get fresh avatars that avoid existing backdrop colors.
- Standalone usage if needed:

```bash
python3 "$SKILL_DIR/scripts/avatar.py" --out "$ORCA_CHAT_SCRATCH_DIR" --names owner advisor worker-1 auditor --copy-logos --skip-existing
```

## Silent Markdown Fallback & Plain-Text Escape Hatch

When `ORCA_CHAT_SCRATCH_DIR` is unset (non-visual terminal/client) or the user requests plain/copyable text ("纯文字" / "plain text"), pass `--markdown` to `group_chat.py` (or emit the same concise group-chat Markdown directly: `> 📌 置顶群公告`, italic `*— system event —*`, owner/member bullet bubbles with real evidence). If interactive question cards are unavailable, list concise numbered options with the recommended choice first.
