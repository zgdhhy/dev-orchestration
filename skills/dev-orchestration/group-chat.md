# Project Group Chat UI Guide (Coordinator)

Present orchestration **process and outcomes** directly inside Orca's **main conversation** as an **incremental Project Group Chat** (zero split panes, zero `<script>`): post one opening frame, lightweight continuation frames (`--view delta`) at key milestones, and one complete archive card (`--view full`) at closeout or when the user asks to view the full thread. Architecture rationale: [ADR-0002](../../docs/adr/0002-main-chat-incremental-group-stream.md).

## Ownership, Storage & Honesty Rules

- **Coordinator only**: Only the user-facing coordinator renders group-chat visuals; advisors, workers, and auditors report compact structured text back to the coordinator.
- **Ephemeral scratch only**: Save generated HTML and avatars strictly in `ORCA_CHAT_SCRATCH_DIR`; never write temporary visual files into the user's project workspace (export only if explicitly asked). Use a **fresh HTML filename** per visual (`group_chat.py` auto-generates one when `--file` is omitted) while reusing the same `group_id` avatars so member faces and nicknames stay stable across all turns.
- **Process transparency without noise**: Surface **orchestration trace** at key milestones (3–5 turns for a typical task: kickoff & model rationale → milestone summary/blockers → independent audit → closeout) — including collapsible `rationale` `<details>` and a bottom lightweight member `status` strip — rather than streaming raw worker tool logs. Keep accompanying chat prose to **1–2 lines** without duplicating card contents.
- **Role alignment & mid-flight intervention**:
  - **Boss (`boss` / `老板`)**: During incremental turns (`--view delta`), the user types directly in Orca's native main chat, so `delta` cards omit repeating the boss's message and show the coordinator/collaborators responding immediately. Record key boss approvals and mid-flight directives in the accumulated state JSON so the closeout `--view full` archive renders them **right-aligned** with the curated fixed boss avatar (`avatar.render_boss_avatar`) and deep-amber `老板` pill.
  - **Coordinator (`主控`) and collaborators (`参谋` / `执行` / `审计`) align LEFT** (the Coordinator uses the blue `主控` pill). Never invent separate backend/frontend avatar pills.
  - **Mid-flight intervention**: For scoped adjustments or added constraints while workers run, inject directly into the running worker via Orca `send` and emit a concise `delta` response card. For model swaps, major pivots, or destructive changes, confirm via `ask_question` first.

## Incremental Stream (`--view delta`) & Full Archive (`--view full`) Workflow

Do **not** hand-write HTML/CSS. Maintain one accumulated state JSON (`$ORCA_CHAT_SCRATCH_DIR/gc-<group_id>-state.json`) and invoke `group_chat.py` at each milestone:

1. **Floor 1 — Opening frame (`--view full`)**:
   ```bash
   python3 "$SKILL_DIR/scripts/group_chat.py" --view full --input "$ORCA_CHAT_SCRATCH_DIR/gc-state.json" --out "$ORCA_CHAT_SCRATCH_DIR"
   ```
   Renders the clean IM top bar (`title (N)`), collapsible `群公告`, kickoff/selection rationale bubbles, and bottom member status strip. Record the returned `next_since` and paste `visual_tag` (`::orca-visual{...}`) on its own line.
2. **Floor 2+ — Continuation frames (`--view delta --since N`)**:
   Append new events (including key `boss` interventions so they stay in the archive) and update member `status` in `gc-state.json`, then run:
   ```bash
   python3 "$SKILL_DIR/scripts/group_chat.py" --view delta --since <next_since> --input "$ORCA_CHAT_SCRATCH_DIR/gc-state.json" --out "$ORCA_CHAT_SCRATCH_DIR"
   ```
   Omits the repeated top bar, pinned announcement, and boss echo — rendering only this milestone's 1–3 new bubbles + bottom member status strip (plus pending bar if needed).
3. **Closeout or "看全貌" — Full archive card (`--view full`)**:
   Run `--view full` (without `--since`) on the same `gc-state.json` to emit one complete archive card with early messages auto-folded (`--fold-after 8`) and all key right-aligned `老板` decisions preserved.
4. **Disband / Closeout cleanup (`解散群聊`)**:
   - **Never delete** historical scratch HTML or avatar SVGs referenced by earlier inline cards in the chat (doing so would break chat history).
   - Confirm with the user before cleaning linked temporary child worktrees (`orca worktree rm`) or historical worker sessions (`sessions.py clean --execute`).

### Compact Input JSON Example

```json
{
  "group_id": "auth-refactor",
  "title": "鉴权模块改造",
  "announcement_title": "OAuth2 回调验签与旧参数兼容",
  "goal": "完成 OAuth2 回调校验与单测",
  "acceptance": "全量单测通过且独立审计通过",
  "risk": "standard",
  "members": [
    {"id": "boss", "role": "boss"},
    {"id": "owner", "role": "coordinator", "agent": "antigravity", "model": "gemini-4-neon", "effort": "high", "worktree": "main", "status": "协调中"},
    {"id": "w1", "role": "worker", "agent": "opencode", "model": "DeepSeek-V4-Pro", "effort": "medium", "worktree": "wt-auth", "status": "工作中"}
  ],
  "messages": [
    {"type": "system", "text": "主控 {owner} 拉入 {w1}（执行）加入项目群"},
    {
      "from": "owner",
      "text": "请 {w1} 在 `wt-auth` 完成回调验签与边界测试。",
      "rationale": {"summary": "选模依据", "items": ["难度 medium：选用 DeepSeek-V4-Pro 兼顾推理质量与充裕额度"]}
    },
    {"from": "boss", "text": "同意，记得兼容旧版回调字段。"},
    {"from": "w1", "text": "已完成验签实现与 12 条单测。", "evidence": "✓ pytest tests/test_oauth.py (12/12)", "meta": "✓ 已交付"}
  ],
  "pending": {"label": "等待拍板", "text": "确认合入 wt-auth 并启动独立审计"}
}
```

- **Sender header (`Icon · Nickname · Model/Effort · Worktree`)**: Omit `name` so `group_chat.py` generates unique `<=3`-char nicknames persisted in each avatar's SVG `<title>` (`boss` defaults to `老板`/`Boss`). Reference members by `{member_id}` or nickname — **never with `@`** (accidental leading `@` is stripped automatically while preserving emails).
- **Optional fields**: `announcement_title` (or `summary`, distinct from `goal` shown inside expanded `群公告`; defaults to clean `title`), member `status` (renders the bottom lightweight member status strip), message `rationale` (collapsible decision/model rationale `<details>`), `meta` (`✓ 已交付` / `⚠ 卡点`), `evidence` (string or list), `card` (`{"title": "...", "items": [...]}`).
- **Dual-engine avatars (`scripts/avatar.py`)**: Automatically invoked with `--skip-existing --copy-logos` (Lorelei CC0 + React Nice Avatar MIT, 58 KB archive). New `group_id` gets fresh faces; same `group_id` keeps faces and nicknames stable across turns.

## Graceful Fallback (Plain Text / Non-Visual Hosts)

When `ORCA_CHAT_SCRATCH_DIR` is unset or the user asks for plain text ("纯文字" / "plain text"), pass `--markdown` (with `--view full` or `--view delta --since N`) to `group_chat.py` for compact group-chat Markdown. If `ask_question` is unavailable, list concise numbered options with the recommended choice first.
