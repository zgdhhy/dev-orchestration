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

        env = dict(
            HOME=tmp,
            PATH=os.environ.get("PATH", ""),
            ORCA_CLI_COMMAND=str(mock_cli),
            MOCK_STATE=str(state_file),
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
            {"role": "参谋", "domain": "design", "difficulty": "high", "agent": "claude", "model": "claude-opus-5-5", "effort": "high"},
            {"role": "架构", "domain": "design", "difficulty": "xhigh", "agent": "new-agent", "model": "nova-latest", "effort": "high"},
            {"role": "实现A", "domain": "code", "difficulty": "high", "agent": "codex", "model": "gpt-6.3-astra", "effort": "max"},
            {"role": "实现B", "domain": "code", "difficulty": "medium", "agent": "codex", "model": "gpt-6.3-astra", "effort": None},
            {"role": "调研", "domain": "research", "difficulty": "low", "agent": "opencode", "model": "deepseek/deepseek-v4-pro", "effort": None},
            {"role": "辅助", "domain": "general", "difficulty": "low", "agent": "opencode2", "model": None, "effort": None},
        ]
        assigned = json.loads(call("--assign", json.dumps(batch[:-1], ensure_ascii=False)))
        assert len(assigned) == 5
        assert assigned[0]["args"] == ["--agent", "claude", "--model", "claude-opus-5-5", "--effort", "high"]
        assert assigned[3]["args"] == ["--agent", "codex", "--model", "gpt-6.3-astra"]
        call("--assign", json.dumps(batch), fail=True)

        # Difficulty describes the work. The manager chooses any supported effort.
        custom = dict(batch[2], difficulty="复杂联调", effort="low")
        chosen = json.loads(call("--assign", json.dumps([custom])))[0]
        assert chosen["difficulty"] == custom["difficulty"]
        assert chosen["args"][-2:] == ["--effort", "low"]
        call("--assign", json.dumps([dict(custom, effort="invalid")]), fail=True)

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
        upgraded = dict(batch[3], model="gpt-6.4-astra")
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


if __name__ == "__main__":
    test_plan()
    print("orca plan OK")
