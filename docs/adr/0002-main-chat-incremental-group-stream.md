---
status: superseded by ADR-0003
---

# Main-Chat Incremental Group Stream with Closeout Full Archive

Render the Project Group Chat purely inside Orca's main conversation using zero-`<script>` inline visuals—posting one opening frame (group header, pinned announcement, model rationale, and initial dispatch), lightweight incremental continuation frames (`--view delta`) at key milestones (1–3 new bubbles plus a bottom member status strip), and one full archive card (`--view full`, with key right-aligned boss interventions and collapsible early history) at closeout or on demand. This supersedes [ADR-0001](./0001-split-pane-single-html-group-chat.md) because splitting reading and typing across two panes degrades conversational flow, while coordinator-driven updates have the same milestone cadence in a single chat pane.

## Considered Options

- **Main-chat incremental group stream + closeout full archive (chosen)**: Keeps reading and user intervention in one single conversation with native chat input, respects Orca's inline visual rules (fresh filename per visual, zero `<script>`, zero background daemon/plugin), avoids repeating full thread history on every update, and preserves a complete one-card summary at closeout.
- **Split-pane single live HTML (superseded, ADR-0001)**: Keeps a single live page beside the chat, but splits user attention across two panes and requires browser-tab lifecycle management and client reload scripts without improving update frequency.
- **Rolling full-thread snapshot on every milestone (rejected)**: Shows full history in the latest turn, but duplicates old messages across turns and bloats the main conversation during multi-step tasks.
- **Native Orca plugin `worker-panel` (rejected)**: Enables true in-place reactive updates and an embedded input box, but turns a lightweight cross-host skill into an Orca-only plugin requiring separate installation/approval and still opens outside the main chat stream.

## Consequences

- **No duplicate boss bubbles mid-flight**: During incremental frames, the user's native chat message already appears in the main stream, so incremental cards omit echoing it and show the coordinator/collaborators responding directly; the closeout/full archive card renders key boss decisions right-aligned with the fixed boss avatar for completeness.
- **Pure zero-`<script>` renderer**: Removes `--mode live`, browser-tab reload scripts, and live disband buttons from `group_chat.py`, leaving only `--view full`, `--view delta`, and `--markdown`.
- **Safe disband / closeout cleanup**: `解散群聊` no longer deletes scratch HTML or SVG files referenced by earlier inline cards in the chat (preventing broken history cards); it closes out the group and asks before cleaning linked temporary child worktrees and historical worker sessions.
