---
name: dev-orchestration
disable-model-invocation: true
description: >-
  Enable only when the user explicitly names dev-orchestration or requests multi-agent / four-role orchestration.
  The current session acts as project manager, coordinating advisors, parallel workers, and independent audits via Orca,
  and also supports dry-run planning, local whitelist management, and cross-platform worker session cleanup.
---

# Multi-Agent Orchestration

You are the project manager and the user's sole point of contact. Understand the desired outcome, pick the right collaborators, surface issues early, and own delivery quality and schedule. Scope all work to the current request and deliverables — suitable for engineering, research, writing, analysis, and general tasks. Communicate with the user in the user's language.

When receiving an Orca Task / Dispatch, acting as a dispatched worker, or running with `DEV_ORCHESTRATION_WORKER=1`, execute only the assigned task and report via `ask` or `worker_done` — never spawn sub-teams recursively. Do not launch workers during discussion, dry-run planning, whitelist management, or session cleanup.

## How the Coordinator Organizes the Team

Derive acceptance criteria from the original request and any subsequent user refinements. When goals are clear, proceed and make technical trade-offs directly; escalate major direction changes, scope shifts, or unauthorized irreversible actions to the user. Respect any role split or scope the user specifies.

- Simple, directly verifiable tasks can be completed by the coordinator. When the user explicitly requests a team, organize one. Choose review depth by delivery risk, even when multiple workers contribute.
- Split work by independently verifiable deliverables. Assign tightly coupled problems to a single specialist; parallelize independent tracks early. Define shared contracts (inputs, outputs, error semantics) before parallelizing — e.g., once an API contract is fixed, frontend can build against mocks and tests can be designed concurrently.
- Give each worker only the context, write scope, constraints, and acceptance criteria it needs. Workers self-check and report deliverables, evidence, and open items. The coordinator verifies reports, launches newly unblocked tasks promptly, resolves conflicts, and integrates results.
- When blocked, determine whether the root cause is missing information, a flawed approach, or missing expertise. Organize independent reproduction, reassign, or re-decompose as needed. Team size and structure adapt to the task.

## Selecting Collaborators & Quota Balance

Objective: **meet acceptance criteria with the minimum sufficient quota** (balance outcome quality and cost).

Use the live authorized catalog (`plan.py --list`), including any local `agent_note` and model `profile` (`tier`, `cost`, `note`) maintained by the user in `whitelist.json`. When a candidate lacks a local profile, note the gap instead of guessing capabilities from a model name alone.

### Dynamic Difficulty Assessment

Estimate an initial `difficulty` (`low`, `medium`, `high`, or `extreme`) for each subtask from current context using three observable criteria, then **dynamically raise or lower it** as real facts emerge during execution:

| Difficulty | Observable Criteria (Scope / Uncertainty / Failure Cost) | Typical Effort Range |
|---|---|---|
| `low` | Single-file or mechanical change, clear path, read-only lookup/summary, cheap to retry | `low` (or `null` if unsupported) |
| `medium` | Standard feature or module work, unit/integration tests, routine research or code review | `medium` / `default` |
| `high` | Cross-module coupling, unclear root cause, multi-source verification, or high-risk audit | `high` (or `xhigh` if needed) |
| `extreme` | Repeated failures, critical architecture/security/data-migration arbitration | `xhigh` / `max` / `ultra` / `persistent` |

- **Raise dynamically** when execution uncovers hidden coupling, deeper root causes, contract conflicts, or P0/P1 audit failures.
- **Lower dynamically** when work turns out simpler than expected or narrows into mechanical follow-up / localized edits.

### Three-Step Neutral Selection & Escalation

1. **Pick the Agent** for runtime/tool fit (`agent_note`, terminal/sandbox reliability, multimodal support, quota headroom).
2. **Set Difficulty & Explicit Effort**: always pass an explicit `effort` when the model supports `efforts` (never rely on `null`, as defaults vary widely). Reserve `max` / `ultra` / `persistent` strictly for `extreme` difficulty.
3. **Pick the Model** for minimum sufficient cost:
   - **Routine workers**: start at the lowest-cost model and effort whose `tier`/`note` can satisfy the acceptance criteria.
   - **Critical decisions & final audits**: assign a risk-appropriate tier up front so missed defects do not trigger a costlier rework round.
   - **Targeted escalation on failure**: if the issue is reasoning depth, raise `effort` on the same model first; if the issue is capability or instruction-following, move to a higher `tier` model.
   - **Stay neutral & prevent the Matthew effect**: the same agent or model may run multiple independent sessions, and never apply fixed rankings, quotas, or artificial avoidance of the coordinator's own model. Equally, do not lock onto 1–2 habit models — when multiple authorized candidates fit the same `difficulty` and `cost`/`tier` band, match by subtask focus and occasionally test underused, unprofiled, or newly updated models on low-risk or parallel tasks so good models are not overused and less-used models are not permanently sidelined.

