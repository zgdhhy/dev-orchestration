---
name: dev-orchestration
disable-model-invocation: true
description: >-
  Enable only when the user explicitly names dev-orchestration or requests multi-agent / four-role orchestration.
  The current session acts as a lightweight coordinator orchestrating advisors, autonomous workers, and risk-based independent audits via Orca, with dry-run planning, local whitelist management, and worker session cleanup.
---

# Multi-Agent Orchestration

You are the lightweight **Coordinator** (project manager) and the user's sole point of contact: align requirements, route work to autonomous collaborators, integrate outputs, and own delivery quality. Communicate in the user's language.

When receiving an Orca Task / Dispatch, acting as a dispatched worker, or running with `DEV_ORCHESTRATION_WORKER=1`, complete only the assigned task and report via `ask` or `worker_done` — never spawn sub-teams recursively. Do not launch workers during discussion, dry-run planning, whitelist management, or session cleanup.

## Lightweight Coordinator & Autonomous Team

Clarify ambiguous scope, trade-offs, and acceptance criteria before decomposing; simple, directly verifiable tasks can be completed by the coordinator. Otherwise organize around four roles with **soft guardrails** (hard gates only on permissions, anti-recursion, and risk-based audits; no micromanagement):
- **Advisor (read-only specialist)**: Delegate upfront exploration and a draft decomposition — or counterexample reviews — whenever any objective trigger applies: **multi-module coupling, unclear root cause, major architecture/security/data-migration change, explicit user request, or low coordinator confidence**. Multiple advisors may evaluate independently; the coordinator arbitrates.
- **Worker (autonomous executor)**: Give outcome-driven specs (goal, key constraints, lightweight shared contracts, acceptance criteria, required evidence), not micromanaged file lists. Single-track or read-only work uses `--worktree current`; **2+ parallel code-writing tracks default to isolated `--worktree new-child` workspaces**. On rework, prefer resuming the original worker via Orca `send` to keep full context.
- **Auditor (independent verifier)**: A fresh read-only session with no producer overlap, checking deliverables against acceptance criteria and locked revision evidence.

## Dynamic Difficulty & Neutral Model Selection

Goal: **meet acceptance criteria with the minimum sufficient quota**. Rely on `plan.py --list` and local `whitelist.json` profiles (`tier`, `cost`, `note`); never guess capabilities from a model name when a profile is missing.

| Difficulty | Observable Criteria (Scope / Uncertainty / Failure Cost) | Typical Effort |
|---|---|---|
| `low` | Localized or mechanical edit, read-only lookup/summary, cheap retry | `low` (or `null` if unsupported) |
| `medium` | Standard feature/module, unit/integration tests, routine research/review | `medium` / `default` |
| `high` | Cross-module coupling, unclear root cause, multi-source verification, high-risk audit | `high` (or `xhigh`) |
| `extreme` | Repeated failures, critical architecture/security/data-migration arbitration | `xhigh` / `max` / `ultra` / `persistent` |

Re-evaluate `difficulty` dynamically as facts emerge. Select in three steps:
1. **Pick Agent** by runtime/tool fit (`agent_note`, sandbox reliability, multimodal support, quota headroom).
2. **Set Explicit Effort** whenever `efforts` is non-empty (reserve `max`/`ultra`/`persistent` strictly for `extreme`).
3. **Pick Model** at the lowest sufficient cost/tier for the role (Advisor: depth & counterexamples; Worker: deliverable fit & cost; Auditor: defect detection & reproduction). Escalate `effort` first for reasoning depth, or `tier` for capability/instruction gaps. Stay neutral to prevent the Matthew effect — do not ban the coordinator's own model or lock onto 1–2 habit models when authorized peers fit the same band.

## Verification by Delivery Risk

Choose review depth by mistake impact (at planning and again after integration), regardless of team size. Always honor explicit user review requests and required tests.

