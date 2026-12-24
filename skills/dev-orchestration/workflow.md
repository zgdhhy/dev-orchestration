## Operations Runbook (Orca)

Keep the working directory fixed and use the current Orca Run. Aside from the local whitelist, this skill persists no long-term data. Keep catalogs, task packets, dependencies, audit gates, and reports purely in memory or conversation context — do not create extra task files, logs, or databases.

### Before Dispatching

Start each round from the current workspace with `python3 "$SKILL_DIR/scripts/plan.py" --list`. Generate dispatch arguments with `--assign '<JSON>'` for initial dispatches, reassignments, rework, and audits alike. Every invocation queries the live catalog and reloads permissions once for the whole batch. If unavailable, check workspace and login status; pause if no authorized candidates exist. Never fall back to an unknown default model.

Choose an explicit model and effort per role for both dry-runs and real dispatches. Below is the schema example; substitute real IDs from the catalog. Every entry requires all six fields: `difficulty` must be one of `low`, `medium`, `high`, or `extreme`; `effort` must be an explicit supported level when the model exposes `efforts`, or `null` only when `efforts` is empty. Before every subsequent `--assign` (downstream tasks, rework, follow-ups, or audits), independently re-evaluate `difficulty` from the latest evidence rather than inheriting the prior task's tier (e.g., downgrade once a root cause is isolated to a localized fix; upgrade on hidden coupling or P0/P1 failures), and note changes like `high -> low` or `medium -> high`. Review any `warnings` returned by `--assign` before launching.

```bash
python3 "$SKILL_DIR/scripts/plan.py" --assign '[{"role":"API Engineer","domain":"code","difficulty":"medium","agent":"actual-agent","model":"actual-model","effort":"medium"}]'
```

Dry-runs stop after validating dispatch arguments and task packets. If the catalog is unavailable, note the limitation and label any hypothetical example explicitly. For real dispatches, pass each returned `args` item as separate CLI arguments to Orca — never hand-assemble flags to bypass permissions. Follow Orca's official guide using `orchestration worker-start --environment local --worktree current --spec-file -` (or the target isolated worktree). Never launch if validation fails.

**Dependency checks (when needed)**: When prerequisites exist, maintain the list of accepted task IDs for the current revision in top-level `completed`, and list each task's direct prerequisites in `depends_on` (omit if none). Submit only ready tasks; tasks in the same batch cannot depend on each other. In the example below, the API contract is complete so backend and frontend run in parallel. The coordinator verifies completed receipts; the script only checks declared IDs. When an upstream deliverable changes, revoke stale completed IDs and affected downstream IDs, and give rework tasks new IDs referencing the original task. If no tasks are ready and nothing is in flight, inspect for missing dependencies or cycles, then re-decompose or clear blockers first.

**Permission & profile maintenance**: `--whitelist` inspects the live catalog read-only (including any local `agent_note` and model `profile`). When initializing a new whitelist or when the user asks to add/adjust models: (1) inspect live models and `efforts`/`default_effort` via `--whitelist`; (2) query public model benchmark leaderboards (such as Artificial Analysis, SWE-bench, Terminal-Bench, LMArena Code/WebDev Arena, or official eval cards) to gather objective strengths, scores, speed, and context facts for each candidate's `tier` and `note` (explicitly state if network lookup is unavailable or no public benchmark exists — do not invent figures or guess from names); (3) reflect the user's local quota/rate-limit constraints in `cost` and `agent.note`; (4) present the full recommended config and `note` draft with benchmark highlights for the user to review, adjust, and confirm. Run `--set-whitelist '<incremental JSON>'` only after explicit user authorization; it updates only the specified agents and fields while preserving all other model toggles and profiles. Substitute the user's confirmed scope into these formats:
- Exact model allowlist: `{"agent-a":{"enabled":true,"models":{"model-x":true}}}`. First-time enablement must turn on `enabled` and specify models; enabling an agent alone restores prior toggles without authorizing unknown models.
- Channel prefix allowlist: `{"agent-b":{"enabled":true,"prefixes":["provider/"],"models":{"provider/excluded":false}}}`. Non-empty `prefixes` restricts the agent to matching channels, automatically admitting new models in those channels while explicit `false` denials always win. Pass the full confirmed prefix list when changing prefixes, or `[]` to return to exact model allowlisting (verify prior model toggles first).
- Optional runtime notes & model profiles: `{"agent-a":{"note":"Reliable code sandbox","profiles":{"model-x":{"tier":"high","cost":"high","note":"Strong root-cause debugging"}}}}`. `tier` and `cost` accept `low`, `medium`, or `high`; profiles never auto-enable models. Pass `null` or `""` to clear a note or profile. Keep profile notes task-scoped and bidirectional (both strengths/limits and corrections when a model improves) rather than permanent blacklists from a single failed run.
- Disable an agent: `{"agent-a":{"enabled":false}}` (preserves its model settings and profiles; disabling all agents is allowed). Verify the returned state after every update.

