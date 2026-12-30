# Project Group Chat Protocol & UI Guide (ADR-0003)

Deliver a single continuous, real-time **Project Group Chat** backed by an **out-of-tree shared append-only event stream** (`events.jsonl`) and the bundled Orca `trusted-worker` plugin (`orca-plugin/`). The plugin renders one unified IM UI across the persistent **Right Sidebar Panel** (`whenHidden: "keep"`) and an optional wide main-area **Custom Editor** tab (plus a Status Bar unread/decision indicator). Architecture rationale: [ADR-0003](../../docs/adr/0003-orca-plugin-interactive-group-chat.md).

## Single-Source Out-of-Tree Storage

- **Location**: `~/.local/state/dev-orchestration/groups/<workspace-hash>/` (or `DEV_ORCHESTRATION_GROUP_DIR`), where `<workspace-hash>` is derived from `git rev-parse --git-common-dir` so the main repo and all parallel child worktrees resolve the **exact same** `events.jsonl` and `avatars/` directory automatically.
- **Zero Git pollution**: Mutable chat events and avatars never enter the user's repository, keeping `git status` and `tasks.py revision` audit locking 100% clean. When opening the wide Custom Editor tab, `.orca-group.json` acts purely as an immutable read-only pointer added to `.git/info/exclude`.
- **Single-task lifecycle**: Only one active group runs per workspace. Starting a new group while an un-disbanded group exists returns `unclosed_group` (exit code `2`) so the user can export/disband first before starting fresh.

## Disciplined Multi-Writer Etiquette (4 Triggers)

Both the Coordinator and dispatched collaborators (Advisors / Workers / Auditors) append concise messages directly to the shared stream, while live "working / waiting / blocked" typing indicators come from Orca's native `agent.status.changed` events — **never stream raw tool logs**.

Collaborators post only at **4 milestones**:
1. **Kickoff ack**: Brief 1-line confirmation of scope & workspace/worktree.
2. **Key progress or blocker**: Milestone reached, contract question, or real blocker (attach `meta: "⚠ 卡点"`).
3. **Reply to `@` mention**: Direct answer when Boss or Coordinator mentions them.
4. **Delivery / Audit verdict**: Concise outcome with `evidence` (commands/test counts) and `meta: "✓ 已交付"`.

## Dual-Channel Posting (MCP + CLI)

1. **Zero-friction MCP (when `orca-plugin` is installed)**: The plugin provides the local `dev-orchestration-group` stdio MCP server (`group_post`, `group_status`, `group_decision`, `group_read`) and injects `DEV_ORCHESTRATION_GROUP_DIR` / `DEV_ORCHESTRATION_GROUP_ID` via the `agent.launch.before` hook.
2. **Universal CLI (`scripts/group_chat.py`)**: Works in every environment (with cross-platform `fcntl`/`msvcrt` file locking):

```bash
# 1. Initialize single-task group (Coordinator)
python3 -B "$SKILL_DIR/scripts/group_chat.py" init \
  --group-id auth-v2 --title "鉴权模块改造" \
  --goal "完成 OAuth2 回调验签与回归测试" \
  --acceptance "单测全绿且独立审计通过" --risk standard \
  --members-json '[{"id":"owner","role":"coordinator","agent":"antigravity","model":"gemini-4-neon","effort":"high","worktree":"main","status":"协调中"}]'

# 2. Register dispatched member (records dispatch_id/worktree for routing & targeted disband)
python3 -B "$SKILL_DIR/scripts/group_chat.py" member \
  --id w1 --role worker --agent opencode --model DeepSeek-V4-Pro --effort medium \
  --worktree wt-auth --dispatch-id ctx_a1b2c3 --status "工作中" --announce

# 3. Append concise message ('@' mentions preserved; @{id} expands to @nickname)
python3 -B "$SKILL_DIR/scripts/group_chat.py" say "请 @{w1} 在 wt-auth 完成验签与边界测试。" \
  --from owner --rationale "难度 medium：选用 DeepSeek-V4-Pro 兼顾推理质量与额度"

# 4. Post clickable Decision Card (optionally linked to Orca gate_id)
python3 -B "$SKILL_DIR/scripts/group_chat.py" decision \
  --title "合入确认" --text "确认合入 wt-auth 并启动独立审计？" \
  --option "立即合入" --option "继续补测" --gate-id gate_001

# 5. Export standalone self-contained HTML (inlined SVGs) or Markdown archive
python3 -B "$SKILL_DIR/scripts/group_chat.py" export --format html --out ./group-archive.html
python3 -B "$SKILL_DIR/scripts/group_chat.py" --markdown

# 6. Disband group and print exact targeted cleanup commands
python3 -B "$SKILL_DIR/scripts/group_chat.py" disband --clear
```

## `@` Mention Routing, Coordinator CC & Decision Cards

- **Preserve `@` mentions**: Never strip `@` prefixes (emails like `user@example.com` are untouched).
- **Orchestration-first routing**: When Boss types in the plugin with `@nickname`:
  1. First delivers via `orca orchestration send --dispatch <dispatch_id>` (works for both structured sessions and PTY workers without corrupting in-flight input).
  2. Falls back to `terminal.sendText` only for non-orchestration terminals that are not currently `working`.
  3. Automatically falls back to Coordinator when the target has exited or is unreachable, appending a visible `delivery.receipt`.
  4. **Coordinator CC**: Direct Boss `@` instructions are flagged as `directive` and CC'd to Coordinator so acceptance criteria and audits stay aligned.
- **Idempotent Decision Cards**: Clicking an option resolves the decision once across Panel/Editor/Status Bar, syncs `orca orchestration gate-resolve` when `gate_id` is set, and notifies Coordinator.

## Main Conversation & Graceful Fallback

- **With plugin**: Keep Orca's main conversation minimal (brief launch notice with group title + final delivery summary); live discussion, `@` routing, and decision clicks happen inside the Project Group panel/tab.
- **Without plugin / plain text**: Silently fall back to `python3 -B "$SKILL_DIR/scripts/group_chat.py" --markdown` and `ask_question` (or numbered options).
- **Disband (`解散群聊`)**: After delivery, the group stays open for follow-up questions and one-click HTML/Markdown export (`files.saveAs`). Disbanding confirms targeted cleanup of the exact `dispatches` (`sessions.py clean --dispatches ...`) and child `worktrees` (`orca worktree rm ...`) recorded in the stream before clearing ephemeral state.