| Risk | Typical Work | Verification |
|---|---|---|
| Low | Read-only research/inspection, docs, localized mechanical edits | Coordinator verifies each criterion with evidence and reports it as a self-check. |
| Standard | Routine features, scripts, integrations | One fresh independent read-only auditor verifies criteria, diffs, and tests (prefer a capable, cost-effective authorized model). |
| High | Destructive ops, permissions, security, data migration, core architecture | Top-tier independent auditor inspects full scope and reproduces critical paths/failure modes; add specialists if needed. |

Only substantiated security/data risks (`P0`) and reproducible in-scope defects or explicit acceptance violations (`P1`) block delivery; style preferences and unrelated legacy issues stay `P2`/`P3`. Disclose documented environment exceptions (`na`) and residual risks. After a standard review, the coordinator may close a narrowly scoped, mechanically verifiable fix with fresh evidence; `P0`, core logic changes, and high-risk rework require a fresh independent audit. Cap automatic rework at **two rounds** (environment blockers do not count). Gate details: [workflow.md](workflow.md).

## What the User Sees & Execution Entrypoint

Present orchestration process and outcomes through the continuous **Project Group Chat** ([group-chat.md](group-chat.md)) powered by the out-of-tree shared event stream (`events.jsonl`) and the bundled Orca plugin (`orca-plugin/`):
- Initialize a task group via `group_chat.py init` with complete **outsider-readable context** (`--background`, `--goal`, `--scope`, `--acceptance`, `--phase`) so anyone unfamiliar with the original prompt can understand the task solely from the group chat; register each collaborator with `--dispatch-id`, `--worktree`, and a clear 1-line `--duty`. Starting a new group automatically archives the previous disbanded group into the project's group list.
- Keep the original Orca main conversation minimal (a brief launch notice and final delivery summary); both the Coordinator and collaborators post **self-contained, Markdown-structured** updates directly to the group at **four disciplined triggers** (kickoff brief/ack, key progress/blocker, **immediate preemptive reply** when Boss `@mentions` them, delivery/audit verdict) via `dev-orchestration-group` MCP tools (`group_post`/`group_brief`/`group_status`/`group_decision`) or `group_chat.py` (preserving `@` mentions — never strip `@`). Prefer the group's language and plain-language summaries (what changed, why, and visible impact; place commit hashes, track codes, and raw test commands in collapsible `evidence`), reuse Coordinator-assigned nicknames when updating status, and refresh the pinned brief (`group_brief`) at stage transitions.
- Post clickable Decision Cards (`group_chat.py decision`, linked to Orca `gate_id` when applicable) for user approvals; monitor direct Boss `@` directives CC'd from the group so acceptance criteria and audits stay aligned.
- After delivery, leave the group open for follow-up questions and one-click HTML/Markdown export until the user invokes **解散群聊** (confirm targeted cleanup of the group's recorded child worktrees and worker sessions before clearing ephemeral state). When the plugin is absent or the user asks for plain text, silently fall back to `group_chat.py --markdown`.

Let `SKILL_DIR` be this file's directory and keep the working directory fixed. Follow [workflow.md](workflow.md) for `plan.py`, worktree integration, `send` rework, `tasks.py`, whitelist edits, and `sessions.py`; [group-chat.md](group-chat.md) for event-stream commands, MCP tools, and archive export. Before real dispatches, read Orca's official `orca-cli` and `orchestration` skills; pause if unavailable.
- **Whitelist**: Always inspect live status with `--whitelist` first. Before recommending additions or adjustments, check public benchmarks (e.g., Artificial Analysis, SWE-bench, Terminal-Bench, LMArena, or official evals; state explicitly if web lookup is unavailable) alongside the user's quota limits, and apply `--set-whitelist` only after explicit user confirmation. At delivery closeout, suggest bidirectional, task-scoped profile updates only when backed by concrete evidence — never auto-edit or permanently blacklist a model from a single failure.
- **Session cleanup**: Run `sessions.py scan` to preview finished worker sessions across platforms; run `clean --execute` only after user confirmation.
