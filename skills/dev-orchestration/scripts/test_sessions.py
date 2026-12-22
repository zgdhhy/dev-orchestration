"""Offline integration tests for sessions.py. Never touches real user sessions."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time

MOCK_ORCA = f"""#!{sys.executable}
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
state = json.loads(Path(os.environ["MOCK_ORCA_STATE"]).read_text(encoding="utf-8"))
if state.get("fail"):
    sys.exit(1)
if args[:2] == ["orchestration", "worker-list"]:
    print(json.dumps({{"ok": True, "result": {{"workers": state["workers"]}}}}))
    sys.exit(0)
if args[:2] == ["orchestration", "worker-show"]:
    did = args[args.index("--dispatch") + 1]
    info = state.get("shows", {{}}).get(did)
    if not info:
        sys.exit(1)
    print(json.dumps({{"ok": True, "result": info}}))
    sys.exit(0)
sys.exit(1)
"""

MOCK_CODEX = f"""#!{sys.executable}
import json, os, sys
from pathlib import Path
log = Path(os.environ["MOCK_LOG"])
ev = json.loads(log.read_text(encoding="utf-8")) if log.exists() else []
ev.append(["codex", *sys.argv[1:]])
log.write_text(json.dumps(ev), encoding="utf-8")
"""

MOCK_OPENCODE = f"""#!{sys.executable}
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
state = json.loads(Path(os.environ["MOCK_OC_STATE"]).read_text(encoding="utf-8"))
if args[:2] == ["session", "list"]:
    cwd = str(Path.cwd().resolve())
    print(json.dumps([s["meta"] for s in state["sessions"] if s["meta"]["directory"] == cwd]))
    sys.exit(0)
if args[:2] == ["session", "delete"]:
    log = Path(os.environ["MOCK_LOG"])
    ev = json.loads(log.read_text(encoding="utf-8")) if log.exists() else []
    ev.append(["opencode", *args])
    log.write_text(json.dumps(ev), encoding="utf-8")
    sys.exit(0)
