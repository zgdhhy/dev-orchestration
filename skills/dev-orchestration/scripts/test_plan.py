"""Offline integration test for pure-Orca plan.py. Never invokes real models."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


MOCK_ORCA = """#!""" + sys.executable + """
import json, os, sys
from pathlib import Path

args = sys.argv[1:]
state_file = Path(os.environ["MOCK_STATE"])
state = json.loads(state_file.read_text(encoding="utf-8"))

if args[:2] == ["orchestration", "run-current"]:
    if state.get("bad_session"):
        print(json.dumps({"ok": False}))
        sys.exit(1)
    print(json.dumps({"ok": True, "result": {"runId": None}}))
    sys.exit(0)

if args[:2] == ["agent", "installed"]:
    print(json.dumps({"ok": True, "result": {"agents": state["installed"]}}))
    sys.exit(0)

if args[:2] == ["agent", "models"]:
    agent = args[args.index("--agent") + 1]
    log_path = os.environ.get("MOCK_MODELS_LOG")
    if log_path:
        with open(log_path, "a", encoding="utf-8") as fh:
            fh.write(agent + "\\n")
    entry = state["models"][agent]
    if entry.get("unsupported"):
        print(json.dumps({"ok": False, "error": {"code": "capability_unsupported", "message": f"Agent {agent} does not support --model at launch."}}))
        sys.exit(1)
    if entry.get("error"):
        print(json.dumps({"ok": False, "error": {"code": "runtime_error", "message": entry["error"]}}))
        sys.exit(1)
    print(json.dumps({"ok": True, "result": {"models": entry["models"]}}))
    sys.exit(0)

