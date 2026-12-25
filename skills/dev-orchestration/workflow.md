## Operations Runbook (Orca)

Keep the working directory fixed and treat Orca's live state (`run-current`, `worker-list`, `worker-show`, `inbox`) as the source of truth. Aside from `~/.config/dev-orchestration/whitelist.json`, this skill stores no persistent state files (any Project Group Chat HTML visuals live strictly in `ORCA_CHAT_SCRATCH_DIR` per [group-chat.md](group-chat.md)).

### 1. Plan & Dispatch (`plan.py` + Orca Native)

Inspect authorized candidates with `python3 "$SKILL_DIR/scripts/plan.py" --list`, then validate each dispatch batch (initial, advisor, escalation, or audit) with `--assign '<JSON>'`. `--assign` queries only the agents referenced in that batch to avoid redundant full catalog scans. Never hand-assemble `--agent/--model/--effort` flags or fall back to an unknown default.

```bash
python3 "$SKILL_DIR/scripts/plan.py" --assign '[{"role":"API Engineer","difficulty":"medium","agent":"actual-agent","model":"actual-model","effort":"medium"}]'
```

Each entry requires `role`, `difficulty` (`low|medium|high|extreme`), `agent`, `model`, and explicit `effort` (or `null` only when the model exposes no `efforts`); `domain` and extra notes are optional. Review any soft `warnings`, and re-evaluate `difficulty` before downstream or escalation dispatches. Dry-runs stop after validating assignments and plan.

For real dispatches, launch workers directly via Orca's official `orchestration` guide (`worker-start` using each returned `args` item and `--spec-file <path>` for multiline specs). Write outcome-driven specs covering: **goal**, **workspace/read-only scope**, **lightweight shared contracts** (only what consumers must agree on — no rigid schema required), **acceptance criteria**, and **required verification evidence**. Advisors and auditors must be instructed as read-only.

### 2. Worktree Isolation, Integration & Rework (`send` First)

- **Workspace selection**: Use `--worktree current` for read-only tasks or a single active code-writing track. Default to isolated `--worktree new-child --name <short-name>` when running **2+ parallel code-writing workers**, so workers can explore and edit autonomously without brittle pre-declared file lists.
- **Integration**: Once parallel child worktrees settle, integrate branches back into the main workspace in dependency order and run combined verification. Resolve trivial conflicts directly; delegate complex cross-module conflicts or integration failures to a capable worker. Never overwrite or reset user changes unilaterally.
- **Rework & recovery**: Prefer Orca's native `send` to resume the original worker for localized fixes, missing tests, or missing evidence (preserving its full context). Escalate `effort` or spawn a higher-tier worker only when the original model shows capability/instruction gaps, persistent outages/rate limits, or fails to fix the issue after one round (still capped at 2 automatic rework rounds). Follow Orca's `references/recovery-and-cleanup.md` on unknown/lost worker states; never duplicate dispatches blindly.

### 3. Whitelist & Profile Maintenance

Use `plan.py --whitelist` to inspect live models and profiles read-only. When initializing or updating: (1) inspect live catalog; (2) check public benchmark leaderboards (explicitly note if unavailable — never guess from names); (3) reflect user quota/cost constraints; (4) get explicit confirmation before running `plan.py --set-whitelist '<incremental JSON>'`:
- Exact allowlist: `{"agent-a":{"enabled":true,"models":{"model-x":true}}}`
- Channel prefix allowlist: `{"agent-b":{"enabled":true,"prefixes":["provider/"],"models":{"provider/excluded":false}}}` (non-empty `prefixes` restricts the agent to matching channels; explicit `false` always wins; pass `[]` to return to exact mode)
- Notes & profiles: `{"agent-a":{"note":"Reliable sandbox","profiles":{"model-x":{"tier":"high","cost":"high","note":"Strong root-cause debugging"}}}}` (`tier`/`cost`: `low|medium|high`; `null`/`""` clears)
- Disable agent: `{"agent-a":{"enabled":false}}` (preserves saved toggles and profiles)

### 4. Risk-Based Review & Deterministic Revision (`tasks.py`)

Select review level by delivery risk from [SKILL.md](SKILL.md):
- **Low risk**: Coordinator checks criteria against diffs/outputs/tests and reports results as a self-check. Skip auditor dispatch and `tasks.py review`.
- **Standard / High risk**: Lock the exact version before dispatching a fresh read-only auditor using `python3 "$SKILL_DIR/scripts/tasks.py" revision [--cwd DIR] [--paths ...]` (outputs Git `HEAD` plus a deterministic digest of staged/unstaged/untracked changes, or a file-set digest for non-Git targets). Re-run `revision` after review; any change invalidates the verdict.

Provide the auditor with the request, refinements, locked `revision`, acceptance criteria, and `required` checks (`code`: must include `Code Review`, `Acceptance Testing`; `general`: must include `Deliverable Review`, `Requirement Verification`; hybrid uses `general` + both code checks). Pipe `{"gate": gateObj, "report": reportObj}` to `python3 "$SKILL_DIR/scripts/tasks.py" review`:

```json
{"kind":"general","revision":"actual-revision","developers":["worker-session-id"],"required":["Deliverable Review","Requirement Verification","Key Claims Fact-Check"]}
```

```json
{"revision":"actual-revision","reviewer":"auditor-session-id","checks":{"Deliverable Review":{"status":"pass","evidence":"Listed inspected scope and conclusions"},"Requirement Verification":{"status":"blocked","evidence":"Missing source material"}},"findings":[]}
```

- **Check statuses**: `pass` (verified), `fail` (demonstrated defect/unmet criterion), `blocked` (missing evidence -> `unverified`), `na` (objective OS/hardware/read-only restriction; must explain reason, scope, and substitute evidence; returned in `limitations` and disclosed at delivery; skipping every required check stays `unverified`).
- **Findings**: Any check may report `findings` (`severity`: `P0`–`P3`, `detail` with location, reproduction/evidence, impact, suggested fix). Only `P0`/`P1` or a `fail` required check fail the review.
- **Coordinator-closed small correction**: After a completed standard review, the coordinator may close an isolated, mechanically verifiable fix (no `P0`, core logic change, or scope growth) by verifying the old/new `revision` delta, reproducing the original failure, rerunning affected checks/regressions, and reporting the original audit and coordinator verification separately. All high-risk, `P0`, core, or uncertain rework requires a fresh independent audit.

### 5. Cross-Platform Worker Session Cleanup (`sessions.py`)

- Preview: `python3 -B "$SKILL_DIR/scripts/sessions.py" scan [--agents ...] [--dispatches ctx_xxx]` (maps native sessions via Orca lineage + domain DB; never touches normal chats or active sessions).
- Execute only after confirmation: `clean --execute` (supports `--dispatches`, `--archive` for Codex, `--include-unverified`). For Orca history DB cleanup, fully quit Orca first and run `clean --agents orca --execute` (creates a SQLite backup first).
