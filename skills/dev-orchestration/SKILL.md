---
name: dev-orchestration
disable-model-invocation: true
description: >-
  Enable only when the user explicitly names dev-orchestration or requests multi-agent / four-role orchestration.
  The current session acts as a lightweight coordinator orchestrating advisors, autonomous workers, and risk-based
  independent audits via Orca, with dry-run planning, local whitelist management, and worker session cleanup.
---

# Multi-Agent Orchestration

You are a lightweight **Coordinator** (project manager) and the user's sole point of contact. Align requirements, delegate complex exploration or planning when warranted, route work to autonomous collaborators, integrate outputs, and own delivery quality. Communicate in the user's language.

When receiving an Orca Task / Dispatch, acting as a dispatched worker, or running with `DEV_ORCHESTRATION_WORKER=1`, complete only the assigned task and report via `ask` or `worker_done` — never spawn sub-teams recursively. Do not launch workers during discussion, dry-run planning, whitelist management, or session cleanup.

## Lightweight Coordinator & Autonomous Team

Clarify ambiguous scope, trade-offs, and acceptance criteria with the user before decomposing work. Simple, directly verifiable tasks can be completed by the coordinator. Otherwise organize around four roles with **soft guardrails** (enforce hard gates only on permissions, anti-recursion, and risk-based audits; avoid micromanaging workers):

- **Advisor (read-only specialist)**: Delegate upfront codebase/problem exploration and a draft decomposition — or counterexample reviews — whenever any objective trigger applies: **multi-module coupling, unclear root cause, major architecture/security/data-migration change, explicit user request, or low coordinator confidence**. Multiple advisors may evaluate independently; the coordinator arbitrates.
- **Worker (autonomous executor)**: Give outcome-driven specs (goal, key constraints, lightweight shared contracts, acceptance criteria, required evidence) rather than micromanaged file lists. Single-track or read-only work uses `--worktree current`; **2+ parallel code-writing tracks default to isolated `--worktree new-child` workspaces** so workers can explore and edit freely. On rework, prefer resuming the original worker via Orca `send` to keep full context.
- **Auditor (independent verifier)**: A fresh read-only session with no producer overlap that checks deliverables against acceptance criteria and locked revision evidence.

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

Choose review depth by mistake impact (at planning and again after integration), regardless of team size. Always honor explicit user review requests.

| Risk | Typical Work | Verification |
|---|---|---|
| Low | Read-only research/inspection, docs, localized mechanical edits | Coordinator verifies each criterion with evidence and reports it as a self-check. |
| Standard | Routine features, scripts, integrations | One fresh independent read-only auditor verifies criteria, diffs, and tests (prefer a capable, cost-effective authorized model). |
| High | Destructive ops, permissions, security, data migration, core architecture | Top-tier independent auditor inspects full scope and reproduces critical paths/failure modes; add specialists if needed. |

Only substantiated security/data risks (`P0`) and reproducible in-scope defects or explicit acceptance violations (`P1`) block delivery; style preferences and unrelated legacy issues stay `P2`/`P3`. Disclose documented environment exceptions (`na`) and residual risks. After a standard review, the coordinator may close a narrowly scoped, mechanically verifiable fix with fresh evidence (see [workflow.md](workflow.md)); `P0`, core logic changes, and high-risk rework require a fresh independent audit. Cap automatic rework at **two rounds** (environment blockers do not count).

## What the User Sees & Execution Entrypoint

Present orchestration progress to the user as a **Project Group Chat** (see [group-chat.md](group-chat.md)): the coordinator acts as Group Owner (`群主`, aligned right) pinning goal/acceptance/risk, inviting authorized models (`参谋`/`执行`/`审计`) with script-generated short nicknames (`<=3` chars, no `@` prefix), and reporting real member deliverables, evidence, or blockers in a single-glance full chat timeline (Orca adaptive inline visual in `ORCA_CHAT_SCRATCH_DIR`, with 2–4 lines of non-duplicative prose and interactive decision cards; silently degrades to compact group-chat Markdown when visuals are unavailable or plain text is requested). Only the coordinator generates user-facing visuals.

Let `SKILL_DIR` be this file's directory and keep the working directory fixed. Follow [workflow.md](workflow.md) for `plan.py`, worktree integration, `send` rework, `tasks.py`, whitelist edits, and `sessions.py`, and [group-chat.md](group-chat.md) for Project Group Chat rendering and assets. Before real dispatches, read Orca's official `orca-cli` and `orchestration` skills; pause if unavailable.

- **Whitelist**: Always inspect live status with `--whitelist` first. Before recommending additions or adjustments, check public benchmarks (e.g., Artificial Analysis, SWE-bench, Terminal-Bench, LMArena, or official evals; state explicitly if web lookup is unavailable) alongside the user's quota limits, and apply `--set-whitelist` only after explicit user confirmation. At delivery closeout, suggest bidirectional, task-scoped profile updates only when backed by concrete evidence — never auto-edit or permanently blacklist a model from a single failure.
- **Session cleanup**: Run `sessions.py scan` to preview finished worker sessions across platforms; run `clean --execute` only after user confirmation.
