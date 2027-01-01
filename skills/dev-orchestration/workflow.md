## Operations Runbook (Orca)

Keep the working directory fixed; treat Orca's live state (`run-current`, `worker-list`, `worker-show`, `inbox`) as source of truth. Only `~/.config/dev-orchestration/whitelist.json` and the append-only outcome ledger `~/.local/state/dev-orchestration/ledger.jsonl` persist long-term; single-task Project Group Chat event streams (including `handoff/` artifacts) stay out-of-tree under `~/.local/state/dev-orchestration/groups/<workspace-hash>/` per [group-chat.md](group-chat.md) so `git status` and `tasks.py revision` remain clean.

### 1. Plan & Dispatch (`plan.py` + Orca Native)

Inspect candidates via `python3 "$SKILL_DIR/scripts/plan.py" --list`, then validate every dispatch batch with `--assign '<JSON>'` (queries only referenced agents). Never hand-assemble `--agent/--model/--effort` flags or fall back to unknown defaults.

```bash
python3 "$SKILL_DIR/scripts/plan.py" --assign '[{"role":"API Engineer","difficulty":"medium","agent":"actual-agent","model":"actual-model","effort":"medium"}]'
```

Required fields: `role`, `difficulty` (`low|medium|high|extreme`), `agent`, `model`, explicit `effort` (`null` only when `efforts` is empty); `domain`/notes optional. Review soft `warnings` and re-evaluate `difficulty` before downstream or escalation dispatches. Dry-runs stop here.

For real dispatches, launch via Orca's `orchestration` guide (`worker-start` using returned `args`, `--spec-file <path>` for multiline specs). Register each launched collaborator in the Project Group (`group_chat.py member --dispatch-id <ctx_...> --worktree <name> --duty "<one-line responsibility>"`) and guide them to post **outsider-readable, Markdown-formatted** updates matching the group's language at the 4 triggers via `dev-orchestration-group` MCP or `group_chat.py say` (keeping commit hashes/commands in collapsible `evidence`, reusing their assigned group nickname without passing `--name` on status updates, and pausing immediately to reply when receiving `[老板紧急点名 - 请立即插队回复]`). Write outcome-driven specs: **goal**, **workspace/read-only scope**, **lightweight shared contracts**, **acceptance criteria**, **required evidence**, and a **handoff artifact** requirement — the worker writes progress via `python3 -B "$SKILL_DIR/scripts/group_chat.py" handoff --member <id> --done ... --next ... --blockers ... --key-files ... --tests ...` at each milestone (stored under `<group_dir>/handoff/`). Advisors and auditors must stay read-only. For blocking user decisions, link `group_chat.py decision --gate-id <gate_id>` with `orca orchestration gate-create`. Optional soft budgets (max dispatches / max rework rounds) belong in the Task Brief; when exceeded, pause and confirm with the user.

### 2. Worktree Isolation, Integration & Rework (`send` First)

