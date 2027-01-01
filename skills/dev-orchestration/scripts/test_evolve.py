"""Offline tests for the self-evolution loop: policy learning, A/B compare/promote, benchmarks, failure mining."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

SCRIPTS_DIR = Path(__file__).resolve().parent
EVOLVE = str(SCRIPTS_DIR / "evolve.py")
LEDGER = str(SCRIPTS_DIR / "ledger.py")
ORCHD = str(SCRIPTS_DIR / "orchd.py")


def run_script(env, script, *args, input_text=None, expect_code=0):
    proc = subprocess.run([sys.executable, "-B", script, *args], input=input_text, text=True,
                          capture_output=True, env=env)
    assert proc.returncode == expect_code, (
        f"args={args} rc={proc.returncode} expected={expect_code}\nstdout={proc.stdout}\nstderr={proc.stderr}"
    )
    return json.loads(proc.stdout) if proc.returncode == 0 else json.loads(proc.stderr)


def record(env, **fields):
    base = {"task": "t", "role": "worker", "difficulty": "medium", "agent": "a", "model": "good",
            "effort": "medium", "rework_rounds": 0, "audit_verdict": "pass", "p0_p1_count": 0, "escalated": False}
    base.update(fields)
    return run_script(env, LEDGER, "record", "--json", json.dumps(base))


def test_evolve():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        env = dict(os.environ, DEV_ORCHESTRATION_STATE_ROOT=str(root / "state"))
        env.pop("ORCA_GROUP_STATE_ROOT", None)
        env.pop("DEV_ORCHESTRATION_WORKER", None)

        for _ in range(5):
            record(env, model="good", policy_variant="A")
        record(env, model="bad", rework_rounds=2, audit_verdict="fail", p0_p1_count=1,
               escalated=True, policy_variant="B", failure_mode="contract_conflict")
        for _ in range(2):
            record(env, difficulty="high", model="good", rework_rounds=2, audit_verdict="fail",
                   escalated=True, policy_variant="B", failure_mode="environment_blocked")

        # learn dry-run proposes policy without writing; --apply persists it.
        proposal = run_script(env, EVOLVE, "learn")
        assert proposal["applied"] is False
        assert not (root / "state" / "policy.json").exists()
        policy = proposal["policy"]
        assert policy["effort_by_difficulty"] == {"low": "low", "medium": "medium", "high": "xhigh", "extreme": "xhigh"}
        assert policy["models"]["medium"]["model"] == "good"
        assert policy["models"]["medium"]["dispatches"] == 5
        applied = run_script(env, EVOLVE, "learn", "--apply")
        assert applied["applied"] is True
        assert (root / "state" / "policy.json").is_file()
        assert applied["policy"]["version"] == policy["version"] == 1

        # A/B comparison and promotion (B is worse here, so A stays active).
        cmp = run_script(env, EVOLVE, "compare")["variants"]
        assert cmp["A"]["dispatches"] == 5 and cmp["A"]["audit_pass_rate"] == 1.0
        assert cmp["B"]["dispatches"] == 3 and cmp["B"]["audit_pass_rate"] == 0.0
        promo = run_script(env, EVOLVE, "promote")
        assert promo["promoted"] is False and promo["active_variant"] == "A"
        stored = json.loads((root / "state" / "policy.json").read_text(encoding="utf-8"))
        assert stored["active_variant"] == "A" and stored["ab_test"] is False

        # Failure mining surfaces per-model and per-mode evidence.
        failures = run_script(env, EVOLVE, "failures")
        assert failures["failure_modes"]["contract_conflict"] == 1
        assert failures["failure_modes"]["environment_blocked"] == 2
        assert any("a/bad" in s for s in failures["suggestions"])

        # Benchmark runs the offline eval suite and records the rule version.
        bench = run_script(env, EVOLVE, "benchmark")
        assert bench["ok"] is True
        lines = (root / "state" / "benchmarks.jsonl").read_text(encoding="utf-8").strip().splitlines()
        assert json.loads(lines[-1])["rule_version"] == bench["record"]["rule_version"]

        # Engine picks the deterministic A/B variant when ab_test is enabled.
        stored["ab_test"] = True
        stored["active_variant"] = "A"
        (root / "state" / "policy.json").write_text(json.dumps(stored), encoding="utf-8")
        spec = {"nodes": [{"id": "n1", "role": "worker", "difficulty": "low", "goal": "g",
                           "acceptance": "a", "evidence": ["e"]}]}
        for task_id in ("task-one", "task-two", "task-three"):
            created = run_script(env, ORCHD, "create", "--task-id", task_id, "--title", task_id,
                                 "--spec", "-", input_text=json.dumps(spec))
            bucket = int(hashlib.sha1(task_id.encode("utf-8")).hexdigest(), 16) % 2
            assert created["task"]["policy_variant"] == ("A" if bucket == 0 else "B")

    # Promotion when B clearly beats A.
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        env = dict(os.environ, DEV_ORCHESTRATION_STATE_ROOT=str(root / "state"))
        env.pop("ORCA_GROUP_STATE_ROOT", None)
        env.pop("DEV_ORCHESTRATION_WORKER", None)
        record(env, model="m", audit_verdict="fail", rework_rounds=2, escalated=True, policy_variant="A")
        record(env, model="m", audit_verdict="pass", rework_rounds=0, escalated=False, policy_variant="B")
        record(env, model="m", audit_verdict="pass", rework_rounds=0, escalated=False, policy_variant="B")
        promo = run_script(env, EVOLVE, "promote", "--threshold", "0.05", "--min-samples", "1")
        assert promo["promoted"] is True and promo["active_variant"] == "B"
        stored = json.loads((root / "state" / "policy.json").read_text(encoding="utf-8"))
        assert stored["active_variant"] == "B" and stored["ab_test"] is False


if __name__ == "__main__":
    test_evolve()
    print("self-evolution OK")
