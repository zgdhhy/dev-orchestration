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

        # 1. Auto-discovers all installed agents including new-agent, opencode2 (default_only), and broken (unavailable)
        listed = json.loads(call("--run", "r1", "--list"))
        agents = listed["agents"]
        assert set(agents) == {"codex", "opencode", "opencode2", "claude", "new-agent", "broken"}
        assert agents["codex"]["models"][0]["is_default"] is True
        assert agents["codex"]["models"][0]["efforts"] == ["low", "medium", "high", "max"]
        assert len(agents["opencode"]["models"]) == 2  # No hardcoded huawei/ restriction
        assert agents["opencode2"]["model_selection"] == "default_only"
        assert agents["new-agent"]["models"][0]["id"] == "nova-latest"
        assert agents["broken"]["model_selection"] == "unavailable"

        # 2. Zero hard restrictions: claude and new-agent can be 参谋 (design), >4 tasks allowed, default_only works
        batch = [
            {"role": "参谋", "domain": "design", "difficulty": "high", "agent": "claude", "model": "claude-opus-5-5", "effort": "high"},
            {"role": "架构", "domain": "design", "difficulty": "xhigh", "agent": "new-agent", "model": "nova-latest", "effort": "high"},
            {"role": "实现A", "domain": "code", "difficulty": "high", "agent": "codex", "model": "gpt-6.3-astra", "effort": "max"},
            {"role": "实现B", "domain": "code", "difficulty": "medium", "agent": "codex", "model": "gpt-6.3-astra", "effort": None},
            {"role": "调研", "domain": "research", "difficulty": "low", "agent": "opencode", "model": "deepseek/deepseek-v4-pro", "effort": None},
            {"role": "辅助", "domain": "general", "difficulty": "low", "agent": "opencode2", "model": None, "effort": None},
        ]
        assigned = json.loads(call("--run", "r1", "--assign", json.dumps(batch, ensure_ascii=False)))
        assert len(assigned) == 6
        assert assigned[0]["args"] == ["--agent", "claude", "--model", "claude-opus-5-5", "--effort", "high"]
        assert assigned[3]["args"] == ["--agent", "codex", "--model", "gpt-6.3-astra"]
        assert assigned[5]["args"] == ["--agent", "opencode2"]

        # 3. Typo & existence guards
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
            call("--run", "r1", "--assign", json.dumps([case]), fail=True)

        # 4. Run cache + --refresh picks up newly added agent
        state["installed"].append({"id": "brand-new", "name": "Brand New"})
        state["models"]["brand-new"] = {"models": [{"id": "bn-1", "efforts": []}]}
        state_file.write_text(json.dumps(state), encoding="utf-8")

        cached = json.loads(call("--run", "r1", "--list"))
        assert "brand-new" not in cached["agents"]
        refreshed = json.loads(call("--run", "r1", "--refresh", "--list"))
        assert "brand-new" in refreshed["agents"]

        # 5. Auto-synced toggle whitelist (~/.config/dev-orchestration/whitelist.json)
        wl_file = root / ".config" / "dev-orchestration" / "whitelist.json"
        assert wl_file.exists()
        wl = json.loads(wl_file.read_text(encoding="utf-8"))
        assert wl["codex"] == {"enabled": True, "models": {"gpt-6.3-astra": True}}
        assert wl["opencode2"] == {"enabled": True}
        assert wl["brand-new"] == {"enabled": True, "models": {"bn-1": True}}

        # User disables an agent and a specific model -> takes effect immediately without --refresh
        wl["new-agent"]["enabled"] = False
        wl["opencode"]["models"]["deepseek/deepseek-v4-pro"] = False
        wl["broken"]["models"] = {"kept-on-transient-error": False}
        wl_file.write_text(json.dumps(wl, indent=2), encoding="utf-8")

        wl_listed = json.loads(call("--run", "r1", "--list"))
        assert "new-agent" not in wl_listed["agents"]
        assert [m["id"] for m in wl_listed["agents"]["opencode"]["models"]] == ["huawei/DeepSeek-V4-Pro"]
        # Allowed assignments pass
        wl_ok = [
            {"role": "a", "domain": "code", "difficulty": "high", "agent": "codex", "model": "gpt-6.3-astra", "effort": "high"},
            {"role": "b", "domain": "research", "difficulty": "low", "agent": "opencode", "model": "huawei/DeepSeek-V4-Pro", "effort": None},
            {"role": "c", "domain": "design", "difficulty": "high", "agent": "claude", "model": "claude-opus-5-5", "effort": "high"},
        ]
        assert len(json.loads(call("--run", "r1", "--assign", json.dumps(wl_ok)))) == 3
        # Disabled agent or model is rejected
        call(
            "--run", "r1", "--assign",
            json.dumps([{"role": "x", "domain": "code", "difficulty": "low", "agent": "new-agent", "model": "nova-latest", "effort": "high"}]),
            fail=True,
        )
        call(
            "--run", "r1", "--assign",
            json.dumps([{"role": "x", "domain": "code", "difficulty": "low", "agent": "opencode", "model": "deepseek/deepseek-v4-pro", "effort": None}]),
            fail=True,
        )

        # Live reality changes: new flagship model released, old agent removed, transient error preserved
        state["models"]["codex"]["models"].insert(
            0, {"id": "gpt-6.4-astra", "isDefault": True, "efforts": [{"value": "high"}]}
        )
        state["installed"] = [a for a in state["installed"] if a["id"] != "opencode2"]
        state_file.write_text(json.dumps(state), encoding="utf-8")

        synced_listed = json.loads(call("--run", "r1", "--refresh", "--list"))
        assert [m["id"] for m in synced_listed["agents"]["codex"]["models"]] == ["gpt-6.4-astra", "gpt-6.3-astra"]
        assert "opencode2" not in synced_listed["agents"]
        wl_after = json.loads(wl_file.read_text(encoding="utf-8"))
        assert wl_after["codex"]["models"] == {"gpt-6.4-astra": True, "gpt-6.3-astra": True}
        assert wl_after["new-agent"]["enabled"] is False  # Preserved
        assert wl_after["opencode"]["models"]["deepseek/deepseek-v4-pro"] is False  # Preserved
        assert "opencode2" not in wl_after  # Pruned removed agent
        assert wl_after["broken"]["models"] == {"kept-on-transient-error": False}  # Preserved on transient failure

        # Disabling everything fails cleanly
        wl_all_off = {k: {"enabled": False} for k in wl_after}
        wl_file.write_text(json.dumps(wl_all_off), encoding="utf-8")
        call("--run", "r1", "--list", fail=True)
        # Invalid schema (e.g. typo 'enable') fails loudly
        wl_file.write_text(json.dumps({"codex": {"enable": False}}), encoding="utf-8")
        call("--run", "r1", "--list", fail=True)
        # Deleting whitelist.json resets everything to true and regenerates automatically
        wl_file.unlink()
        reset_listed = json.loads(call("--run", "r1", "--list"))
        assert "new-agent" in reset_listed["agents"]
        assert len(reset_listed["agents"]["opencode"]["models"]) == 2
        assert wl_file.exists()

        # 5b. Conversational whitelist view (--whitelist) and safe incremental update (--set-whitelist)
        view_before = json.loads(call("--run", "r1", "--whitelist"))
        assert view_before["whitelist_path"].endswith("whitelist.json")
        assert view_before["agents"]["new-agent"]["enabled"] is True
        # Apply incremental toggle patch via --set-whitelist
        updated_view = json.loads(
            call(
                "--run",
                "r1",
                "--set-whitelist",
                json.dumps(
                    {
                        "new-agent": {"enabled": False},
                        "opencode": {"models": {"deepseek/deepseek-v4-pro": False}},
                    }
                ),
            )
        )
        assert updated_view["agents"]["new-agent"]["enabled"] is False
        oc_models = {m["id"]: m["enabled"] for m in updated_view["agents"]["opencode"]["models"]}
        assert oc_models == {"deepseek/deepseek-v4-pro": False, "huawei/DeepSeek-V4-Pro": True}
        # --list immediately reflects disabled items while --whitelist still shows full catalog including disabled items
        after_set_list = json.loads(call("--run", "r1", "--list"))
        assert "new-agent" not in after_set_list["agents"]
        assert [m["id"] for m in after_set_list["agents"]["opencode"]["models"]] == ["huawei/DeepSeek-V4-Pro"]
        after_set_full = json.loads(call("--run", "r1", "--whitelist"))
        assert "new-agent" in after_set_full["agents"] and after_set_full["agents"]["new-agent"]["enabled"] is False
        # Validation guards on --set-whitelist: unknown agent, unknown model, disabling everything
        call("--run", "r1", "--set-whitelist", json.dumps({"ghost": {"enabled": False}}), fail=True)
        call("--run", "r1", "--set-whitelist", json.dumps({"codex": {"models": {"nonexistent": False}}}), fail=True)
        call(
            "--run",
            "r1",
            "--set-whitelist",
            json.dumps({k: {"enabled": False} for k in after_set_full["agents"]}),
            fail=True,
        )

        # 6. Recursion guard
        env["DEV_ORCHESTRATION_WORKER"] = "1"
        call("--list", fail=True)
        env.pop("DEV_ORCHESTRATION_WORKER")

        # 7. Broken Orca session rejected
        state["bad_session"] = True
        state_file.write_text(json.dumps(state), encoding="utf-8")
        call("--list", fail=True)


if __name__ == "__main__":
    test_plan()
    print("orca plan OK")