- **Workspace**: `--worktree current` for read-only or single code-writing track; isolated `--worktree new-child --name <short-name>` for **2+ parallel code-writing workers**.
- **Integration**: Merge settled child branches in dependency order and run combined verification. Resolve trivial conflicts directly; delegate complex conflicts/failures. Never overwrite or reset user changes unilaterally.
- **Rework & recovery**: Prefer Orca `send` to resume the original worker (preserving context). Before resuming, swapping workers, or recovering a lost session, read the handoff artifact (`group_chat.py handoff --member <id> --show`) so progress survives session death or compaction. Escalate `effort` or spawn a higher-tier worker only for capability/instruction gaps, persistent outages/rate limits, or a failed first rework (cap: 2 automatic rounds). **Stop-loss**: when the second automatic rework round still fails, do not auto-loop again — escalate to an Advisor or post a Decision Card. Re-plan triggers (blocker, new dependency, revision change, second failed rework, Boss scope directive) are defined in [SKILL.md](SKILL.md#dynamic-re-planning--stop-loss). On unknown/lost states, follow Orca's `references/recovery-and-cleanup.md`; never duplicate dispatches blindly.

### 3. Whitelist & Profile Maintenance

Inspect read-only via `plan.py --whitelist`. Before changing: (1) check live catalog; (2) check public benchmarks (state if unavailable — never guess from names); (3) check local outcome evidence via `python3 -B "$SKILL_DIR/scripts/ledger.py" report` (rework rounds, audit pass rate, P0/P1 counts per agent/model/difficulty); (4) match quota/cost limits; (5) get user confirmation before `plan.py --set-whitelist '<incremental JSON>'` (full semantics: [INSTALL.md §5](../../INSTALL.md#5-本机白名单)).

- Exact: `{"agent-a":{"enabled":true,"models":{"model-x":true}}}`
- Prefix channel: `{"agent-b":{"enabled":true,"prefixes":["provider/"],"models":{"provider/excluded":false}}}` (explicit `false` wins; `[]` returns to exact mode)
- Profiles: `{"agent-a":{"note":"...","profiles":{"model-x":{"tier":"high","cost":"high","note":"..."}}}}` (`low|medium|high`; `null`/`""` clears)
- Disable: `{"agent-a":{"enabled":false}}` (keeps saved toggles/profiles)

### 4. Risk-Based Review & Deterministic Revision (`tasks.py`)

Match review depth to [SKILL.md](SKILL.md) delivery risk:
- **Low**: Coordinator self-checks criteria against diffs/outputs/tests; skip auditor and `tasks.py review`.
- **Standard / High**: Lock exact version via `python3 "$SKILL_DIR/scripts/tasks.py" revision [--cwd DIR] [--paths ...]` before dispatching a fresh read-only auditor; re-run `revision` after review (any delta invalidates the verdict).

Give the auditor the request, refinements, locked `revision`, acceptance criteria, and `required` checks (`code`: `Code Review`, `Acceptance Testing`; `general`: `Deliverable Review`, `Requirement Verification`; hybrid uses `general` + both code checks). Pipe `{"gate": gateObj, "report": reportObj}` to `python3 "$SKILL_DIR/scripts/tasks.py" review`:

```json
{"kind":"general","revision":"actual-revision","developers":["worker-session-id"],"required":["Deliverable Review","Requirement Verification","Key Claims Fact-Check"]}
```

```json
{"revision":"actual-revision","reviewer":"auditor-session-id","reviewer_session_id":"orca_session_id:actual","checks":{"Deliverable Review":{"status":"pass","evidence":"Listed inspected scope and conclusions"},"Requirement Verification":{"status":"blocked","evidence":"Missing source material"}},"findings":[]}
```

- **Statuses**: `pass` (verified), `fail` (reproduced defect/violation), `blocked` (missing evidence -> `unverified`), `na` (objective restriction with reason/scope/substitute evidence; disclosed in `limitations`; all `na` -> `unverified`). User-mandated tests and safety-critical items still require empirical evidence.
- **Findings**: `P0`–`P3` with location, reproduction/evidence, impact, fix. Only `P0`/`P1` or a `fail` required check blocks; extra checks, style nits, and unrelated legacy issues never block (still report P0/P1 found by extra checks separately). **Blocking `P0`/`P1` findings must include non-empty `evidence` and `fix` fields** — `tasks.py review` rejects incomplete blocking findings. `reviewer_session_id` is optional but, when present, must be a trimmed non-empty string so the fresh read-only auditor can be traced.
- **Coordinator-closed small fix**: After a completed standard review, coordinator may close an isolated, mechanically verifiable fix (no `P0`, core logic change, or scope growth) by checking old/new `revision` delta, reproducing the original failure, rerunning checks/regressions, and reporting audit vs. coordinator verification separately. High-risk, `P0`, core, or uncertain rework needs a fresh audit.

### 5. Targeted Disband & Cross-Platform Worker Session Cleanup (`sessions.py`)

- **On `解散群聊`**: Run `python3 -B "$SKILL_DIR/scripts/group_chat.py" disband` (add `--clear` after optional HTML/Markdown export) to obtain the exact `dispatches` and `worktrees` recorded for the task, then confirm before executing `sessions.py clean --dispatches <ids> --execute` and `orca worktree rm <wt>`.
- **Full cross-platform scan**: `python3 -B "$SKILL_DIR/scripts/sessions.py" scan [--agents ...] [--dispatches ctx_xxx]` (maps native sessions via Orca lineage + domain DB; skips normal/active chats).
- **Execute only after confirmation**: `clean --execute` (`--dispatches`, `--archive` for Codex, `--include-unverified`). For Orca DB cleanup, fully quit Orca first and run `clean --agents orca --execute` (creates SQLite backup first).

### 6. Closeout Ledger & Evals (`ledger.py`, `evals/`)

- **Record outcomes**: At delivery closeout, append one ledger record per dispatched collaborator (pipe JSON on stdin or pass `--json`):

```bash
python3 -B "$SKILL_DIR/scripts/ledger.py" record --json '{"task":"auth-v2","role":"worker","difficulty":"medium","agent":"opencode","model":"actual-model","effort":"medium","rework_rounds":1,"audit_verdict":"pass","p0_p1_count":0,"escalated":false}'
python3 -B "$SKILL_DIR/scripts/ledger.py" report
```

- **Use as evidence**: Cite `ledger.py report` when proposing whitelist profile updates; never edit profiles automatically from a single failure.
- **Behavioral evals**: `python3 -B evals/run_evals.py` runs offline orchestration-decision evals (review gate, ledger aggregation, doc contracts) from the repo root and prints `orchestration evals OK`. Add a scenario to `evals/scenarios.json` whenever a rule changes.
