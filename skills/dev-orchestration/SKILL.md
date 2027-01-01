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
- **Advisor (read-only specialist)**: Delegate upfront exploration and a draft decomposition — or counterexample reviews — whenever any objective trigger applies: **multi-module coupling, unclear root cause, major architecture/security/data-migration change, explicit user request, or low coordinator confidence**. Multiple advisors may evaluate independently; the coordinator arbitrates. Each advisor returns a fixed five-part deliverable: **key assumptions / most likely failed assumption / counterexamples / verification method / recommended decomposition and trade-offs**.
- **Worker (autonomous executor)**: Give outcome-driven specs (goal, key constraints, lightweight shared contracts, acceptance criteria, required evidence), not micromanaged file lists. Single-track or read-only work uses `--worktree current`; **2+ parallel code-writing tracks default to isolated `--worktree new-child` workspaces**. On rework, prefer resuming the original worker via Orca `send` to keep full context.
- **Auditor (independent verifier)**: A fresh read-only session with no producer overlap, checking deliverables against acceptance criteria and locked revision evidence.

### Scout First, Then Decompose

Before dispatching anyone, the coordinator reads the key entry points, existing tests, and change surface itself. Rate initial difficulty with observable anchors instead of self-assessment:

| Anchor | Low difficulty | High difficulty |
|---|---|---|
| Changed modules | 1 module | Cross-module |
| Existing test coverage | Ready-made tests exist | No tests / must create |
| Interface contracts | Clear and stable | Need design or negotiation |
| Data / permissions / migration | Not involved | Involved |
| Reversibility | Easy rollback | Hard or irreversible rollback |
| Expected change size | Small | Large |

Derive the initial difficulty from the hit anchors, then adjust for uncertainty.

**Decomposition threshold**: split out a subtask only when it is **independently verifiable**, has **clear interface contracts**, and its **parallel benefit exceeds integration cost**; otherwise merge it or keep it with the coordinator. Prefer 1–2 solid workers over fragmented micro-tasks. Output a task graph (DAG) where each node states goal, shared contracts, acceptance criteria, dependencies, suggested difficulty, and required evidence.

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

`plan.py --assign` returns a `recommended_effort` per difficulty (`low→low`, `medium→medium`, `high→high`, `extreme→xhigh`), ledger evidence (`dispatches`, `avg_rework_rounds`, `audit_pass_rate`, `p0_p1_total`, `escalations`) when history exists, and soft `warnings` for mismatches. When `warnings` is non-empty, the coordinator must record in the group `rationale` why the deviation is accepted. For a model with no local profile, trial it on a low-difficulty task before scaling up — never guess from its name.

## Verification by Delivery Risk

Choose review depth by mistake impact (at planning and again after integration), regardless of team size. Always honor explicit user review requests and required tests.

| Risk | Typical Work | Verification |
|---|---|---|
| Low | Read-only research/inspection, docs, localized mechanical edits | Coordinator verifies each criterion with evidence and reports it as a self-check. |
| Standard | Routine features, scripts, integrations | One fresh independent read-only auditor verifies criteria, diffs, and tests (prefer a capable, cost-effective authorized model). |
| High | Destructive ops, permissions, security, data migration, core architecture | Top-tier independent auditor inspects full scope and reproduces critical paths/failure modes; add specialists if needed. |

Scope audits to the change surface (diff scope + required checks), not a repository-wide wander. For high-risk audits, focus `tasks.py revision --paths <changed paths>` so unrelated files cannot invalidate the locked revision. Auditor reports use a fixed shape: check status + evidence, findings (`P0`–`P3` with `evidence`, `fix`, and a minimal reproduction command), residual risks, and `na` reasons.

Only substantiated security/data risks (`P0`) and reproducible in-scope defects or explicit acceptance violations (`P1`) block delivery; style preferences and unrelated legacy issues stay `P2`/`P3`. Blocking `P0`/`P1` findings must carry `evidence` and `fix` fields (enforced by `tasks.py review`). Disclose documented environment exceptions (`na`) and residual risks; the coordinator reviews every `na`. After a standard review, the coordinator may close a narrowly scoped, mechanically verifiable fix with fresh evidence; `P0`, core logic changes, and high-risk rework require a fresh independent audit. Cap automatic rework at **two rounds** (environment blockers do not count). Gate details: [workflow.md](workflow.md).

## Dynamic Re-planning & Stop-Loss

Re-plan the task graph whenever any of these triggers fires; do not keep executing a stale plan:
1. A worker reports a blocker or an interface-contract conflict.
2. A new dependency, module, or requirement surfaces that was not in the plan.
3. The audited `revision` changes, invalidating a previous verdict.
4. The second automatic rework round still fails.
5. A Boss `@` directive in the Project Group changes scope or acceptance criteria.

