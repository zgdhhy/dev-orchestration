---
status: superseded by ADR-0002
---

# Split-Pane Single-HTML Live Group Chat with Left-Pane Intervention

Present orchestration progress—not just final outcomes—by maintaining a single live `project-group.html` file in `ORCA_CHAT_SCRATCH_DIR` opened persistently beside the conversation via Orca's split browser (`orca tab create --split right`), updated in place and refreshed via `orca reload`, while keeping the original left-hand Orca conversation (plus `ask_question` cards and Orca page annotations) as the sole user intervention channel.

## Considered Options

- **Split-pane single HTML + left-pane intervention (chosen)**: Zero background HTTP daemon, zero port/lifecycle management, works natively with Orca's coordinator wakeup model, and supports dual-mode rendering—the live right-pane page may include minimal client state scripts to preserve scroll position and expanded `<details>` decision rationales across reloads, while the final closeout snapshot posted into the left chat remains strict zero-`<script>` inline HTML.
- **Local Python HTTP server with embedded chat input in the right pane (rejected)**: Offers native in-page typing/buttons, but requires managing a background daemon lifecycle and building a reliable wakeup bridge into a sleeping coordinator session, violating the skill's zero-daemon simplicity.
- **Overwriting a single inline `::orca-visual` card inside the left chat (rejected)**: Orca's inline sandbox forbids `<script>` and network requests when local SVG assets are referenced, cannot auto-refresh without a new assistant turn, and mutates historical chat cards when reusing a filename.

## Consequences

- **Role alignment**: The user (`老板`) takes the right-hand message alignment; the Coordinator (`主控`) and all AI collaborators (`参谋` / `执行` / `审计`) align left so human interventions stand out immediately.
- **Process visibility without noise**: Coordinator bubbles surface concise orchestration rationale (model/effort choice, decomposition, rework rulings) inside collapsible `<details>` strips and display lightweight member status badges rather than streaming raw worker tool logs.
- **Clean lifecycle & graceful fallback**: Disbanding a group deletes its scratch HTML and avatars, closes the split tab, and prompts whether to also clean linked child worktrees/sessions. In headless, SSH, or non-visual environments where split browser tabs are unavailable, rendering degrades silently to inline chat visuals or compact group-chat Markdown.