For every batch (including advisors, audits, evidence gathering, and rework), pipe JSON with the following schema via stdin to `python3 "$SKILL_DIR/scripts/tasks.py" prepare`. For text-only, research, and read-only tasks, set `write` to `[]`, omit `interfaces` and `contracts`, and deliver directly in the worker's report. Shared dependencies may be glossaries, metric definitions, citation rules, or API contracts. Software example:
```json
{"completed":["contract_v1"],"contracts":{"profile":{"version":"v1","owner":"api","input":"GET /profile","output":"200 {user_id: string}","errors":"404 Not Found"}},"tasks":[
{"id":"api","depends_on":["contract_v1"],"role":"API Engineer","goal":"Implement profile endpoint","write":["src/api"],"context":"Reference src/types; authenticated users only","interfaces":["profile"],"accept":"API tests cover 200 and 404"},
{"id":"ui","depends_on":["contract_v1"],"role":"UI Engineer","goal":"Display user identifier","write":["src/ui"],"context":"Reuse existing layout","interfaces":["profile"],"accept":"Verify populated and empty states"}]}
```
All consumers reference the same contract covering fields, types, units, compatibility, and error semantics. Every cross-task interface must have a single owner; on breaking changes, pause affected tasks, bump the version, and notify all consumers. The script checks explicit path overlap within the batch; the coordinator additionally checks symlinks, in-flight tasks, and shared generated files. Resolve write conflicts by serializing or isolating in separate worktrees before integration.

`prepare` returns a map of task IDs to task packets. Use `prepare --task api` with the same full batch JSON to validate the entire batch and print only `api`'s packet. Verify exit code 0 and non-empty stdout, then pipe the exact packet via stdin to `worker-start --spec-file -`. Each worker receives only its own task and referenced contracts. Advisors and auditors must have `write: []`. Audit context includes diff pointers, baseline, and required checks. The script does not enforce OS filesystem permissions.

### Interruption & Recovery

Maintain task mappings, contract versions, baseline, and open items only in the current session. On recovery, check `run-current`, `worker-list`, and `worker-show` per Orca's official guide and treat Orca's live state as the source of truth. Silence is not failure — follow receipt `next` instructions and callbacks instead of polling in a loop. Clarify unknown state before re-dispatching; never duplicate dispatches. On service outage, rate limit, or quota error, preserve partial edits, confirm the latest attempt has ended, follow `references/recovery-and-cleanup.md` in Orca's `orchestration` skill, and reassign to another available authorized model within the same round. On conflicts, protect user changes first and coordinate centrally — never reset, force-stop, or wipe a workspace unilaterally.

### Review by Delivery Risk

Map each acceptance criterion to observable evidence. Choose the review level in [SKILL.md](SKILL.md) based on consequences, independently of task difficulty or team size. Escalate if the scope or risk grows. Honor any explicit user requirement for an independent review or a particular test.

- **Low risk** — The coordinator checks sources, output or the local diff, runs relevant checks, and reports the results and gaps. This completes routine read-only inspections even with several contributors. Skip the auditor dispatch and `tasks.py review`. Identify the result as a self-check.
- **Standard risk** — Dispatch one new read-only auditor after integration. Focus on acceptance criteria, changed behavior, key diffs and test evidence. Reproduce doubtful results. Prefer an authorized, adequately capable model with ample quota, such as a medium-tier OpenCode `huawei/` model when the live catalog and local profile support it.
- **High risk** — Use an authorized top-tier independent auditor. Inspect the full affected scope, integration, regressions, edge cases, permissions and data safety as applicable. Independently reproduce critical paths and failure modes in a safe environment. For parallel specialist reviews, have a lead auditor consolidate evidence, preserve blockers and settle disagreements by reproduction.

#### Independent Audit

For standard and high risk, set the gate after integration and before dispatch. Give the reviewer the original request, refinements, baseline, exact revision, acceptance criteria and required checks. Use real, distinct session IDs. Include everyone who produced, integrated or reworked the artifact or wrote tests in `developers`. The `reviewer` must be a fresh read-only session independent of all producers.

Bind `revision` to a fixed message ID or content digest for text, a version or file digest for documents, or a commit SHA plus a digest of any uncommitted and untracked changes for code. Check it before and after review. A changed revision invalidates the old verdict. Follow the correction rules below and never relabel an old report.

```json
{"kind":"general","revision":"actual-revision","developers":["worker-session-id"],"required":["Deliverable Review","Requirement Verification","Key Claims Fact-Check"]}
```

- Use `kind: "general"` with `Deliverable Review` and `Requirement Verification`. Add applicable checks for source support and recency, factual accuracy, translation fidelity, calculations, feasibility or design specifications.
- Use `kind: "code"` with `Code Review` and `Acceptance Testing`. Include relevant tests, builds and UI flows. For hybrid work use `general` and include both code checks too.
- Put acceptance-critical checks in `required` before dispatch. Separate platform-specific probes from checks that can run locally. Keep the scope fixed during review.

