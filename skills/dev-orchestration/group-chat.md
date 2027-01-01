# Project Group Chat Protocol & UI Guide (ADR-0003)

Deliver a single continuous, real-time **Project Group Chat** backed by an **out-of-tree shared append-only event stream** (`events.jsonl`) and the bundled Orca `trusted-worker` plugin (`orca-plugin/`). The plugin renders one unified IM UI across the persistent **Right Sidebar Panel** (`whenHidden: "keep"`) and an optional wide main-area **Custom Editor** tab (plus a Status Bar unread/decision indicator). Architecture rationale: [ADR-0003](../../docs/adr/0003-orca-plugin-interactive-group-chat.md).

## Single-Source Out-of-Tree Storage

- **Location**: `~/.local/state/dev-orchestration/groups/<workspace-hash>/` (or `DEV_ORCHESTRATION_GROUP_DIR`), where `<workspace-hash>` is derived from `git rev-parse --git-common-dir` so the main repo and all parallel child worktrees resolve the **exact same** `events.jsonl` and `avatars/` directory automatically.
- **Zero Git pollution**: Mutable chat events and avatars never enter the user's repository, keeping `git status` and `tasks.py revision` audit locking 100% clean. When opening the wide Custom Editor tab, `.orca-group.json` acts purely as an immutable read-only pointer added to `.git/info/exclude`.
- **Project multi-group archive & rename**: Starting a new task automatically archives the previous group into `<workspace-hash>/archive/<ts>-<group-id>/` instead of deleting it. The plugin provides a WeChat/Feishu-style **Project Groups List** (composite 2×2 group avatars, live/archived badges, unread counters, search, and inline group renaming via UI or `group_chat.py rename`). Starting a new group while an un-disbanded group is still active still returns `unclosed_group` (exit code `2`) unless `--force` is passed.

## Outsider-Readable Context & Disciplined Multi-Writer Etiquette

**Core Readability Standard**: Anyone who has never seen the original prompt must be able to understand **what this task is, why it exists, who owns which part, what stage it is in, and what the current conclusion/risks are** solely by reading the Project Group Chat.

1. **Self-Contained Task Brief (Coordinator)**:
   - At `init`, populate `--background`, `--goal`, `--scope`, `--acceptance`, and `--phase` (plus `--duty` for every registered member). The UI pins this structured **Task Brief** at the top of the group and auto-expands it on first view.
   - Immediately post an opening Markdown kickoff message explaining the problem/background, approach, member ownership, and acceptance bar in plain language.
   - At every stage shift (e.g., `需求对齐` → `并行实现` → `独立审计` → `已交付`), update the brief via `group_brief` (MCP) or `group_chat.py brief --phase ... --summary ...` and post a brief stage summary.
2. **Context-Complete Collaborator Messages (Markdown Supported)**:
   - Prefer matching the group's language (in Chinese groups, communicate naturally in Chinese rather than pasting pure-English commit logs). Write for a reader who hasn't seen the code or original prompt: lead with **what changed/concluded**, **why**, and **the visible impact or next step** in plain language; put commit hashes, branch/track codes, long file lists, and test commands into collapsible `evidence` when helpful (necessary technical terms or short code snippets are fine).
   - When updating your own status or session ID for an already-registered member, keep the nickname assigned by the Coordinator (omit `--name` unless intentionally renaming).
   - Live "working / waiting / blocked" indicators come from Orca's native `agent.status.changed` events — avoid streaming raw tool logs.
   - Collaborators post concise, outsider-readable updates at **three disciplined triggers**:
     1. **Kickoff ack**: Confirm assigned scope, concrete plan, and workspace/worktree.
     2. **Key progress or blocker**: Milestone reached, interface contract decision, or real blocker with context & proposed options (`meta: "⚠ 卡点"`).
     3. **Delivery / Audit verdict**: Plain-language summary of deliverable/verdict, verification `evidence` (commands/test counts), and residual risks (`meta: "✓ 已交付"`).
   - **Immediate reply to Boss `@` mention**: When receiving `[老板紧急点名 - 请立即插队回复]`, **pause the current step immediately**, reply directly in the group chat first, then resume.
   - **Worker-to-worker `@` mentions**: A worker posting `@peer` via `group_chat.py say` delivers directly to the peer's orchestration address (no interrupt) and CCs the Coordinator; peers negotiate interface contracts without routing everything through the Coordinator.

## Dual-Channel Posting (MCP + CLI)

1. **Zero-friction MCP (when `orca-plugin` is installed)**: The plugin provides the local `dev-orchestration-group` stdio MCP server (`group_post`, `group_status`, `group_brief`, `group_decision`, `group_read`) and injects `DEV_ORCHESTRATION_GROUP_DIR` / `DEV_ORCHESTRATION_GROUP_ID` via the `agent.launch.before` hook.
2. **Universal CLI (`scripts/group_chat.py`)**: Works in every environment (with cross-platform `fcntl`/`msvcrt` file locking):