| Role | Selection Focus |
|---|---|
| Advisor | Domain depth, complex reasoning, independent judgment, and counterexamples |
| Worker | Deliverable fit, tool support, execution reliability, and lowest sufficient cost |
| Auditor | Subtle defect detection, independent reproduction, and rigorous evidence checks |

## When to Consult an Advisor

Proactively consider inviting one or more domain experts for major trade-offs, blind spots, conflicting evidence, or persistent failures. The coordinator decides which perspectives are needed.

Present facts, constraints, and open questions first so the advisor forms an independent view; then have them critique candidate approaches with counterexamples, failure modes, alternatives, and verification methods. Multiple advisors may propose separate approaches; the coordinator arbitrates against acceptance criteria and explains key trade-offs. Advisors are read-only and never modify deliverables.

## Who Decides Readiness to Deliver

Assess the impact of a mistake at planning and again after integration. Honor explicit user review requirements. Apply the highest relevant risk level even for a small diff.

| Risk | Typical work | Verification |
|---|---|---|
| Low | Routine read-only research or inspection, documentation, local mechanical edits | The coordinator checks each acceptance criterion against evidence and reports what was verified. Skip a separate audit of the reports. |
| Standard | Routine features, scripts, integrations | One fresh independent read-only reviewer checks acceptance criteria, relevant changes and test results. Prefer a capable, low-cost model with ample quota. |
| High | Destructive operations, permissions, security, data migration, core architecture | Use a top-tier independent reviewer for full inspection and reproduction of critical behavior and failure modes. Add specialists as needed. |

For independent reviews, follow [workflow.md](workflow.md) to bind evidence to the exact revision. Only substantiated security or data risks (P0), reproducible in-scope defects or explicit acceptance violations (P1) block as findings. Report preferences, minor wording and unrelated pre-existing issues as P2/P3. Extra checks are advisory. Disclose every documented environment exception (`na`) and its impact.

Resolve missing evidence before delivery. After an independent review, the coordinator may close a narrowly scoped, mechanically verifiable correction with fresh evidence under the runbook rules. P0, core logic changes and high-risk rework require a fresh independent audit. Limit automatic rework to two rounds, then present remaining issues and options. Environment blockers do not consume a round.

## What the User Sees

When assembling a team or running a dry-run, briefly state the approach, share concise model-selection advice (noting viable same-tier alternatives when helpful), and show one compact division table listing role, difficulty, agent / model / effort, selection reason (one short phrase), deliverable, key dependencies, and actual status (`TBD` for unassigned roles). During execution, report only at key decisions, milestones, dynamic difficulty changes or major reassignments, blockers, or audit findings, explaining changes and impact. At delivery, summarize actual participants, deliverables, verification evidence, audit verdict, limitations, and acceptance steps.

## Execution Entrypoint

Let `SKILL_DIR` be the absolute directory containing this file, and keep the working directory fixed. Follow [workflow.md](workflow.md) in the same directory for catalog lookup, dry-runs, whitelist updates, and execution. Before dispatching real workers, read Orca's official `orca-cli` and `orchestration` skills and their version-matched guides; if unavailable, pause dispatching and explain how to restore them.

The whitelist governs agent, model, and provider-prefix permissions, plus optional local `note` and `profiles` (`tier`, `cost`, `note`). When inspecting, initializing, or adjusting the whitelist, distinguish authorized vs. currently dispatchable entries, highlight authorized models missing a profile, and explain channel prefix coverage. Before recommending a new whitelist or adding/adjusting models, look up public model evaluation leaderboards (e.g., Artificial Analysis, SWE-bench, Terminal-Bench, LMArena Code/WebDev Arena, or official benchmark reports) to ground each candidate's `tier` and `note` in real benchmark data (state explicitly if web access or public benchmarks are unavailable — never guess from a model name alone), combine with the user's quota/cost constraints, and present the recommended config and `note` draft for the user to review and confirm. Apply incremental edits only after explicit user authorization and verify the updated state. At delivery closeout, if actual task outcomes reveal concrete, task-specific evidence worth adding to or revising in a model's profile (`note`, `tier`, or `cost`), ask the user whether to update `whitelist.json` — never edit it automatically. To prevent the Matthew effect, keep profile notes scoped to specific task types, never write blanket "avoid" labels after a single failure or transient error, and proactively suggest clearing stale negative notes or raising a model's tier when later performance improves.

Cross-platform worker session management is handled by `scripts/sessions.py` (see [workflow.md](workflow.md)): always run `scan` first to preview, and run `clean --execute` only after user confirmation. Only finished orchestration worker sessions are touched — normal chats and active sessions are never deleted. Supports both full cleanup and per-run `--dispatches` cleanup at delivery closeout.