Pipe `{"gate": gateObj, "report": reportObj}` via stdin to `python3 "$SKILL_DIR/scripts/tasks.py" review`. The following incomplete report returns `unverified`.

```json
{"revision":"actual-revision","reviewer":"auditor-session-id","checks":{"Deliverable Review":{"status":"pass","evidence":"Listed inspected scope and conclusions"},"Requirement Verification":{"status":"blocked","evidence":"Missing source material"}},"findings":[]}
```

#### Evidence and Findings

Each required check records `status` and nonempty `evidence` such as actions, expected and actual results, exit codes or artifact pointers. The coordinator verifies the evidence and the scope of any exception.

| Status | Meaning for a required check |
|---|---|
| `pass` | The reviewer verified the expected behavior. |
| `fail` | A demonstrated defect or unmet criterion fails the review. |
| `blocked` | Evidence is unavailable. Missing checks, unknown statuses and missing evidence for `pass` or `na` also leave the review `unverified`. |
| `na` | An objective OS, hardware or read-only restriction prevents this specific probe. Record the concrete reason, affected scope and any substitute evidence. Disclose the limitation and residual risk at delivery. |

For example, `"Windows smoke test":{"status":"na","evidence":"Only macOS is available. Local tests passed. Windows launch remains untested."}` permits a qualified pass. Keep a mandatory user test or an unverified safety-critical requirement `blocked`. Never use `na` for a known failure or missing source material. If every required check is skipped, the review remains `unverified` unless a blocker makes it fail. The CLI returns documented exceptions in `limitations` keyed by check name. A skipped check must never be described as tested.

Only `required` check statuses affect the verdict. Keep extra results for context. Record any substantive blocker found by **any** check in `findings` with `severity` and `detail` covering location, evidence or reproduction steps, impact, responsible task and suggested fix.

- **P0** blocks for substantiated critical security or data loss risks.
- **P1** blocks for a reproducible in-scope functional defect or demonstrable violation of an explicit acceptance criterion.
- **P2/P3** cover minor improvements and suggestions. Style preferences, wording polish, subjective grading differences and unrelated legacy issues stay advisory. They cannot justify failing a required check by themselves.

#### Delivery and Corrections

A failed required check or P0/P1 takes precedence over missing evidence. For `unverified`, obtain the missing evidence and resubmit for the same revision. Resolve invalid reports, command errors or uncertain audit state before relying on a verdict. Deliver an independently audited revision only on `pass`. Disclose advisory findings and limitations.

After a completed standard review, the coordinator may close a small correction without another session when **all** of the following hold.

1. The entire delta is isolated and mechanically verifiable, such as a wording or line reference fix, or a local bug with a deterministic regression test. No P0, core logic change, new risk or expanded scope is involved.
2. All unaffected requirements have valid evidence. Identify the old and new revisions, inspect the complete delta, reproduce any original failure, and rerun the affected checks and relevant regressions against the new revision.
3. Record commands or inspection steps, results and any remaining limitations. Every blocker is resolved and no unexplained gaps remain. Report the original audit outcome and the coordinator's verification separately. Never submit the coordinator as the independent reviewer.

Otherwise, including high-risk rework, P0 fixes, core changes or uncertain impact, create a new gate and dispatch a fresh independent auditor. Preserve failing cases for regression tests. Limit automatic rework to two rounds, including coordinator corrections. If defects persist, present the issues and options. Environment blockers do not consume a round.

### Cross-Platform Worker Session Cleanup

Use `python3 -B "$SKILL_DIR/scripts/sessions.py"` to manage orchestration worker sessions across Codex (`.jsonl` and `state_*.sqlite`), OpenCode, Claude Code, Antigravity, and Orca's domain DB (`agent-session-domain.db`):

- **Scan & preview**: `python3 -B "$SKILL_DIR/scripts/sessions.py" scan [--agents ...] [--dispatches ctx_xxx]`. Resolves native provider IDs primarily via Orca dispatch lineage (`worker-show` → `agent-session-domain.db` `providerHandleChain`, `source: "lineage"`), with domain-DB first-prompt fallback (`source: "domain"`) for aged-out or offline sessions. Classifies each item as `ready`, `active`, or `unverified`.
- **Clean after confirmation**: Dry-run by default; pass `--execute` only after explicit user confirmation:
  - Clean finished CLI worker sessions: `python3 -B "$SKILL_DIR/scripts/sessions.py" clean --execute` (optional: `--dispatches` for the current run, `--archive` for Codex archiving, `--include-unverified` after human review of aged-out records).
  - Clean Orca history DB records: automatically skipped while Orca is running; after fully quitting Orca, run `python3 -B "$SKILL_DIR/scripts/sessions.py" clean --agents orca --execute` (creates a SQLite backup before atomic deletion).