sys.exit(1)
"""

MOCK_AGY = f"""#!{sys.executable}
import json, os, sys
from pathlib import Path
log = Path(os.environ["MOCK_LOG"])
ev = json.loads(log.read_text(encoding="utf-8")) if log.exists() else []
ev.append(["agy", *sys.argv[1:]])
log.write_text(json.dumps(ev), encoding="utf-8")
"""


def _prompt(did, tid, goal=None):
    body = f"You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\nTask ID: {tid}\nDispatch ID: {did}"
    return body + (f'\n{{"goal":"{goal}"}}' if goal else "")


def test_sessions():
    script = Path(__file__).resolve().with_name("sessions.py")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        proj, bin_dir = root / "project-a", root / "bin"
        proj.mkdir()
        bin_dir.mkdir()
        for name, code in [("mock-orca", MOCK_ORCA), ("codex", MOCK_CODEX), ("opencode", MOCK_OPENCODE), ("agy", MOCK_AGY)]:
            p = bin_dir / name
            p.write_text(code, encoding="utf-8")
            p.chmod(0o700)

        now_s, now_ms = int(time.time()), int(time.time() * 1000)

        # 1. Codex: rollout file + state_6.sqlite (active, settled, aged-out, archived)
        cx_settled = "01999999-0000-7000-8000-000000000001"
        cx_active = "01999999-0000-7000-8000-000000000002"
        cx_old = "01999999-0000-7000-8000-000000000003"
        cx_ghost = "01999999-0000-7000-8000-000000000099"
        (root / ".codex" / "sessions" / "2026" / "12" / "22").mkdir(parents=True)
        (root / ".codex" / "sessions" / "2026" / "12" / "22" / f"rollout-{cx_settled}.jsonl").write_text("{}\n", encoding="utf-8")
        conn = sqlite3.connect(root / ".codex" / "state_6.sqlite")
        conn.execute("CREATE TABLE threads (id TEXT PRIMARY KEY, archived INTEGER)")
        conn.executemany("INSERT INTO threads VALUES (?, ?)", [(cx_settled, 0), (cx_active, 0), (cx_old, 0)])
        conn.commit()
        conn.close()

        # 2. Claude Code
        claude_dir = root / ".claude" / "projects" / "-project-a"
        claude_dir.mkdir(parents=True)
        claude_worker = claude_dir / "cl-1.jsonl"
        claude_worker.write_text("{}\n", encoding="utf-8")
        claude_manual = claude_dir / "cl-man.jsonl"
        claude_manual.write_text("{}\n", encoding="utf-8")

        # 3. Antigravity: exclusive Orca dir (empty transcript = crashed worker), shared Orca dir, global agy
        orca_agy = root / ".config" / "orca" / "agy-sessions" / "sess1"
        scratch1 = root / ".config" / "orca" / "chat-scratch" / "sess1"
        (orca_agy / "brain" / "agy-orca-1").mkdir(parents=True)
        scratch1.mkdir(parents=True)

        shared_agy = root / ".config" / "orca" / "agy-sessions" / "sess_shared"
        (shared_agy / "brain" / "agy-sw").mkdir(parents=True)
        (shared_agy / "brain" / "agy-keep").mkdir(parents=True)
        (shared_agy / "conversations").mkdir(parents=True)
        (shared_agy / "conversations" / "agy-sw.db").write_text("w", encoding="utf-8")
        (shared_agy / "conversations" / "agy-keep.db").write_text("k", encoding="utf-8")

        (root / ".gemini" / "antigravity" / "brain" / "agy-g1").mkdir(parents=True)

        # 4. Orca agent-session-domain.db (with dict providerConversationTitle, octet_length index, open tab, manual quoting worker)
        orca_root = root / ".config" / "orca"
        orca_db = orca_root / "agent-session-domain.db"
        rt_dir = orca_root / "agent-session-runtimes"
        rt_dir.mkdir(parents=True, exist_ok=True)
        (rt_dir / "orca-cx-1.json").write_text("{}", encoding="utf-8")
        (rt_dir / "orca-man.json").write_text("{}", encoding="utf-8")

        c = sqlite3.connect(orca_db)
        c.execute("CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT)")
        c.execute("CREATE TABLE agent_session_tabs (tab_id TEXT PRIMARY KEY, session_id TEXT, position INTEGER)")
        c.execute("CREATE TABLE journal_items (session_id TEXT, epoch INTEGER, item_id TEXT, ordinal INTEGER, sequence INTEGER, sequence_index INTEGER, kind TEXT, message_role TEXT, payload_json TEXT)")
        c.execute("CREATE TABLE journal_queue_cards (session_id TEXT, epoch INTEGER, message_id TEXT, payload_json TEXT)")
        if sqlite3.sqlite_version_info < (3, 43, 0):
            c.create_function("octet_length", 1, lambda v: None if v is None else len(str(v).encode("utf-8")), deterministic=True)
        c.execute("CREATE INDEX idx_qc ON journal_queue_cards(session_id, epoch, message_id, octet_length(payload_json))")

        def add_rec(sid, provider, chain, title="Task", first=None, second=None, opened=False):
            rec = {
                "sessionId": sid, "provider": provider, "launchDirectory": str(proj),
                "updatedAt": now_ms, "providerHandleChain": chain,
                "providerConversationTitle": {"providerSessionId": sid, "title": title},
            }
            c.execute("INSERT INTO agent_session_records VALUES (?, ?)", (sid, json.dumps(rec)))
            if first:
                c.execute("INSERT INTO journal_items VALUES (?, 1, 'i1', 1, 1, 0, 'message', 'user', ?)", (sid, json.dumps({"body": {"role": "user", "blocks": [{"type": "text", "text": first}]}})))
            if second:
                c.execute("INSERT INTO journal_items VALUES (?, 1, 'i2', 2, 2, 0, 'message', 'user', ?)", (sid, json.dumps({"body": {"role": "user", "blocks": [{"type": "text", "text": second}]}})))
            if opened:
                c.execute("INSERT INTO agent_session_tabs VALUES (?, ?, 0)", (f"t-{sid}", sid))

        # Online lineage workers (no English prompt required; tests dict title, empty transcript, ghost filter)
        add_rec("orca-cx-1", "codex", [{"handle": {"provider": "codex", "threadId": cx_settled}, "codexRolloutSuffix": f"2026/12/22/rollout-{cx_settled}.jsonl"}], "Codex Settled", first=_prompt("ctx_aaa111", "task_aaa111"))
        add_rec("orca-cx-2", "codex", [{"handle": {"provider": "codex", "threadId": cx_active}}], "Codex Active")
        add_rec("orca-oc-1", "opencode", [{"handle": {"transport": "acp", "agent": "opencode", "nativeId": "ses_w1"}}], "OpenCode Task")
        add_rec("orca-cl-1", "claude", [{"handle": {"transport": "acp", "agent": "claude", "nativeId": "cl-1"}}], "Claude Task")
        add_rec("orca-ag-1", "antigravity", [{"handle": {"transport": "acp", "agent": "antigravity", "nativeId": "agy-orca-1"}}], "Antigravity Crashed")
        add_rec("orca-ag-sw", "antigravity", [{"handle": {"transport": "acp", "agent": "antigravity", "nativeId": "agy-sw"}}], "Antigravity Shared")
        add_rec("orca-ag-g1", "antigravity", [{"handle": {"transport": "acp", "agent": "antigravity", "nativeId": "agy-g1"}}], "Antigravity Global")
        add_rec("orca-ghost", "codex", [{"handle": {"provider": "codex", "threadId": cx_ghost}}], "Deleted Ghost")
        add_rec("orca-open", "antigravity", [], "Open Tab", first=_prompt("ctx_888bbb", "task_888bbb"), opened=True)
        # Aged-out historical worker (not in worker-list -> domain fallback resolves BOTH orca + codex!)
        add_rec("orca-old", "codex", [{"handle": {"provider": "codex", "threadId": cx_old}}], "Aged-out Task", first=_prompt("ctx_010101", "task_010101", "Aged-out Task"))
        # Normal manual chat whose 2nd turn quotes a worker prompt must NEVER match
        add_rec("orca-man", "antigravity", [], "Manual Chat", first="Hello", second=_prompt("ctx_aaa111", "task_aaa111"))
        c.execute("INSERT INTO journal_queue_cards VALUES ('orca-cx-1', 1, 'm1', '{\"body\":\"ok\"}')")
        c.commit()
        c.close()

        # 5. Mock Orca & OpenCode states + live lock
        orca_state = root / "orca.json"
        orca_state.write_text(json.dumps({
            "workers": [
                {"dispatchId": "ctx_aaa111", "taskId": "task_aaa111", "state": "succeeded", "liveness": "exited"},
                {"dispatchId": "ctx_bbb222", "taskId": "task_bbb222", "state": "running", "liveness": "alive"},
                {"dispatchId": "ctx_ccc333", "taskId": "task_ccc333", "state": "succeeded", "liveness": "exited"},
                {"dispatchId": "ctx_ddd444", "taskId": "task_ddd444", "state": "succeeded", "liveness": "exited"},
                {"dispatchId": "ctx_eee555", "taskId": "task_eee555", "state": "succeeded", "liveness": "exited"},
                {"dispatchId": "ctx_777888", "taskId": "task_777888", "state": "succeeded", "liveness": "exited"},
                {"dispatchId": "ctx_fff666", "taskId": "task_fff666", "state": "succeeded", "liveness": "exited"},
                {"dispatchId": "ctx_999000", "taskId": "task_999000", "state": "succeeded", "liveness": "exited"},
                {"dispatchId": "ctx_888bbb", "taskId": "task_888bbb", "state": "succeeded", "liveness": "exited"},
            ],
            "shows": {
                "ctx_aaa111": {"dispatch": {"taskId": "task_aaa111"}, "worker": {"effects": [{"sessionId": "orca-cx-1"}]}},
                "ctx_bbb222": {"dispatch": {"taskId": "task_bbb222"}, "worker": {"effects": [{"sessionId": "orca-cx-2"}]}},
                "ctx_ccc333": {"dispatch": {"taskId": "task_ccc333"}, "worker": {"effects": [{"sessionId": "orca-oc-1"}]}},
                "ctx_ddd444": {"dispatch": {"taskId": "task_ddd444"}, "worker": {"effects": [{"sessionId": "orca-cl-1"}]}},
                "ctx_eee555": {"dispatch": {"taskId": "task_eee555"}, "worker": {"effects": [{"sessionId": "orca-ag-1"}]}},
                "ctx_777888": {"dispatch": {"taskId": "task_777888"}, "worker": {"effects": [{"sessionId": "orca-ag-sw"}]}},
                "ctx_fff666": {"dispatch": {"taskId": "task_fff666"}, "worker": {"effects": [{"sessionId": "orca-ag-g1"}]}},
                "ctx_999000": {"dispatch": {"taskId": "task_999000"}, "worker": {"effects": [{"sessionId": "orca-ghost"}]}},
                "ctx_888bbb": {"dispatch": {"taskId": "task_888bbb"}, "worker": {"effects": [{"sessionId": "orca-open"}]}},
            },
        }), encoding="utf-8")
        oc_state = root / "oc.json"
        oc_state.write_text(json.dumps({"sessions": [
            {"meta": {"id": "ses_w1", "title": "UI", "updated": now_ms, "directory": str(proj)}},
            {"meta": {"id": "ses_man", "title": "Manual", "updated": now_ms, "directory": str(proj)}},
        ]}), encoding="utf-8")
        lock = orca_root / "orcad.lock"
        lock.write_text(json.dumps({"pid": os.getpid()}), encoding="utf-8")
        log_file = root / "actions.json"

        env = dict(HOME=str(root), PATH=f"{bin_dir}:{os.environ.get('PATH', '')}", ORCA_CLI_COMMAND=str(bin_dir / "mock-orca"),
                   MOCK_ORCA_STATE=str(orca_state), MOCK_OC_STATE=str(oc_state), MOCK_LOG=str(log_file), LANG="C.UTF-8")

        def call(*args, fail=False):
            p = subprocess.run([sys.executable, "-B", str(script), *args], cwd=str(proj), env=env, text=True, capture_output=True)
            assert bool(p.returncode) == fail, f"args={args}\nstdout={p.stdout}\nstderr={p.stderr}"
            return p.stdout

        # Full scan: resolves all 5 platforms via lineage, ignores ghost & manual, separates aged-out via domain fallback
        sc = json.loads(call("scan"))
        verified = {s["target"]: s for s in sc["sessions"]}
        assert set(verified) == {
            f"codex:{cx_settled}", f"codex:{cx_active}", "opencode:ses_w1", "claude:cl-1",
            "antigravity:orca:agy-orca-1", "antigravity:orca:agy-sw", "antigravity:agy-g1",
            "orca:orca-cx-1", "orca:orca-cx-2", "orca:orca-oc-1", "orca:orca-cl-1",
            "orca:orca-ag-1", "orca:orca-ag-sw", "orca:orca-ag-g1", "orca:orca-ghost", "orca:orca-open",
        }
        assert f"codex:{cx_ghost}" not in verified
        assert verified[f"codex:{cx_active}"]["status"] == "active"
        assert verified["orca:orca-open"]["status"] == "active"
        assert verified["orca:orca-ag-1"]["title"] == "Antigravity Crashed"
        assert {u["target"] for u in sc["unverified"]} == {"orca:orca-old", f"codex:{cx_old}"}

        # Safety guards: refuse manual, active, unverified without flag, live Orca DB write, non-codex archive, current scratch
        call("clean", "--targets", "orca:orca-man", "--execute", fail=True)
        call("clean", "--targets", f"codex:{cx_active}", "--execute", fail=True)
        call("clean", "--targets", f"codex:{cx_old}", "--execute", fail=True)
        call("clean", "--agents", "orca", "--execute", fail=True)
        call("clean", "--targets", "opencode:ses_w1", "--archive", "--execute", fail=True)
        env["ORCA_CHAT_SCRATCH_DIR"] = str(scratch1)
        call("clean", "--targets", "antigravity:orca:agy-orca-1", "--execute", fail=True)
        del env["ORCA_CHAT_SCRATCH_DIR"]
        assert not log_file.exists()

        # Dry-run never mutates
        dry = json.loads(call("clean", "--agents", "codex", "--archive"))
        assert dry["execute"] is False and [r["target"] for r in dry["results"]] == [f"codex:{cx_settled}"]
        assert not log_file.exists()

        # Online full clean deletes settled CLI workers across all 4 CLIs, skips Orca DB with hint
        res = json.loads(call("clean", "--execute"))
        assert res["skipped_orca"] == 7 and all(r["status"] == "ok" for r in res["results"])
        assert not claude_worker.exists() and claude_manual.exists()
        assert not orca_agy.exists() and not scratch1.exists()
        assert shared_agy.exists() and not (shared_agy / "brain" / "agy-sw").exists() and (shared_agy / "brain" / "agy-keep").exists()

        # --include-unverified cleans aged-out codex-old, but still blocks when Orca registry is broken while running
        res_old = json.loads(call("clean", "--targets", f"codex:{cx_old}", "--include-unverified", "--execute"))
        assert res_old["results"][0]["status"] == "ok"
        orca_state.write_text(json.dumps({"fail": True}))
        call("clean", "--agents", "codex", "--include-unverified", "--execute", fail=True)

        # Offline Orca DB clean: after Orca stops, clean --agents orca --execute backs up and deletes domain workers, keeping open tab & manual chat
        lock.unlink()
        res_orca = json.loads(call("clean", "--agents", "orca", "--execute"))
        assert {r["target"] for r in res_orca["results"]} == {"orca:orca-cx-1", "orca:orca-old"}
        assert Path(res_orca["backups"][0]).is_file()
        assert not (rt_dir / "orca-cx-1.json").exists() and (rt_dir / "orca-man.json").exists()
        c = sqlite3.connect(orca_db)
        rem = {r[0] for r in c.execute("SELECT session_id FROM agent_session_records").fetchall()}
        c.close()
        assert "orca-cx-1" not in rem and "orca-old" not in rem and {"orca-open", "orca-man"} <= rem

        # Recursion guard
        env["DEV_ORCHESTRATION_WORKER"] = "1"
        call("scan", fail=True)


if __name__ == "__main__":
    test_sessions()
    print("session cleanup OK")
