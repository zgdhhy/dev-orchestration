"""Offline integration tests for sessions.py. Never touches real user sessions."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time


MOCK_ORCA = """#!""" + sys.executable + """
import json, os, sys
from pathlib import Path

args = sys.argv[1:]
state = json.loads(Path(os.environ["MOCK_ORCA_STATE"]).read_text(encoding="utf-8"))
if args[:2] == ["orchestration", "worker-list"]:
    print(json.dumps({"ok": True, "result": {"workers": state["workers"]}}))
    sys.exit(0)
sys.exit(1)
"""

MOCK_CODEX = """#!""" + sys.executable + """
import json, os, sys
from pathlib import Path

log_file = Path(os.environ["MOCK_LOG"])
events = json.loads(log_file.read_text(encoding="utf-8")) if log_file.exists() else []
events.append(["codex", *sys.argv[1:]])
log_file.write_text(json.dumps(events), encoding="utf-8")
sys.exit(0)
"""

MOCK_OPENCODE = """#!""" + sys.executable + """
import json, os, sys
from pathlib import Path

args = sys.argv[1:]
state = json.loads(Path(os.environ["MOCK_OC_STATE"]).read_text(encoding="utf-8"))
log_file = Path(os.environ["MOCK_LOG"])
if args[:2] == ["session", "list"]:
    cwd = str(Path.cwd().resolve())
    rows = [s["meta"] for s in state["sessions"] if s["meta"]["directory"] == cwd]
    print(json.dumps(rows))
    sys.exit(0)
if args[:2] == ["session", "export"]:
    sid = args[2]
    for s in state["sessions"]:
        if s["meta"]["id"] == sid:
            print(s["export"])
            sys.exit(0)
    sys.exit(1)
if args[:2] == ["session", "delete"]:
    events = json.loads(log_file.read_text(encoding="utf-8")) if log_file.exists() else []
    events.append(["opencode", *args])
    log_file.write_text(json.dumps(events), encoding="utf-8")
    sys.exit(0)
sys.exit(1)
"""


MOCK_AGY = """#!""" + sys.executable + """
import json, os, sys
from pathlib import Path