```bash
# 1. Initialize group with outsider-readable Task Brief (auto-captures Coordinator Orca session/terminal for instant @mention interrupt)
python3 -B "$SKILL_DIR/scripts/group_chat.py" init \
  --group-id auth-v2 --title "鉴权模块改造" \
  --background "现有回调未校验 state 签名，存在 CSRF 与重放风险" \
  --goal "完成 OAuth2 回调验签与回归测试" \
  --scope "鉴权回调路由、验签工具模块与自动化单测" \
  --acceptance "单测全绿且独立审计通过" --phase "并行实现" --risk standard \
  --members-json '[{"id":"owner","role":"coordinator","agent":"antigravity","model":"gemini-4-neon","effort":"high","worktree":"main","duty":"统筹拆解、合入与验收","status":"协调中"}]'

# 2. Register dispatched member (include --duty so readers immediately know who owns what)
python3 -B "$SKILL_DIR/scripts/group_chat.py" member \
  --id w1 --role worker --agent opencode --model DeepSeek-V4-Pro --effort medium \
  --worktree wt-auth --dispatch-id ctx_a1b2c3 --duty "实现 OAuth2 回调验签与边界单测" --status "工作中" --announce

# 3. Update Task Brief stage/summary at milestones & rename group anytime
python3 -B "$SKILL_DIR/scripts/group_chat.py" brief --phase "独立审计" --summary "wt-auth 已合入主分支，正在执行独立审计复核"
python3 -B "$SKILL_DIR/scripts/group_chat.py" rename "OAuth2 回调验签改造"

# 4. Append context-complete Markdown message ('@' mentions preserved; @{id} expands to @nickname)
python3 -B "$SKILL_DIR/scripts/group_chat.py" say "请 @{w1} 在 wt-auth 完成回调验签与边界单测，重点覆盖过期 state 与重放攻击场景。" \
  --from owner --rationale "难度 medium：选用 DeepSeek-V4-Pro 兼顾推理质量与额度"

# 5. Post clickable Decision Card (optionally linked to Orca gate_id)
python3 -B "$SKILL_DIR/scripts/group_chat.py" decision \
  --title "合入确认" --text "确认合入 wt-auth 并启动独立审计？" \
  --option "立即合入" --option "继续补测" --gate-id gate_001

# 6. Export standalone self-contained HTML (inlined SVGs + Markdown) or Markdown archive
python3 -B "$SKILL_DIR/scripts/group_chat.py" export --format html --out ./group-archive.html
python3 -B "$SKILL_DIR/scripts/group_chat.py" --markdown

# 7. Worker handoff artifact (survives context loss) and read it back before resuming via send
python3 -B "$SKILL_DIR/scripts/group_chat.py" handoff --member w1 \
  --done "完成验签模块" --next "补边界单测" --blockers "等待契约确认" \
  --key-files "auth/callback.py" --tests "pytest -q (12 passed)"
python3 -B "$SKILL_DIR/scripts/group_chat.py" handoff --member w1 --show

# 8. Disband group and print exact targeted cleanup commands
python3 -B "$SKILL_DIR/scripts/group_chat.py" disband --clear
```

**Handoff artifacts** live out-of-tree under `<group_dir>/handoff/<member-id>.md`; they are written by workers at milestones (or via `--file -` from stdin) and read by the Coordinator before `send` recovery or worker swap. `group_chat.py stats` reports message counts, per-member counts, decision average resolution time, dispatch/worktree counts, and existing handoffs.

## `@` Mention Routing (Preemptive Interrupt), Coordinator CC & Decision Cards

- **Preserve `@` mentions**: Never strip `@` prefixes (emails like `user@example.com` are untouched).
- **Preemptive Interrupt Routing**: When Boss sends a message in the plugin with `@nickname` (or addresses Coordinator):
  1. Resolves the target's address from `dispatch_id` (`dispatch:...` / `run:...`), `session_id` (`orca_session_id:...`), `terminal_id` (`term_...`), or live Orca presence.
  2. Delivers via `orca orchestration send --to <addr> --type handoff --priority urgent --interrupt` so the target interrupts immediately and replies in the group instead of waiting for the next turn (automatically falls back to queued `--priority urgent` if `--interrupt` is unsupported by the target). **Interrupt throttling**: to avoid interrupt storms from rapid Boss messages, each member is interrupted at most twice per 8-second window; further messages within the window are coalesced into the urgent queue (no `--interrupt`) and the receipt notes `打断节流`.
  3. Automatically falls back to Coordinator when the target has exited or is unreachable, appending a visible `delivery.receipt` (`已插队直达` / `已通过编排队列直达`).
  4. **Coordinator CC**: Direct Boss `@` instructions are flagged as `directive` and CC'd to Coordinator so acceptance criteria and audits stay aligned.
- **Worker-to-worker direct mentions**: `group_chat.py say --from <worker> "@{peer} ..."` appends the message, then best-effort delivers to each addressable non-Boss peer via `orca orchestration send` (no `--interrupt`) and sends one non-interrupt CC to the Coordinator, recording `delivery.receipt` events. Boss messages are routed by the plugin router instead. Set `DEV_ORCHESTRATION_GROUP_ROUTE=0` to disable CLI peer routing.
- **Idempotent Decision Cards**: Clicking an option resolves the decision once across Panel/Editor/Status Bar, syncs `orca orchestration gate-resolve` when `gate_id` is set, and notifies Coordinator.

## Main Conversation & Graceful Fallback

- **With plugin**: Keep Orca's main conversation minimal (brief launch notice with group title + final delivery summary); live discussion, `@` routing, and decision clicks happen inside the Project Group panel/tab.
- **Without plugin / plain text**: Silently fall back to `python3 -B "$SKILL_DIR/scripts/group_chat.py" --markdown` and `ask_question` (or numbered options).
- **Disband (`解散群聊`)**: After delivery, the group stays open for follow-up questions and one-click HTML/Markdown export (`files.saveAs`). Disbanding confirms targeted cleanup of the exact `dispatches` (`sessions.py clean --dispatches ...`) and child `worktrees` (`orca worktree rm ...`) recorded in the stream before clearing ephemeral state.
