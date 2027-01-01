# Executable Engine, Policy-as-Code & Self-Evolution

Three structural upgrades over the prompt-only workflow: an event-sourced orchestration engine (`orchd.py`), enforced policy gates, and a ledger-driven self-evolution loop (`evolve.py`). The existing scripts (`plan.py`, `group_chat.py`, `tasks.py`, `ledger.py`) remain the tool layer.

## 1. Executable Orchestration Engine (`orchd.py`)

State lives in SQLite at `~/.local/state/dev-orchestration/engine.db` (override with `--db` or `DEV_ORCHESTRATION_STATE_ROOT`). Every command appends events and rebuilds state by replay — there is no separate mutable state to drift, and `recover` can always reconstruct everything after a crash.

```bash
# Create a task DAG from a JSON spec (or '-' for stdin)
python3 -B "$SKILL_DIR/scripts/orchd.py" create --task-id auth-v2 --title "鉴权改造" --risk standard --spec ./nodes.json
# List dispatchable nodes (deps satisfied, not escalated)
python3 -B "$SKILL_DIR/scripts/orchd.py" next --task-id auth-v2
# Dispatch a node (policy validated)
python3 -B "$SKILL_DIR/scripts/orchd.py" dispatch --task-id auth-v2 --node-id w1 --worker orca_session_id:xxx --agent opencode --model actual-model --effort medium
# Record completion with the locked revision
python3 -B "$SKILL_DIR/scripts/orchd.py" complete --task-id auth-v2 --node-id w1 --revision rev-123 --evidence "pytest 12/12"
# Record an independent audit verdict (tasks.review rules enforced)
python3 -B "$SKILL_DIR/scripts/orchd.py" review --task-id auth-v2 --node-id w1 --report ./review.json
# Block / replan / resume / deliver
python3 -B "$SKILL_DIR/scripts/orchd.py" block --task-id auth-v2 --node-id w1 --reason "契约冲突"
python3 -B "$SKILL_DIR/scripts/orchd.py" replan --task-id auth-v2 --spec ./replan.json
python3 -B "$SKILL_DIR/scripts/orchd.py" resume --task-id auth-v2 --reason "user decision"
python3 -B "$SKILL_DIR/scripts/orchd.py" deliver --task-id auth-v2 --summary "已交付"
# Crash recovery: rebuild state from events and list resumable nodes
python3 -B "$SKILL_DIR/scripts/orchd.py" recover [--task-id auth-v2]
```

Node spec fields: `id`, `role` (`advisor|coordinator|worker|auditor`), `difficulty`, `goal`, `acceptance`, `evidence` (required), `depends_on`, `kind` (`code|general`), `required_checks`, `read_only`, `worktree`, `developers`.

Node lifecycle: `pending → running → submitted → passed`, with `failed` (review fail, rework rounds +1), `escalated` (stop-loss after 2 failed reviews), `blocked`, `skipped`, `cancelled`. Low-risk tasks auto-pass completion as a coordinator self-check.

## 2. Policy-as-Code (Enforced Gates)

Rules are enforced by the engine, not left to model compliance:
- **Spec validation at creation and dispatch**: required goal/acceptance/evidence; read-only roles (`advisor`, `auditor`) must set `read_only: true` and use the current workspace; dependency graph must be acyclic with known ids; core checks must be present.
- **Dispatch gating**: dependencies must be passed/skipped/cancelled; escalated tasks and exhausted rework rounds are refused; delivered tasks are read-only.
- **Review gating**: reviewer must differ from the worker/developers; report revision must equal the node's locked revision; `P0`/`P1` findings must include `evidence` and `fix`; verdict mapping `pass → passed`, `fail → failed` (+rework round, escalate at 2), `unverified → submitted`.
- **Delivery gating**: every node must be passed/skipped/cancelled; high-risk tasks require at least one passed `auditor` node.
- **Anti-recursion**: `DEV_ORCHESTRATION_WORKER=1` refuses engine commands.

## 3. Self-Evolution Loop (`evolve.py`)

Reads the local outcome ledger and writes a routing policy at `~/.local/state/dev-orchestration/policy.json`:

```bash
python3 -B "$SKILL_DIR/scripts/evolve.py" learn [--apply] [--min-samples N]   # derive policy (dry-run by default)
python3 -B "$SKILL_DIR/scripts/evolve.py" compare                              # A/B variant metrics from ledger
python3 -B "$SKILL_DIR/scripts/evolve.py" promote [--threshold 0.05]           # promote winning variant, stop A/B
python3 -B "$SKILL_DIR/scripts/evolve.py" benchmark                            # run evals and record rule version
python3 -B "$SKILL_DIR/scripts/evolve.py" failures                             # mine failure modes and suggestions
```

- `learn --apply` picks the best-scoring model per difficulty (`audit_pass_rate - 0.25*avg_rework - 0.2*escalation_rate`) and raises the recommended effort one level when average rework > 1.0 or audit pass rate < 0.7.
- `plan.py --assign` reads `policy.json`: `recommended_effort` follows `effort_by_difficulty`, and `recommended_model` surfaces the learned best model.
- `orchd.py create` records the deterministic A/B `policy_variant` when `policy.json` has `"ab_test": true`; ledger records may carry `policy_variant`, `rule_version`, and `failure_mode`.
- `benchmark` appends results to `benchmarks.jsonl` with the `SKILL.md` rule hash so rule changes can be compared.

## Integration Notes

- Ledger records may include optional `policy_variant`, `rule_version`, and `failure_mode` fields.
- Keep using `group_chat.py` for the Project Group Chat UI and `tasks.py revision` for audit locking; `orchd.py` is the deterministic scheduler/state machine around them.
- Tests: `python3 -B skills/dev-orchestration/scripts/test_orchd.py` (`orchestration engine OK`) and `test_evolve.py` (`self-evolution OK`).
