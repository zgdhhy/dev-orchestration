"""Offline tests for the executable orchestration engine (event-sourced DAG + policy-as-code)."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

SCRIPTS_DIR = Path(__file__).resolve().parent
ORCHD = str(SCRIPTS_DIR / "orchd.py")


def run_orchd(env, *args, input_text=None, expect_code=0):
    proc = subprocess.run(
        [sys.executable, "-B", ORCHD, *args],
        input=input_text,
        text=True,
        capture_output=True,
        env=env,
    )
    assert proc.returncode == expect_code, (
        f"args={args} rc={proc.returncode} expected={expect_code}\nstdout={proc.stdout}\nstderr={proc.stderr}"
    )
    return json.loads(proc.stdout) if proc.returncode == 0 else json.loads(proc.stderr)


def node(nid, role="worker", **extra):
    base = {
        "id": nid, "role": role, "difficulty": "medium",
        "goal": f"goal {nid}", "acceptance": f"acceptance {nid}", "evidence": ["test log"],
    }
    base.update(extra)
    return base


def report(reviewer, revision, status="pass", findings=None):
    return {
        "reviewer": reviewer, "revision": revision,
        "checks": {"Code Review": {"status": status, "evidence": "reviewed diff"},
                   "Acceptance Testing": {"status": status, "evidence": "tests run"}},
        "findings": findings or [],
    }


def test_engine():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        env = dict(os.environ, DEV_ORCHESTRATION_STATE_ROOT=str(root / "state"))
        env.pop("DEV_ORCHESTRATION_WORKER", None)
        env.pop("ORCA_GROUP_STATE_ROOT", None)

        # Spec validation is enforced at creation: missing evidence, read-only violations, cycles, unknown deps.
        bad_specs = [
            {"nodes": [{"id": "x", "role": "worker", "difficulty": "medium", "goal": "g", "acceptance": "a"}]},
            {"nodes": [node("a", role="auditor")]},
            {"nodes": [node("a", role="auditor", read_only=True, worktree="wt-1")]},
            {"nodes": [node("a"), node("b", depends_on=["missing"])]},
            {"nodes": [node("a", depends_on=["b"]), node("b", depends_on=["a"])]},
            {"nodes": []},
        ]
        for spec in bad_specs:
            out = run_orchd(env, "create", "--task-id", "bad", "--title", "bad", "--spec", "-",
                            input_text=json.dumps(spec), expect_code=1)
            assert out["ok"] is False

        # Happy path: worker -> auditor, dependency gating, review gates, delivery gate.
        spec = {"nodes": [
            node("a1", kind="code"),
            node("a2", role="auditor", read_only=True, worktree="current", kind="code", depends_on=["a1"]),
        ]}
        created = run_orchd(env, "create", "--task-id", "t1", "--title", "标准任务", "--spec", "-",
                            input_text=json.dumps(spec))
        assert created["task"]["status"] == "active"
        assert created["task"]["ready"] == ["a1"]
        assert created["task"]["policy_variant"] in ("A", "B")

        # Dispatch gating: dependencies not satisfied.
        out = run_orchd(env, "dispatch", "--task-id", "t1", "--node-id", "a2", "--worker", "w-aud",
                        expect_code=1)
        assert "dependencies" in out["error"]
        out = run_orchd(env, "dispatch", "--task-id", "t1", "--node-id", "a1", "--worker", "w1",
                        "--agent", "a", "--model", "m", "--effort", "medium")
        assert out["node"]["status"] == "running"
        run_orchd(env, "dispatch", "--task-id", "t1", "--node-id", "a1", "--worker", "w1", expect_code=1)

        out = run_orchd(env, "complete", "--task-id", "t1", "--node-id", "a1", "--revision", "r1",
                        "--summary", "done", "--evidence", "pytest 5/5")
        assert out["node"]["status"] == "submitted" and out["auto_passed"] is False

        # Review policy: independent reviewer, revision lock, P1 needs evidence+fix.
        out = run_orchd(env, "review", "--task-id", "t1", "--node-id", "a1", "--report", "-",
                        input_text=json.dumps(report("w1", "r1")), expect_code=1)
        assert "independent" in out["error"]
        out = run_orchd(env, "review", "--task-id", "t1", "--node-id", "a1", "--report", "-",
                        input_text=json.dumps(report("aud1", "wrong")), expect_code=1)
        assert "Revision" in out["error"] or "revision" in out["error"]
        p1_missing = report("aud1", "r1", status="pass", findings=[{"severity": "P1", "detail": "defect"}])
        out = run_orchd(env, "review", "--task-id", "t1", "--node-id", "a1", "--report", "-",
                        input_text=json.dumps(p1_missing), expect_code=1)
        assert "evidence" in out["error"] or "fix" in out["error"]
        out = run_orchd(env, "review", "--task-id", "t1", "--node-id", "a1", "--report", "-",
                        input_text=json.dumps(report("aud1", "r1")))
        assert out["verdict"] == "pass" and out["node"]["status"] == "passed"

        out = run_orchd(env, "dispatch", "--task-id", "t1", "--node-id", "a2", "--worker", "w-aud")
        assert out["node"]["status"] == "running"
        run_orchd(env, "complete", "--task-id", "t1", "--node-id", "a2", "--revision", "r2")
        out = run_orchd(env, "review", "--task-id", "t1", "--node-id", "a2", "--report", "-",
                        input_text=json.dumps(report("aud2", "r2")))
        assert out["node"]["status"] == "passed"
        delivered = run_orchd(env, "deliver", "--task-id", "t1", "--summary", "shipped")
        assert delivered["task"]["status"] == "delivered"
        run_orchd(env, "deliver", "--task-id", "t1", expect_code=1)
        run_orchd(env, "dispatch", "--task-id", "t1", "--node-id", "a1", "--worker", "w1", expect_code=1)

        # High-risk delivery requires a passed auditor node.
        high = {"nodes": [node("h1", kind="code")]}
        run_orchd(env, "create", "--task-id", "t-high", "--title", "高风险", "--risk", "high",
                  "--spec", "-", input_text=json.dumps(high))
        run_orchd(env, "dispatch", "--task-id", "t-high", "--node-id", "h1", "--worker", "w1")
        run_orchd(env, "complete", "--task-id", "t-high", "--node-id", "h1", "--revision", "r1")
        run_orchd(env, "review", "--task-id", "t-high", "--node-id", "h1", "--report", "-",
                  input_text=json.dumps(report("aud1", "r1")))
        out = run_orchd(env, "deliver", "--task-id", "t-high", expect_code=1)
        assert "auditor" in out["error"]

        # Stop-loss: two failed reviews escalate; resume reopens the node.
        run_orchd(env, "create", "--task-id", "t-rework", "--title", "返修", "--spec", "-",
                  input_text=json.dumps({"nodes": [node("w1", kind="code")]}))
        for attempt, rev in enumerate(("r1", "r2"), start=1):
            run_orchd(env, "dispatch", "--task-id", "t-rework", "--node-id", "w1", "--worker", "w1")
            run_orchd(env, "complete", "--task-id", "t-rework", "--node-id", "w1", "--revision", rev)
            out = run_orchd(env, "review", "--task-id", "t-rework", "--node-id", "w1", "--report", "-",
                            input_text=json.dumps(report("aud1", rev, status="pass",
                                                         findings=[{"severity": "P1", "detail": "defect",
                                                                    "evidence": "log", "fix": "patch"}])))
            assert out["verdict"] == "fail"
            if attempt == 1:
                assert out["node"]["status"] == "failed" and out["node"]["rework_rounds"] == 1
            else:
                assert out["node"]["status"] == "escalated" and out["task_status"] == "escalated"
        out = run_orchd(env, "dispatch", "--task-id", "t-rework", "--node-id", "w1", "--worker", "w1", expect_code=1)
        assert "escalated" in out["error"]
        resumed = run_orchd(env, "resume", "--task-id", "t-rework", "--reason", "user decision")
        assert resumed["task_status"] == "active" and resumed["resumed"] == ["w1"]

        # Block -> replan flag; replan adds node; reopen clears the flag.
        run_orchd(env, "create", "--task-id", "t-replan", "--title", "重规划", "--spec", "-",
                  input_text=json.dumps({"nodes": [node("b1")]}))
        run_orchd(env, "dispatch", "--task-id", "t-replan", "--node-id", "b1", "--worker", "w1")
        out = run_orchd(env, "block", "--task-id", "t-replan", "--node-id", "b1", "--reason", "契约冲突")
        assert out["replan_needed"] is True
        replan = run_orchd(env, "replan", "--task-id", "t-replan", "--spec", "-",
                           input_text=json.dumps({"added": [node("b2", depends_on=["b1"])], "reason": "new dependency"}))
        assert replan["version"] == 2
        assert [n["id"] for n in replan["task"]["nodes"]] == ["b1", "b2"]
        run_orchd(env, "reopen", "--task-id", "t-replan", "--node-id", "b1")
        status = run_orchd(env, "status", "--task-id", "t-replan")
        assert status["task"]["replan_needed"] is False

        # Low-risk completion auto-passes as coordinator self-check.
        run_orchd(env, "create", "--task-id", "t-low", "--title", "低风险", "--risk", "low", "--spec", "-",
                  input_text=json.dumps({"nodes": [node("l1", kind="general")]}))
        run_orchd(env, "dispatch", "--task-id", "t-low", "--node-id", "l1", "--worker", "w1")
        out = run_orchd(env, "complete", "--task-id", "t-low", "--node-id", "l1", "--revision", "r1")
        assert out["auto_passed"] is True and out["node"]["status"] == "passed"
        assert run_orchd(env, "deliver", "--task-id", "t-low")["task"]["status"] == "delivered"

        # Crash recovery rebuilds state from events and reports resumable running nodes.
        run_orchd(env, "create", "--task-id", "t-crash", "--title", "恢复", "--spec", "-",
                  input_text=json.dumps({"nodes": [node("c1")]}))
        run_orchd(env, "dispatch", "--task-id", "t-crash", "--node-id", "c1", "--worker", "w1")
        rec = run_orchd(env, "recover", "--task-id", "t-crash")
        assert rec["recovered"][0]["resumable"][0]["id"] == "c1"
        assert rec["recovered"][0]["resumable"][0]["status"] == "running"
        events = run_orchd(env, "events", "--task-id", "t-crash")
        assert [e["type"] for e in events["events"]] == ["task.created", "node.dispatched"]

        # Listing tasks and recursion guard.
        listing = run_orchd(env, "status")
        assert {"t1", "t-high", "t-rework", "t-replan", "t-low", "t-crash"} <= {t["task_id"] for t in listing["tasks"]}
        worker_env = dict(env, DEV_ORCHESTRATION_WORKER="1")
        run_orchd(worker_env, "status", expect_code=1)


if __name__ == "__main__":
    test_engine()
    print("orchestration engine OK")