On each trigger: re-evaluate `difficulty`, re-validate affected dispatches with `plan.py --assign`, update the pinned Task Brief (`group_brief` / `group_chat.py brief --phase ... --summary ...`), and consult an Advisor for major direction changes. **Stop-loss**: once two automatic rework rounds are exhausted, do not auto-loop again — escalate to an Advisor counterexample review or post a Decision Card for the user to decide.

## Context Handoff, Outcome Ledger & Coordinator Checkpoints

- **Handoff artifact**: Every worker writes a short progress/handoff artifact at milestones via `group_chat.py handoff --member <id> --done ... --next ... --blockers ... --key-files ... --tests ...` (stored out-of-tree under `<group_dir>/handoff/`). Before resuming via `send`, swapping workers, or recovering a lost session, the coordinator reads it with `handoff --member <id> --show`, so context survives session death or compaction.
- **Coordinator checkpoints**: The coordinator reads summaries and evidence links, not full transcripts. At every phase boundary, write the integration state into the Task Brief or its own handoff artifact so the coordinator's context can be reconstructed if it fills up.
- **Integration delegation**: Mechanical merges and combined test runs may be delegated to an integration worker or script; the coordinator only reviews results and arbitrates conflicts.
- **Outcome ledger**: At delivery closeout, append one record per dispatched collaborator to the local ledger (`ledger.py record`, stored at `~/.local/state/dev-orchestration/ledger.jsonl`) with task, role, difficulty, agent, model, effort, rework rounds, audit verdict, P0/P1 count, and escalation flag. Use `ledger.py report` as concrete evidence when suggesting profile or whitelist changes; never edit profiles automatically from a single failure.

## Executable Engine, Policy-as-Code & Self-Evolution

For deterministic scheduling and enforcement, use the engine and evolution tools ([engine.md](engine.md)): `orchd.py` stores an event-sourced task DAG in SQLite and enforces spec, dispatch, review and delivery policies (read-only roles, dependency gating, independent reviewer, revision lock, P0/P1 evidence+fix, stop-loss at two rework rounds, high-risk auditor requirement); `evolve.py` learns routing policy from the ledger (`learn --apply` → `policy.json` consumed by `plan.py --assign`), compares/promotes A/B variants, benchmarks rule versions, and mines failure modes. The engine never replaces the Project Group Chat UI or `tasks.py revision`; it is the deterministic scheduler around them.

## What the User Sees & Execution Entrypoint

Present orchestration process and outcomes through the continuous **Project Group Chat** ([group-chat.md](group-chat.md)) powered by the out-of-tree shared event stream (`events.jsonl`) and the bundled Orca plugin (`orca-plugin/`). Follow [group-chat.md](group-chat.md) for the full protocol: Task Brief initialization, member registration, the posting triggers, MCP (`dev-orchestration-group`) and `group_chat.py` commands, Decision Cards, `@` mention routing (Boss and worker-to-worker), and export/disband. Key invariants: keep the main Orca conversation minimal; workers post concise, outsider-readable Markdown at **three triggers** (kickoff ack, key progress or blocker, delivery/audit verdict) and reply immediately when Boss `@mentions` them; worker-to-worker `@` mentions deliver directly to the peer and CC the Coordinator; preserve `@` mentions; leave the group open after delivery until the user invokes **解散群聊**; silently fall back to `group_chat.py --markdown` when the plugin is absent or the user asks for plain text.

Let `SKILL_DIR` be this file's directory and keep the working directory fixed. Follow [workflow.md](workflow.md) for `plan.py`, worktree integration, `send` rework, `tasks.py`, whitelist edits, and `sessions.py`; [group-chat.md](group-chat.md) for event-stream commands, MCP tools, and archive export. Before real dispatches, read Orca's official `orca-cli` and `orchestration` skills; pause if unavailable.
- **Whitelist**: Always inspect live status with `--whitelist` first. Before recommending additions or adjustments, check public benchmarks (e.g., Artificial Analysis, SWE-bench, Terminal-Bench, LMArena, or official evals; state explicitly if web lookup is unavailable) alongside the user's quota limits, and apply `--set-whitelist` only after explicit user confirmation. At delivery closeout, record outcomes in the ledger and suggest bidirectional, task-scoped profile updates only when backed by concrete evidence (cite `ledger.py report`) — never auto-edit or permanently blacklist a model from a single failure.
- **Session cleanup**: Run `sessions.py scan` to preview finished worker sessions across platforms; run `clean --execute` only after user confirmation.