log_file = Path(os.environ["MOCK_LOG"])
events = json.loads(log_file.read_text(encoding="utf-8")) if log_file.exists() else []
events.append(["agy", *sys.argv[1:]])
log_file.write_text(json.dumps(events), encoding="utf-8")
sys.exit(0)
"""


def test_sessions():
    script = Path(__file__).resolve().with_name("sessions.py")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        proj = root / "project-a"
        proj.mkdir()
        bin_dir = root / "bin"
        bin_dir.mkdir()

        for name, content in [
            ("mock-orca", MOCK_ORCA),
            ("codex", MOCK_CODEX),
            ("opencode", MOCK_OPENCODE),
            ("agy", MOCK_AGY),
        ]:
            p = bin_dir / name
            p.write_text(content, encoding="utf-8")
            p.chmod(0o700)

        # Create Codex sessions: 1 settled worker, 1 active worker, 1 manual user chat (with AGENTS.md injection!)
        codex_dir = root / ".codex" / "sessions" / "2026" / "12" / "21"
        codex_dir.mkdir(parents=True)

        def write_codex(fname, sid, user_msg, age_hours=0):
            p = codex_dir / fname
            lines = [
                json.dumps({"type": "session_meta", "payload": {"id": sid, "cwd": str(proj)}}),
                json.dumps({
                    "type": "response_item",
                    "payload": {
                        "role": "user",
                        "content": [{"type": "input_text", "text": "# AGENTS.md instructions Dispatch ID dev-orchestration"}],
                    },
                }),
                json.dumps({
                    "type": "response_item",
                    "payload": {"role": "user", "content": [{"type": "input_text", "text": user_msg}]},
                }),
            ]
            p.write_text("\n".join(lines) + "\n", encoding="utf-8")
            if age_hours:
                ts = time.time() - age_hours * 3600
                os.utime(p, (ts, ts))

        write_codex(
            "settled.jsonl",
            "01999999-0000-7000-8000-000000000001",
            'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\nTask ID: task_aaa111\nDispatch ID: ctx_aaa111\n{"goal":"实现接口"}',
            age_hours=48,
        )
        write_codex(
            "active.jsonl",
            "01999999-0000-7000-8000-000000000002",
            "You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\nTask ID: task_bbb222\nDispatch ID: ctx_bbb222",
            age_hours=1,
        )
        write_codex(
            "manual.jsonl",
            "01999999-0000-7000-8000-000000000003",
            "你好，帮我看看这个项目怎么优化",
            age_hours=72,
        )

        prompt = ("You are working inside Orca, a multi-agent IDE. You are a dispatched worker."
                  "\nTask ID: task_aaa111\nDispatch ID: ctx_aaa111")
        write_codex("review.jsonl", "review", "The following is the Codex agent history\n" + prompt)
        write_codex("example.jsonl", "example", "测试代码：" + prompt)
        write_codex("partial.jsonl", "partial", prompt.split("Task ID:")[0])

        with (codex_dir / "manual.jsonl").open("a", encoding="utf-8") as handle:
            handle.write(json.dumps({"type":"event_msg", "payload":{
                "type":"user_message", "message":prompt}}) + "\n")

        # Create Claude session: 1 settled worker, 1 manual chat
        claude_dir = root / ".claude" / "projects" / "-project-a"
        claude_dir.mkdir(parents=True)
        claude_worker = claude_dir / "cl-worker-1.jsonl"
        claude_worker.write_text(
            json.dumps({
                "sessionId": "cl-worker-1",
                "cwd": str(proj),
                "message": {
                    "role": "user",
                    "content": "You are working inside Orca, a multi-agent IDE. You are a dispatched worker. Dispatch ID: ctx_ddd444 Task ID: task_ddd444",
                },
            }) + "\n",
            encoding="utf-8",
        )
        claude_manual = claude_dir / "cl-manual-1.jsonl"
        claude_manual.write_text(
            json.dumps({
                "sessionId": "cl-manual-1",
                "cwd": str(proj),
                "message": {"role": "user", "content": "请帮我写一段文档"},
            }) + "\n",
            encoding="utf-8",
        )

        # Create Antigravity sessions: 1 Orca-isolated worker (read-only), 1 Orca-isolated manual chat, 1 global agy worker (cleanable)
        orca_agy_worker = root / ".config" / "orca" / "agy-sessions" / "sesshash1" / "brain" / "agy-orca-1" / ".system_generated" / "logs"
        orca_agy_worker.mkdir(parents=True)
        (orca_agy_worker / "transcript_full.jsonl").write_text(
            '{"text":"You are working inside Orca, a multi-agent IDE. You are a dispatched worker. Dispatch ID: ctx_eee555 Task ID: task_eee555 \\"goal\\": \\"独立审计\\" "}\n',
            encoding="utf-8",
        )
        orca_agy_manual = root / ".config" / "orca" / "agy-sessions" / "sesshash2" / "brain" / "agy-manual-1" / ".system_generated" / "logs"
        orca_agy_manual.mkdir(parents=True)
        (orca_agy_manual / "transcript_full.jsonl").write_text('{"text":"普通对话"}\n', encoding="utf-8")

        global_agy_worker = root / ".gemini" / "antigravity" / "brain" / "agy-global-1" / ".system_generated" / "logs"
        global_agy_worker.mkdir(parents=True)
        (global_agy_worker / "transcript_full.jsonl").write_text(
            '{"text":"You are working inside Orca, a multi-agent IDE. You are a dispatched worker. Dispatch ID: ctx_fff666 Task ID: task_fff666"}\n',
            encoding="utf-8",
        )

        for folder in (orca_agy_worker, global_agy_worker):
            transcript = folder / "transcript_full.jsonl"
            record = json.loads(transcript.read_text())
            transcript.write_text(json.dumps(dict(record, cwd=str(proj))) + "\n")

        # Configure mock Orca and mock OpenCode states
        orca_state = root / "orca.json"
        orca_state.write_text(
            json.dumps({
                "workers": [
                    {"dispatchId": "ctx_aaa111", "taskId": "task_aaa111", "state": "succeeded", "liveness": "exited", "workspace": f"id::{proj}"},
                    {"dispatchId": "ctx_bbb222", "taskId": "task_bbb222", "state": "running", "liveness": "alive", "workspace": f"id::{proj}"},
                    {"dispatchId": "ctx_ccc333", "taskId": "task_ccc333", "state": "succeeded", "liveness": "exited", "workspace": f"id::{proj}"},
                    {"dispatchId": "ctx_ddd444", "taskId": "task_ddd444", "state": "succeeded", "liveness": "exited", "workspace": f"id::{proj}"},
                    {"dispatchId": "ctx_eee555", "taskId": "task_eee555", "state": "succeeded", "liveness": "exited", "workspace": f"id::{proj}"},
                    {"dispatchId": "ctx_fff666", "taskId": "task_fff666", "state": "succeeded", "liveness": "exited", "workspace": f"id::{proj}"},
                ]
            }),
            encoding="utf-8",
        )
        oc_state = root / "oc.json"
        now_ms = int(time.time() * 1000)
        oc_state.write_text(
            json.dumps({
                "sessions": [
                    {
                        "meta": {"id": "ses_worker_1", "title": "UI 审查", "updated": now_ms - 5 * 3600 * 1000, "directory": str(proj)},
                        "export": json.dumps({"messages": [
                            {"type": "model-switched"},
                            {"type": "user", "text": prompt.replace("aaa111", "ccc333")},
                        ]}),
                    },
                    {
                        "meta": {"id": "ses_manual_1", "title": "手聊会话", "updated": now_ms - 10 * 3600 * 1000, "directory": str(proj)},
                        "export": json.dumps({"messages": [{"type":"user","text":"请解释"}, {"type":"assistant","text":prompt}]}),
                    },
                ]
            }),
            encoding="utf-8",
        )
        log_file = root / "actions.json"

        env = dict(
            HOME=str(root),
            PATH=f"{bin_dir}:{os.environ.get('PATH', '')}",
            ORCA_CLI_COMMAND=str(bin_dir / "mock-orca"),
            MOCK_ORCA_STATE=str(orca_state),
            MOCK_OC_STATE=str(oc_state),
            MOCK_LOG=str(log_file),
            LANG="C.UTF-8",
        )

        def call(*args, fail=False):
            proc = subprocess.run(
                [sys.executable, "-B", str(script), *args],
                cwd=str(proj),
                env=env,
                text=True,
                capture_output=True,
            )
            assert bool(proc.returncode) == fail, f"args={args}\nstdout={proc.stdout}\nstderr={proc.stderr}"
            return proc.stdout

        # 1. Plan A full scan finds ONLY dispatched worker sessions across all 4 platforms (excludes all manual chats!)
        scanned = json.loads(call("scan"))
        targets = {s["target"]: s for s in scanned["sessions"]}
        assert set(targets) == {
            "codex:01999999-0000-7000-8000-000000000001",
            "codex:01999999-0000-7000-8000-000000000002",
            "opencode:ses_worker_1",
            "claude:cl-worker-1",
            "antigravity:orca:agy-orca-1",
            "antigravity:agy-global-1",
        }
        assert targets["codex:01999999-0000-7000-8000-000000000001"]["active"] is False
        assert targets["codex:01999999-0000-7000-8000-000000000002"]["active"] is True
        assert targets["codex:01999999-0000-7000-8000-000000000001"]["title"] == "实现接口"
        assert targets["antigravity:orca:agy-orca-1"]["supported_actions"] == []
        assert targets["antigravity:orca:agy-orca-1"]["cwd"] == str(proj)
        assert targets["antigravity:agy-global-1"]["supported_actions"] == ["delete"]

        assert scanned["unverified"] == []
        original = orca_state.read_text()
        workers = json.loads(original)["workers"]
        target = "codex:01999999-0000-7000-8000-000000000001"
        for first in [dict(workers[0], taskId="task_ffff"),
                      dict(workers[0], workspace=f"id::{root}"), None]:
            changed = workers[1:] if first is None else [first] + workers[1:]
            orca_state.write_text(json.dumps({"workers": changed}))
            result = json.loads(call("scan", "--agents", "codex"))
            assert result["total"] == 1 and result["unverified"][0]["target"] == target
            assert not result["unverified"][0]["supported_actions"]
            call("clean", "--action", "delete", "--targets", target, "--execute", fail=True)
        orca_state.write_text("{}")
        assert json.loads(call("scan", "--agents", "codex"))["total"] == 0
        call("clean", "--action", "delete", "--dispatches", "ctx_aaa111", "--execute", fail=True)
        orca_state.write_text(original)
        write_codex("copy.jsonl", "copied", prompt)
        assert len(json.loads(call("scan", "--agents", "codex"))["unverified"]) == 2
        call("clean", "--action", "delete", "--targets", target, "--execute", fail=True)
        (codex_dir / "copy.jsonl").unlink()
        assert not log_file.exists()

        # 2. Plan B dispatch-scoped scan returns only specified run's dispatches
        scoped = json.loads(call("scan", "--dispatches", "ctx_aaa111,ctx_ccc333"))
        assert {s["target"] for s in scoped["sessions"]} == {
            "codex:01999999-0000-7000-8000-000000000001",
            "opencode:ses_worker_1",
        }

        # 3. Age filter works
        old_only = json.loads(call("scan", "--older-than-hours", "24"))
        assert [s["target"] for s in old_only["sessions"]] == ["codex:01999999-0000-7000-8000-000000000001"]

        # 4. Safety guards: reject manual session, active worker, unsupported archive on opencode, read-only Orca-managed Antigravity
        call("clean", "--action", "delete", "--targets", "codex:01999999-0000-7000-8000-000000000003", fail=True)
        call("clean", "--action", "delete", "--targets", "opencode:ses_manual_1", fail=True)
        call("clean", "--action", "archive", "--targets", "codex:01999999-0000-7000-8000-000000000002", fail=True)
        call("clean", "--action", "archive", "--targets", "opencode:ses_worker_1", fail=True)
        call("clean", "--action", "delete", "--targets", "antigravity:orca:agy-orca-1", fail=True)
        assert not log_file.exists()

        # 5. Dry-run never mutates anything
        dry = json.loads(call("clean", "--action", "archive", "--dispatches", "ctx_aaa111"))
        assert dry["execute"] is False and dry["results"][0]["status"] == "dry_run"
        assert not log_file.exists()

        # 6. Execute archive on Codex, delete on OpenCode, delete on Claude (and verify codex delete uses --force)
        res1 = json.loads(call("clean", "--action", "archive", "--dispatches", "ctx_aaa111", "--execute"))
        assert res1["results"][0]["status"] == "ok"
        res1_del = json.loads(call("clean", "--action", "delete", "--dispatches", "ctx_aaa111", "--execute"))
        assert res1_del["results"][0]["status"] == "ok"
        res2 = json.loads(
            call(
                "clean",
                "--action",
                "delete",
                "--targets",
                "opencode:ses_worker_1,claude:cl-worker-1,antigravity:agy-global-1",
                "--execute",
            )
        )
        assert [r["status"] for r in res2["results"]] == ["ok", "ok", "ok"]
        assert not claude_worker.exists() and claude_manual.exists()
        events = json.loads(log_file.read_text(encoding="utf-8"))
        assert events == [
            ["codex", "archive", "01999999-0000-7000-8000-000000000001"],
            ["codex", "delete", "--force", "01999999-0000-7000-8000-000000000001"],
            ["opencode", "session", "delete", "ses_worker_1"],
            ["agy", "conversations", "clean", "--yes", "agy-global-1"],
        ]

        # 7. Dispatched worker recursion guard
        env["DEV_ORCHESTRATION_WORKER"] = "1"
        call("scan", fail=True)


if __name__ == "__main__":
    test_sessions()
    print("session cleanup OK")