sys.exit(2)
"""


def test_plan():
    script = Path(__file__).resolve().with_name("plan.py")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        mock_cli = root / "mock-orca"
        mock_cli.write_text(MOCK_ORCA, encoding="utf-8")
        mock_cli.chmod(0o700)

        state_file = root / "state.json"
        state = {
            "installed": [
                {"id": "codex", "name": "Codex"},
                {"id": "opencode", "name": "OpenCode"},
                {"id": "opencode2", "name": "OpenCode 2"},
                {"id": "claude", "name": "Claude Code"},
                {"id": "new-agent", "name": "New Agent"},
                {"id": "broken", "name": "Broken Agent"},
            ],
            "models": {
                "codex": {
                    "models": [
                        {
                            "id": "gpt-6.3-astra",
                            "label": "GPT-6.3-Astra",
                            "description": "Latest flagship",
                            "isDefault": True,
                            "defaultEffort": "medium",
                            "efforts": [{"value": "low"}, {"value": "medium"}, {"value": "high"}, {"value": "max"}],
                        }
                    ]
                },
                "opencode": {
                    "models": [
                        {"id": "deepseek/deepseek-v4-pro", "efforts": []},
                        {"id": "huawei/DeepSeek-V4-Pro", "efforts": []},
                    ]
                },
                "opencode2": {"unsupported": True},
                "claude": {
                    "models": [
                        {"id": "claude-opus-5-5", "isDefault": True, "efforts": [{"value": "medium"}, {"value": "high"}]}
                    ]
                },
                "new-agent": {
                    "models": [
                        {"id": "nova-latest", "efforts": [{"value": "high"}]}
                    ]
                },
                "broken": {"error": "temporarily unavailable"},
            },
        }
        state_file.write_text(json.dumps(state), encoding="utf-8")

        models_log = root / "models_calls.log"
        env = dict(
            HOME=tmp,
            PATH=os.environ.get("PATH", ""),
            ORCA_CLI_COMMAND=str(mock_cli),
            MOCK_STATE=str(state_file),
            MOCK_MODELS_LOG=str(models_log),
            LANG="C.UTF-8",
        )

        def call(*args, fail=False):
            proc = subprocess.run(
                [sys.executable, "-B", str(script), *args],
                cwd=tmp,
                env=env,
                text=True,
                capture_output=True,
            )
            assert bool(proc.returncode) == fail, f"args={args}\nstdout={proc.stdout}\nstderr={proc.stderr}"
            return proc.stdout

        wl_file = root / ".config" / "dev-orchestration" / "whitelist.json"

        def update(patch, fail=False):
            out = call("--set-whitelist", json.dumps(patch), fail=fail)
            if not fail:
                return json.loads(out)["agents"]

        def save_state():
            state_file.write_text(json.dumps(state), encoding="utf-8")

        # Discovery is read-only and cold starts fail closed.
        agents = json.loads(call("--whitelist"))["agents"]
        assert set(agents) == set(state["models"])
        assert not any(a["enabled"] or a["dispatchable"] for a in agents.values())
        assert agents["codex"]["models"][0]["is_default"] is True
        assert agents["codex"]["models"][0]["efforts"] == ["low", "medium", "high", "max"]
        assert agents["opencode2"]["model_selection"] == "default_only"
        assert agents["broken"]["model_selection"] == "unavailable"
        call("--list", fail=True)
        assert not wl_file.exists()

        # Enabling a client alone does not authorize any model.
        update({"codex": {"enabled": True}, "opencode2": {"enabled": True},
                "broken": {"enabled": True}})
        call("--list", fail=True)
        update({
            "codex": {"models": {"gpt-6.3-astra": True}},
            "opencode": {"enabled": True, "models": {"deepseek/deepseek-v4-pro": True}},
            "new-agent": {"enabled": True, "models": {"nova-latest": True}},
            "claude": {"enabled": True, "models": {"claude-opus-5-5": True}},
        })
        assert set(json.loads(call("--list"))["agents"]) == {"codex", "opencode", "new-agent", "claude"}
        batch = [
            {"role": "Advisor", "domain": "design", "difficulty": "high", "agent": "claude", "model": "claude-opus-5-5", "effort": "high"},
            {"role": "Architect", "domain": "design", "difficulty": "extreme", "agent": "new-agent", "model": "nova-latest", "effort": "high"},
            {"role": "Worker A", "domain": "code", "difficulty": "extreme", "agent": "codex", "model": "gpt-6.3-astra", "effort": "max"},
            {"role": "Worker B", "domain": "code", "difficulty": "medium", "agent": "codex", "model": "gpt-6.3-astra", "effort": "medium"},
            {"role": "Researcher", "domain": "research", "difficulty": "low", "agent": "opencode", "model": "deepseek/deepseek-v4-pro", "effort": None},
            {"role": "Helper", "domain": "general", "difficulty": "low", "agent": "opencode2", "model": None, "effort": None},
        ]
        assigned = json.loads(call("--assign", json.dumps(batch[:-1], ensure_ascii=False)))
        assert len(assigned) == 5
        assert assigned[0]["args"] == ["--agent", "claude", "--model", "claude-opus-5-5", "--effort", "high"]
        assert assigned[3]["args"] == ["--agent", "codex", "--model", "gpt-6.3-astra", "--effort", "medium"]
        assert assigned[4]["args"] == ["--agent", "opencode", "--model", "deepseek/deepseek-v4-pro"]
        # Unprofiled models emit a soft warning rather than blocking.
        assert any("No local profile" in w for w in assigned[0]["warnings"])
        call("--assign", json.dumps(batch), fail=True)

        # Profiles and agent notes are optional, incremental, and exposed by --whitelist and --list.
        update({
            "codex": {
                "note": "Reliable terminal sandbox",
                "profiles": {
                    "gpt-6.3-astra": {"tier": "high", "cost": "high", "note": "Strong root-cause debugging"},
                },
            },
            "opencode": {
                "profiles": {
                    "deepseek/deepseek-v4-pro": {"tier": "low", "cost": "low", "note": "Fast low-cost scan"},
                },
            },
        })
        listed_prof = json.loads(call("--list"))["agents"]
        assert listed_prof["codex"]["agent_note"] == "Reliable terminal sandbox"
        assert listed_prof["codex"]["models"][0]["profile"] == {"tier": "high", "cost": "high", "note": "Strong root-cause debugging"}
        # Well-matched profiled assignment produces zero warnings and only scans referenced agents.
        models_log.write_text("", encoding="utf-8")
        clean_row = json.loads(call("--assign", json.dumps([batch[2]])))[0]
        assert "warnings" not in clean_row
        assert clean_row["recommended_effort"] == "xhigh"
        assert "ledger" not in clean_row
        assert models_log.read_text(encoding="utf-8").splitlines() == ["codex"]
        # Local ledger outcomes surface as evidence alongside the recommendation.
        ledger_file = root / ".local" / "state" / "dev-orchestration" / "ledger.jsonl"
        ledger_file.parent.mkdir(parents=True, exist_ok=True)
        ledger_file.write_text(json.dumps({
            "task": "t1", "role": "worker", "difficulty": "extreme", "agent": "codex",
            "model": "gpt-6.3-astra", "effort": "max", "rework_rounds": 1,
            "audit_verdict": "pass", "p0_p1_count": 0, "escalated": False,
        }) + "\n", encoding="utf-8")
        with_ledger = json.loads(call("--assign", json.dumps([batch[2]])))[0]
        assert with_ledger["ledger"] == {
            "dispatches": 1, "avg_rework_rounds": 1.0, "audit_pass_rate": 1.0, "p0_p1_total": 0, "escalations": 0,
        }
        ledger_file.unlink()
        # Learned routing policy overrides recommended effort and surfaces a suggested model.
        policy_file = root / ".local" / "state" / "dev-orchestration" / "policy.json"
        policy_file.write_text(json.dumps({
            "version": 1, "active_variant": "A", "ab_test": False,
            "effort_by_difficulty": {"extreme": "max"},
            "models": {"extreme": {"agent": "codex", "model": "gpt-6.3-astra", "score": 1.0, "dispatches": 3}},
        }), encoding="utf-8")
        policy_row = json.loads(call("--assign", json.dumps([batch[2]])))[0]
        assert policy_row["recommended_effort"] == "max"
        assert policy_row["recommended_model"] == {"agent": "codex", "model": "gpt-6.3-astra", "score": 1.0, "dispatches": 3}
        policy_file.unlink()
        # Optional domain and extra metadata fields do not block assignment.
        relaxed = json.loads(call("--assign", json.dumps([
            {"role": "Quick Check", "difficulty": "medium", "agent": "codex", "model": "gpt-6.3-astra", "effort": "medium", "note": "extra metadata"}
        ])))[0]
        assert relaxed["domain"] == "general"
        assert relaxed["args"] == ["--agent", "codex", "--model", "gpt-6.3-astra", "--effort", "medium"]
        # Clear mismatch produces soft warnings without blocking.
        mismatched = json.loads(call("--assign", json.dumps([
            {"role": "Quick Check", "domain": "code", "difficulty": "low", "agent": "codex", "model": "gpt-6.3-astra", "effort": "max"},
            {"role": "Hard Debug", "domain": "code", "difficulty": "high", "agent": "codex", "model": "gpt-6.3-astra", "effort": "low"},
            {"role": "Hard Research", "domain": "research", "difficulty": "high", "agent": "opencode", "model": "deepseek/deepseek-v4-pro", "effort": None},
        ])))
        assert any("Extreme effort" in w for w in mismatched[0]["warnings"])
        assert any("High-cost model" in w for w in mismatched[0]["warnings"])
        assert any("Low effort" in w for w in mismatched[1]["warnings"])
        assert any("Low-tier model" in w for w in mismatched[2]["warnings"])
        # Clearing note and profile works cleanly.
        update({"codex": {"note": None, "profiles": {"gpt-6.3-astra": {"note": ""}}}})
        cleared = json.loads(call("--list"))["agents"]["codex"]
        assert "agent_note" not in cleared
        assert cleared["models"][0]["profile"] == {"tier": "high", "cost": "high"}

        # Models supporting efforts require an explicit effort (no silent null default).
        call("--assign", json.dumps([dict(batch[3], effort=None)]), fail=True)
        # Invalid difficulty enum is rejected.
        call("--assign", json.dumps([dict(batch[2], difficulty="hard")]), fail=True)
        call("--assign", json.dumps([dict(batch[2], effort="invalid")]), fail=True)

        # Typo and existence guards
        invalid_cases = [
            {"role": "x", "domain": "code", "difficulty": "low", "agent": "missing", "model": "m", "effort": None},
            {"role": "x", "domain": "code", "difficulty": "low", "agent": "broken", "model": None, "effort": None},
            {"role": "x", "domain": "code", "difficulty": "low", "agent": "codex", "model": "typo-model", "effort": None},
            {"role": "x", "domain": "code", "difficulty": "low", "agent": "codex", "model": "gpt-6.3-astra", "effort": "invalid"},
            {"role": "x", "domain": "code", "difficulty": "low", "agent": "opencode", "model": "deepseek/deepseek-v4-pro", "effort": "high"},
            {"role": "x", "domain": "code", "difficulty": "low", "agent": "opencode2", "model": "any", "effort": None},
            {"role": "x", "domain": "code", "difficulty": "low", "agent": "codex", "model": None, "effort": None},
        ]
        for case in invalid_cases:
            call("--assign", json.dumps([case]), fail=True)

        # Each call must enforce edits immediately, including channel restrictions.
        view = update({"new-agent": {"enabled": False},
                       "opencode": {"prefixes": ["huawei/"]}})
        assert not view["new-agent"]["models"][0]["enabled"]
        assert view["opencode"]["prefixes"] == ["huawei/"]
        assert [m["enabled"] for m in view["opencode"]["models"]] == [False, True]
        for task in (batch[1], batch[4]):
            call("--assign", json.dumps([task]), fail=True)
        hw = dict(batch[4], model="huawei/DeepSeek-V4-Pro")
        call("--assign", json.dumps([hw]))

        # New agents, model upgrades and similar-looking providers stay off.
        state["installed"].append({"id": "brand-new"})
        state["models"]["brand-new"] = {"models": [{"id": "bn-1"}]}
        state["models"]["codex"]["models"].append({"id": "gpt-6.4-astra", "isDefault": True})
        state["models"]["opencode"]["models"].extend(
            {"id": m} for m in ["huawei/new", "huawei2/new", "other/huawei/new"]
        )
        save_state()
        before = wl_file.read_bytes()
        view = json.loads(call("--whitelist"))["agents"]
        assert not view["brand-new"]["enabled"]
        listed = json.loads(call("--list"))["agents"]
        assert "brand-new" not in listed
        assert [m["id"] for m in listed["codex"]["models"]] == ["gpt-6.3-astra"]
        assert [m["id"] for m in listed["opencode"]["models"]] == [hw["model"], "huawei/new"]
        upgraded = dict(batch[3], model="gpt-6.4-astra", effort=None)
        call("--assign", json.dumps([upgraded]), fail=True)
        assert wl_file.read_bytes() == before
        update({"codex": {"models": {upgraded["model"]: True}}})
        call("--assign", json.dumps([upgraded]))

        # Disappearance, unsupported explicit selection and discovery errors never
        # erase a decision, even while making unrelated changes.
        update({"opencode": {"models": {hw["model"]: False}}})
        original = state["models"]["opencode"]
        state["installed"] = [a for a in state["installed"] if a["id"] != "codex"]
        for entry in [{"models": []}, {"unsupported": True}, {"error": "temporary"}]:
            state["models"]["opencode"] = entry
            save_state()
            assert "opencode" not in json.loads(call("--list"))["agents"]
            call("--assign", json.dumps([dict(hw, model=None)]), fail=True)
            update({"brand-new": {"enabled": False}})
        state["models"]["opencode"] = original
        state["installed"].append({"id": "codex"})
        save_state()
        call("--assign", json.dumps([hw]), fail=True)
        call("--assign", json.dumps([upgraded, dict(hw, model="huawei/new")]))
        assert list(wl_file.parent.iterdir()) == [wl_file]
        assert not (root / ".cache" / "orca-dev-plans").exists()
        assert not (root / ".local" / "state" / "orca-dev").exists()

        # Invalid edits are atomic, including a mixed batch.
        before = wl_file.read_bytes()
        for change in [
            {"claude": {"enabled": False}, "ghost": {"enabled": True}},
            {"codex": {"models": {"missing": True}}},
            {"codex": {"enabled": 1}},
            {"codex": {"note": 123}},
            {"codex": {"profiles": {"gpt-6.3-astra": {"tier": "flagship"}}}},
            {"codex": {"profiles": {"missing-model": {"tier": "high"}}}},
            {"opencode": {"models": {batch[4]["model"]: True}}},
            *[{"opencode": {"prefixes": x}} for x in ["/", ["/"], ["*"], ["huawei"], [""]]],
        ]:
            update(change, fail=True)
            assert wl_file.read_bytes() == before

        # A user may revoke the final permission. No reset can silently reopen it.
        update({a: {"enabled": False} for a in json.loads(before)})
        call("--list", fail=True)
        for content in ['{"codex":{"enable":true}}', "", "{}"]:
            wl_file.write_text(content)
            call("--list", fail=True)
        wl_file.unlink()
        call("--list", fail=True)
        assert not wl_file.exists()

        # Recursion guard
        env["DEV_ORCHESTRATION_WORKER"] = "1"
        call("--list", fail=True)
        env.pop("DEV_ORCHESTRATION_WORKER")

        # Broken Orca session rejected
        state["bad_session"] = True
        state_file.write_text(json.dumps(state), encoding="utf-8")
        call("--list", fail=True)


def test_recommended_effort_warnings():
    from plan import _assignment_warnings

    old_env = os.environ.get("DEV_ORCHESTRATION_STATE_ROOT")
    os.environ["DEV_ORCHESTRATION_STATE_ROOT"] = tempfile.mkdtemp()
    try:
        model = {"id": "m", "profile": {"tier": "high", "cost": "high"}}
        assert _assignment_warnings("a", model, "medium", "default") == []
        assert _assignment_warnings("a", model, "medium", "medium") == []
        assert any("Recommended effort" in w for w in _assignment_warnings("a", model, "medium", "high"))
        assert any("Recommended effort" in w for w in _assignment_warnings("a", model, "high", "medium"))
        assert not any("Recommended effort" in w for w in _assignment_warnings("a", model, "extreme", "max"))
    finally:
        if old_env is None:
            os.environ.pop("DEV_ORCHESTRATION_STATE_ROOT", None)
        else:
            os.environ["DEV_ORCHESTRATION_STATE_ROOT"] = old_env


if __name__ == "__main__":
    test_plan()
    test_recommended_effort_warnings()
    print("orca plan OK")
