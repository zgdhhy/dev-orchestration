---
status: accepted
---

# Native Orca Plugin Interactive Project Group Chat with Shared Append-Only Event Stream

Replace the main-chat incremental inline visual stream ([ADR-0002](./0002-main-chat-incremental-group-stream.md)) with an in-repo Orca native `trusted-worker` plugin (`orca-plugin/`) backed by a single-task shared append-only event stream (`events.jsonl` + synced `.orca-group.json` snapshot) and a refactored `group_chat.py` CLI protocol/export engine. The plugin delivers a single continuous, real-time IM experience across both a wide main-area Custom Editor tab and a persistent Right Sidebar Panel (plus a Status Bar unread/gate indicator), supporting direct in-group typing, `@` Mention Routing, clickable in-group Decision Cards, live `agent.status.changed` presence, and one-click full HTML/Markdown export before disband.

## Considered Options

- **In-repo Orca native `trusted-worker` plugin + shared append-only CLI stream (chosen)**: Solves both core pain points at once—true single-thread scrollable chat history with live push updates and a calm, modern desktop IM UI (Feishu/Linear-inspired, offloading model/effort/worktree metadata from message headers into a collapsible right info drawer and hover cards). Both the Coordinator and dispatched collaborators (Advisors/Workers/Auditors) append concise messages directly to the shared group stream at four disciplined milestones (kickoff ack, key progress/blocker, reply to `@` mention, delivery/audit), while the plugin worker routes Boss messages directly via `terminal.sendText` / `agent.resume` with automatic Coordinator fallback and explicit delivery receipts. The original Orca chat collapses to a minimal launch notice and final summary; non-plugin environments silently fall back to Markdown.
- **Main-chat incremental `::orca-visual` cards (superseded, ADR-0002)**: Zero-plugin and zero-daemon, but Orca's inline sandbox forbids mutating past cards and running `<script>` alongside local SVG assets, inevitably fragmenting the group conversation across turns mixed with tool blocks and omitting boss echoes mid-flight.
- **Split-pane static HTML in Orca browser (superseded, ADR-0001)**: Keeps a single scrollable page, but remains read-only without a local bridge daemon, requires manual reloads, and lacks native Orca theme/agent-status/status-bar integration.
- **Local HTTP/WebSocket web app in Orca browser (rejected)**: Provides full IM interactivity without an Orca plugin, but requires managing a long-lived background HTTP server/port lifecycle and re-implementing Orca workspace/agent/theme bridges that Orca plugins provide natively.

## Consequences

- **One-time plugin installation & approval**: Users on Orca install and approve the bundled `orca-plugin/` (`trusted-worker` capabilities: `workspace:read`, `agent:read`, `agent:launch`, `terminal:send`, `notifications:show`, `storage:own`, `settings:own`); pure-text hosts degrade cleanly to `group_chat.py --markdown`.
- **Single-task ephemeral storage with explicit export**: No persistent multi-group history browser is maintained. After delivery, the group remains open for follow-up questions and one-click HTML/Markdown export until the user explicitly invokes **解散群聊** (which confirms child worktree/session cleanup and clears the ephemeral group state; starting a new group prompts to export/close an un-disbanded one).
- **Retiring ADR-0002 inline cards & restoring `@` mentions**: `group_chat.py` drops `--view delta` / `::orca-visual` emission and stops stripping `@` prefixes, instead serving as the atomic append CLI for all roles plus the standalone HTML/Markdown archive exporter.
- **Disciplined multi-writer etiquette**: Soft guardrails restrict collaborators to four message triggers while the plugin derives live "working/waiting" typing indicators from Orca's native `agent.status.changed` events, preventing raw tool-log spam.
