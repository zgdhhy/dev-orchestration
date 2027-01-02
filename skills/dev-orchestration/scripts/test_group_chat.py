"""Offline tests for ADR-0003 out-of-tree shared event stream, @mention routing, decisions, and export."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

SCRIPTS_DIR = Path(__file__).resolve().parent
SCRIPT = str(SCRIPTS_DIR / "group_chat.py")
# Offline tests never invoke a real Orca CLI; the peer-routing test opts back in with a mock binary.
os.environ.setdefault("DEV_ORCHESTRATION_GROUP_ROUTE", "0")
TASKS_SCRIPT = str(SCRIPTS_DIR / "tasks.py")


def run_gc(*args, env=None, input_text=None, expect_code=0):
    merged_env = dict(os.environ)
    if env:
        merged_env.update(env)
    proc = subprocess.run(
        [sys.executable, "-B", SCRIPT, *args],
        input=input_text,
        text=True,
        capture_output=True,
        env=merged_env,
    )
    assert proc.returncode == expect_code, (
        f"args={args} rc={proc.returncode} expected={expect_code}\n"
        f"stdout={proc.stdout}\nstderr={proc.stderr}"
    )
    return proc.stdout


def test_event_stream_lifecycle_mentions_decisions_and_export():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        state_root = root / "state"
        repo = root / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
        (repo / "app.py").write_text("print('hi')\n", encoding="utf-8")
        subprocess.run(["git", "add", "app.py"], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)

        env = {"ORCA_GROUP_STATE_ROOT": str(state_root)}
        rev_before = subprocess.run(
            [sys.executable, "-B", TASKS_SCRIPT, "revision", "--cwd", str(repo), "--plain"],
            text=True,
            capture_output=True,
            check=True,
        ).stdout.strip()

        init_members = [
            {"id": "owner", "role": "coordinator", "agent": "antigravity", "model": "gemini-4-neon", "effort": "high", "worktree": "main", "status": "协调中"},
            {"id": "w1", "role": "worker", "agent": "opencode", "model": "DeepSeek-V4-Pro", "effort": "medium", "worktree": "wt-auth", "dispatch_id": "ctx_a1b2c3", "status": "工作中"},
        ]
        res_init = json.loads(
            run_gc(
                "--cwd", str(repo),
                "init",
                "--group-id", "auth-v2",
                "--title", "鉴权模块重构",
                "--goal", "实现 OAuth2 回调校验与回归测试",
                "--acceptance", "单测全绿且独立审计通过",
                "--risk", "standard",
                "--members-json", json.dumps(init_members, ensure_ascii=False),
                "--seed", "42",
                "--write-pointer",
                env=env,
            )
        )
        assert res_init["ok"] is True
        gdir = Path(res_init["group_dir"])
        assert gdir.is_dir()
        assert not str(gdir).startswith(str(repo))
        assert (repo / ".orca-group.json").is_file()

        # Starting another group while active must warn/refuse with exit code 2 unless --force.
        conflict = json.loads(
            run_gc("--cwd", str(repo), "init", "--title", "新任务", env=env, expect_code=2)
        )
        assert conflict["error"] == "unclosed_group"

        names = {m["id"]: m["name"] for m in res_init["members"]}
        assert names["boss"] == "老板"
        assert all(1 <= len(n) <= 3 for n in names.values())
        w1_name = names["w1"]

        # Append messages preserving '@' mentions (and ignoring emails!).
        say1 = json.loads(
            run_gc(
                "--cwd", str(repo),
                "say", "请 @{w1} 在 `wt-auth` 完成验签并联系 sec@example.com 核对。",
                "--from", "owner",
                "--rationale", "难度 medium：选用 DeepSeek-V4-Pro",
                "--evidence", "plan.py --assign ok",
                env=env,
            )
        )
        assert f"@{w1_name}" in say1["event"]["data"]["text"]
        assert "sec@example.com" in say1["event"]["data"]["text"]
        assert say1["event"]["data"]["mentions"] == ["w1"]
        assert say1["event"]["data"]["directive"] is False

        # Boss direct @mention marks directive=True for Coordinator CC.
        say2 = json.loads(
            run_gc(
                "--cwd", str(repo),
                "say", f"@{w1_name} 顺便兼容旧版 state 字段，无 <script> 风险。",
                "--from", "boss",
                env=env,
            )
        )
        assert say2["event"]["data"]["mentions"] == ["w1"]
        assert say2["event"]["data"]["directive"] is True

        # Add auditor mid-flight and post decision card.
        mem_add = json.loads(
            run_gc(
                "--cwd", str(repo),
                "member", "--id", "audit", "--role", "auditor", "--agent", "codex",
                "--model", "gpt-6.3-astra", "--effort", "high", "--dispatch-id", "ctx_d4e5f6",
                "--announce",
                env=env,
            )
        )
        assert mem_add["ok"] is True

        dec_open = json.loads(
            run_gc(
                "--cwd", str(repo),
                "decision", "--id", "dec_merge", "--title", "合入确认",
                "--text", "确认合入 wt-auth 并启动独立审计？",
                "--option", "立即合入", "--option", "继续补测",
                "--gate-id", "gate_001",
                env=env,
            )
        )
        assert dec_open["decision_id"] == "dec_merge"

        # Resolve idempotently twice.
        res_dec1 = json.loads(
            run_gc("--cwd", str(repo), "resolve", "--id", "dec_merge", "--choice", "立即合入", "--note", "按计划执行", env=env)
        )
        assert res_dec1["idempotent"] is False
        res_dec2 = json.loads(
            run_gc("--cwd", str(repo), "resolve", "--id", "dec_merge", "--choice", "继续补测", env=env)
        )
        assert res_dec2["idempotent"] is True
        assert res_dec2["decision"]["choice"] == "立即合入"

        # CRITICAL: Verify tasks.py revision is 100% untouched throughout active group chat!
        rev_after = subprocess.run(
            [sys.executable, "-B", TASKS_SCRIPT, "revision", "--cwd", str(repo), "--plain"],
            text=True,
            capture_output=True,
            check=True,
        ).stdout.strip()
        assert rev_after == rev_before, f"Revision polluted: {rev_before} != {rev_after}"

        # Standalone HTML export has inlined SVG avatars, '@' mentions preserved, escaped HTML, and resolved decision.
        html_out = root / "archive.html"
        exp_res = json.loads(
            run_gc("--cwd", str(repo), "export", "--format", "html", "--out", str(html_out), env=env)
        )
        assert exp_res["ok"] is True
        html_text = html_out.read_text(encoding="utf-8")
        assert "data:image/svg+xml;base64," in html_text
        assert f'<span class="mention r-worker">@{w1_name}</span>' in html_text
        assert "sec@example.com" in html_text
        assert "&lt;script&gt;" in html_text
        assert "✓ 立即合入" in html_text

        # Markdown fallback via --markdown shortcut preserves '@' mentions and resolved decision.
        md = run_gc("--cwd", str(repo), "--markdown", env=env)
        assert f"@{w1_name}" in md
        assert "sec@example.com" in md
        assert "立即合入 ✓" in md

        # Disband returns exact targeted dispatch IDs & worktrees and removes pointer + state on --clear.
        dis = json.loads(run_gc("--cwd", str(repo), "disband", "--clear", env=env))
        assert dis["disbanded"] is True
        assert dis["cleared"] is True
        assert dis["pointer_removed"] is True
        assert dis["cleanup_targets"]["dispatches"] == ["ctx_a1b2c3", "ctx_d4e5f6"]
        assert dis["cleanup_targets"]["worktrees"] == ["wt-auth"]
        assert "ctx_a1b2c3" in dis["cleanup_targets"]["sessions_clean_cmd"]
        assert not (repo / ".orca-group.json").exists()
        assert not gdir.exists()


def test_worktree_shared_resolution_and_concurrent_appends():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        state_root = root / "state"
        repo = root / "main-repo"
        wt = root / "child-wt"
        repo.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
        (repo / "README.md").write_text("# hi\n", encoding="utf-8")
        subprocess.run(["git", "add", "README.md"], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)
        subprocess.run(["git", "worktree", "add", "-q", "-b", "feat/a", str(wt)], cwd=repo, check=True)

        env = {"ORCA_GROUP_STATE_ROOT": str(state_root)}
        init_res = json.loads(
            run_gc(
                "--cwd", str(repo),
                "init", "--title", "并发测试",
                "--members-json", json.dumps([
                    {"id": "owner", "role": "coordinator"},
                    {"id": "w1", "role": "worker", "worktree": "feat/a"},
                ]),
                env=env,
            )
        )
        # Worker running inside child worktree resolves the exact same group_dir automatically!
        child_show = json.loads(run_gc("--cwd", str(wt), "show", env=env))
        assert child_show["group_dir"] == init_res["group_dir"]
        assert child_show["group_id"] == init_res["group_id"]

        # Concurrent multi-writer appends (long >4KB payloads) stay strictly serialized and intact.
        def post_one(idx):
            payload = f"worker-msg-{idx}-" + ("x" * 4500)
            run_gc("--cwd", str(wt), "say", payload, "--from", "w1", env=env)

        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(post_one, range(12)))

        final_state = json.loads(run_gc("--cwd", str(repo), "show", env=env))
        msgs = [m for m in final_state["messages"] if m.get("type") == "message"]
        assert len(msgs) == 12
        seqs = [m["seq"] for m in msgs]
        assert len(set(seqs)) == 12 and seqs == sorted(seqs)


def test_stats_subcommand():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        state_root = root / "state"
        repo = root / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
        (repo / "app.py").write_text("print('hi')\n", encoding="utf-8")
        subprocess.run(["git", "add", "app.py"], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)

        env = {"ORCA_GROUP_STATE_ROOT": str(state_root)}

        # Empty/missing group dir -> zero-value stats, no error.
        stats_empty = json.loads(run_gc("--cwd", str(repo), "stats", env=env))
        assert stats_empty["active"] is False
        assert stats_empty["group_id"] is None
        assert stats_empty["last_seq"] == 0
        assert stats_empty["messages"] == {"total": 0, "by_type": {"message": 0, "system": 0, "decision": 0}}
        assert stats_empty["decisions"] == {"total": 0, "open": 0, "resolved": 0, "avg_resolution_seconds": None}
        assert stats_empty["top_mentions"] == []
        assert stats_empty["dispatches"] == []
        assert stats_empty["worktrees"] == []
        assert stats_empty["by_member"] == {}
        assert stats_empty["dispatches_count"] == 0
        assert stats_empty["worktrees_count"] == 0
        assert stats_empty["handoffs"] == []
        assert set(stats_empty["by_role"]) == {"boss", "coordinator", "advisor", "worker", "auditor", "unknown"}
        assert all(v == 0 for v in stats_empty["by_role"].values())

        # Initialize a multi-role group (boss is auto-added; include member id 'example' to guard internationalized emails).
        init_members = [
            {"id": "coord", "role": "coordinator"},
            {"id": "w1", "role": "worker"},
            {"id": "w2", "role": "worker"},
            {"id": "adv", "role": "advisor"},
            {"id": "aud", "role": "auditor"},
            {"id": "example", "role": "worker"},
        ]
        res_init = json.loads(run_gc(
            "--cwd", str(repo), "init",
            "--group-id", "stats-demo",
            "--title", "统计测试",
            "--members-json", json.dumps(init_members, ensure_ascii=False),
            "--seed", "7",
            env=env,
        ))
        assert res_init["ok"] is True
        names = {m["id"]: m["name"] for m in res_init["members"]}
        w1_name, w2_name = names["w1"], names["w2"]

        # Multi-role messages: @{id} expansion, @name, ASCII & CJK-local-part email non-mentions.
        run_gc("--cwd", str(repo), "say", "请 @{w1} 处理，抄送 ops@example.com 和 用户@example.com", "--from", "coord", env=env)
        run_gc("--cwd", str(repo), "say", f"@{w2_name} 帮忙 review", "--from", "w1", env=env)
        run_gc("--cwd", str(repo), "say", "@{w1} 再看一眼", "--from", "adv", env=env)
        run_gc("--cwd", str(repo), "say", "审计通过", "--from", "aud", env=env)

        # Unregistered sender (decision card) lands in the `unknown` bucket.
        run_gc("--cwd", str(repo), "decision", "--from", "ghost", "--title", "决策",
               "--text", "是否合并", "--option", "是", "--option", "否", env=env)

        # Decisions: one resolved, one left open (no double counting with messages).
        run_gc("--cwd", str(repo), "decision", "--id", "dec_go", "--from", "coord",
               "--title", "上线确认", "--text", "是否上线", "--option", "上线", "--option", "回滚", env=env)
        run_gc("--cwd", str(repo), "resolve", "--id", "dec_go", "--choice", "上线", env=env)

        stats = json.loads(run_gc("--cwd", str(repo), "stats", env=env))
        assert stats["group_id"] == "stats-demo"
        assert stats["title"] == "统计测试"
        assert stats["active"] is True
        assert stats["disbanded"] is False
        assert stats["messages"] == {"total": 6, "by_type": {"message": 4, "system": 0, "decision": 2}}
        assert stats["by_role"] == {
            "boss": 0, "coordinator": 2, "advisor": 1, "worker": 1, "auditor": 1, "unknown": 1,
        }
        assert stats["top_mentions"] == [
            {"id": "w1", "name": w1_name, "count": 2},
            {"id": "w2", "name": w2_name, "count": 1},
        ]
        assert stats["decisions"]["total"] == 2
        assert stats["decisions"]["open"] == 1
        assert stats["decisions"]["resolved"] == 1
        assert isinstance(stats["decisions"]["avg_resolution_seconds"], (int, float))
        assert stats["decisions"]["avg_resolution_seconds"] >= 0
        assert stats["by_member"] == {"coord": 2, "w1": 1, "adv": 1, "aud": 1, "ghost": 1}
        assert stats["dispatches"] == []
        assert stats["worktrees"] == []
        assert stats["dispatches_count"] == 0
        assert stats["worktrees_count"] == 0
        assert stats["handoffs"] == []

        # Handoff artifacts: write fields, read back, reject unknown/invalid members.
        hw = json.loads(run_gc(
            "--cwd", str(repo), "handoff", "--member", "w1",
            "--done", "完成接口", "--next", "补单测", "--blockers", "等待契约确认",
            "--key-files", "app.py", "--tests", "pytest -q (12 passed)",
            env=env,
        ))
        assert hw["ok"] is True and hw["bytes"] > 0
        hw_path = Path(hw["path"])
        assert hw_path.is_file() and hw_path.parent.name == "handoff"
        shown = json.loads(run_gc("--cwd", str(repo), "handoff", "--member", "w1", "--show", env=env))
        assert shown["ok"] is True
        for needle in ("完成接口", "补单测", "等待契约确认", "app.py", "pytest -q (12 passed)"):
            assert needle in shown["content"]
        missing = json.loads(run_gc("--cwd", str(repo), "handoff", "--member", "w2", "--show", env=env, expect_code=2))
        assert missing["error"] == "missing_handoff"
        run_gc("--cwd", str(repo), "handoff", "--member", "ghost", "--done", "x", env=env, expect_code=1)
        run_gc("--cwd", str(repo), "handoff", "--member", "../evil", "--done", "x", env=env, expect_code=1)
        run_gc("--cwd", str(repo), "handoff", "--member", "w1", env=env, expect_code=1)
        stats_h = json.loads(run_gc("--cwd", str(repo), "stats", env=env))
        assert stats_h["handoffs"] == ["w1"]

        # --top limits the mention leaderboard.
        stats_top1 = json.loads(run_gc("--cwd", str(repo), "stats", "--top", "1", env=env))
        assert len(stats_top1["top_mentions"]) == 1
        assert stats_top1["top_mentions"][0] == {"id": "w1", "name": w1_name, "count": 2}

        # Re-init resets the stream cleanly.
        res_reinit = json.loads(run_gc(
            "--cwd", str(repo), "init",
            "--group-id", "stats-demo",
            "--title", "重置后",
            "--members-json", json.dumps([{"id": "w1", "role": "worker", "name": "小一"}]),
            "--force",
            env=env,
        ))
        assert res_reinit["ok"] is True
        stats_reset = json.loads(run_gc("--cwd", str(repo), "stats", env=env))
        assert stats_reset["group_id"] == "stats-demo"
        assert stats_reset["title"] == "重置后"
        assert stats_reset["active"] is True
        assert stats_reset["messages"]["total"] == 0
        assert stats_reset["decisions"] == {"total": 0, "open": 0, "resolved": 0, "avg_resolution_seconds": None}
        assert stats_reset["top_mentions"] == []

        # Stats after disband (without --clear) keeps the disbanded stream.
        run_gc("--cwd", str(repo), "say", "最后一次汇报", "--from", "w1", env=env)
        dis = json.loads(run_gc("--cwd", str(repo), "disband", "--by", "boss", env=env))
        assert dis["disbanded"] is True
        assert dis["cleared"] is False
        stats_after = json.loads(run_gc("--cwd", str(repo), "stats", env=env))
        assert stats_after["active"] is False
        assert stats_after["disbanded"] is True
        assert stats_after["group_id"] == "stats-demo"
        assert stats_after["title"] == "重置后"
        assert stats_after["messages"] == {"total": 2, "by_type": {"message": 1, "system": 1, "decision": 0}}
        # Disbanded groups are read-only for every mutating CLI subcommand.
        for bad in (
            ("say", "解散后消息", "--from", "w1"),
            ("handoff", "--member", "w1", "--done", "x"),
            ("decision", "--title", "t", "--text", "x", "--option", "y"),
            ("brief", "--summary", "x"),
            ("member", "--id", "w9", "--role", "worker"),
        ):
            run_gc("--cwd", str(repo), *bad, env=env, expect_code=1)
        stats_after_guard = json.loads(run_gc("--cwd", str(repo), "stats", env=env))
        assert stats_after_guard["messages"] == stats_after["messages"]


def test_stability_guards():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        state_root = root / "state"
        repo = root / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
        (repo / "app.py").write_text("print('hi')\n", encoding="utf-8")
        subprocess.run(["git", "add", "app.py"], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)
        env = {"ORCA_GROUP_STATE_ROOT": str(state_root)}
        init = json.loads(run_gc(
            "--cwd", str(repo), "init", "--group-id", "stability", "--title", "稳定性",
            "--members-json", json.dumps([{"id": "owner", "role": "coordinator"}, {"id": "w1", "role": "worker"}], ensure_ascii=False),
            env=env,
        ))
        gdir = Path(init["group_dir"])
        events = gdir / "events.jsonl"

        # Stale lock left by a crashed process is reclaimed instead of failing closed.
        import filelock
        lock_path = filelock.group_lock_path(gdir)
        assert lock_path.name.startswith("dev-orchestration-group-")
        lock_path.write_text(json.dumps({"pid": 999999999, "ts": 0, "token": "dead"}), encoding="utf-8")
        if filelock.uses_flock():
            with filelock._group_lockfile(gdir):
                assert lock_path.exists()
            assert not lock_path.exists()
        else:
            run_gc("--cwd", str(repo), "say", "锁恢复后写入", "--from", "w1", env=env)
            assert not lock_path.exists()

        # A live lock is respected (fail-closed) while held by the current process.
        with filelock.group_lock(gdir):
            run_gc("--cwd", str(repo), "say", "被锁阻塞", "--from", "w1", env=env, expect_code=1)
        run_gc("--cwd", str(repo), "say", "锁释放后写入", "--from", "w1", env=env)

        # Truncated tail line is rejected instead of corrupting the stream.
        original = events.read_bytes()
        events.write_bytes(original + b'{"broken":')
        run_gc("--cwd", str(repo), "say", "截断后写入", "--from", "w1", env=env, expect_code=1)
        events.write_bytes(original)

        # Missing trailing newline is repaired before appending a new event.
        events.write_bytes(original.rstrip(b"\n"))
        run_gc("--cwd", str(repo), "say", "补换行后写入", "--from", "w1", env=env)
        lines = [ln for ln in events.read_text(encoding="utf-8").split("\n") if ln.strip()]
        for ln in lines:
            json.loads(ln)

        # Disband is enforced inside the lock; rename remains allowed on disbanded groups.
        run_gc("--cwd", str(repo), "disband", env=env)
        from group_stream import append_event
        try:
            append_event(gdir, "msg.post", {"from": "w1", "text": "x"})
        except ValueError:
            pass
        else:
            raise AssertionError("append_event must refuse writes to a disbanded group")
        run_gc("--cwd", str(repo), "rename", "已解散改名", env=env)


def test_peer_mention_routing():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        state_root = root / "state"
        repo = root / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
        (repo / "app.py").write_text("print('hi')\n", encoding="utf-8")
        subprocess.run(["git", "add", "app.py"], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)

        log = root / "orca.log"
        mock_cli = root / "mock-orca"
        mock_cli.write_text(
            "#!" + sys.executable + "\n"
            "import json, os, sys\n"
            "with open(os.environ['MOCK_ORCA_LOG'], 'a', encoding='utf-8') as fh:\n"
            "    fh.write(json.dumps(sys.argv[1:]) + '\\n')\n"
            "print(json.dumps({'ok': True}))\n",
            encoding="utf-8",
        )
        mock_cli.chmod(0o700)

        env = {
            "ORCA_GROUP_STATE_ROOT": str(state_root),
            "DEV_ORCHESTRATION_GROUP_ROUTE": "1",
            "ORCA_CLI_COMMAND": str(mock_cli),
            "MOCK_ORCA_LOG": str(log),
        }
        members = [
            {"id": "owner", "role": "coordinator", "name": "林深", "dispatch_id": "ctx_lead01"},
            {"id": "w1", "role": "worker", "name": "夏禾", "dispatch_id": "ctx_work01"},
            {"id": "w2", "role": "worker", "name": "周予", "dispatch_id": "ctx_work02"},
        ]
        run_gc("--cwd", str(repo), "init", "--group-id", "peer-demo", "--title", "协作测试",
               "--members-json", json.dumps(members, ensure_ascii=False), "--seed", "3", env=env)

        # Worker-to-worker @mention: direct delivery to the peer plus a non-interrupt CC to the Coordinator.
        res = json.loads(run_gc("--cwd", str(repo), "say", "@{w2} 请确认接口字段", "--from", "w1", env=env))
        assert [r["target_member_id"] for r in res["routing"]] == ["w2", "owner"]
        assert all(r["mode"] == "orchestration" and r["status"] == "delivered" for r in res["routing"])
        calls = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
        assert len(calls) == 2
        assert calls[0][:4] == ["orchestration", "send", "--environment", "local"]
        assert calls[0][calls[0].index("--to") + 1] == "dispatch:ctx_work02"
        assert "--interrupt" not in calls[0]
        assert calls[1][calls[1].index("--to") + 1] == "dispatch:ctx_lead01"

        # Boss messages are routed by the plugin router, not duplicated here.
        boss = json.loads(run_gc("--cwd", str(repo), "say", "@{w1} 请看下", "--from", "boss", env=env))
        assert boss["routing"] == []

        # Unaddressable peers are skipped without receipts.
        run_gc("--cwd", str(repo), "member", "--id", "w3", "--role", "worker", "--name", "白露", env=env)
        skip = json.loads(run_gc("--cwd", str(repo), "say", "@{w3} 帮个忙", "--from", "w1", env=env))
        assert skip["routing"] == []
        assert len(log.read_text(encoding="utf-8").splitlines()) == 2


def test_brief_rename_archive_and_session_capture():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        state_root = root / "state"
        repo = root / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=repo, check=True)
        subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
        (repo / "a.txt").write_text("hi\n", encoding="utf-8")
        subprocess.run(["git", "add", "a.txt"], cwd=repo, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)

        env = {"ORCA_GROUP_STATE_ROOT": str(state_root), "ORCA_AGENT_SESSION_ID": "sess-auto-99"}
        init1 = json.loads(run_gc(
            "--cwd", str(repo), "init",
            "--group-id", "grp-one", "--title", "一期群",
            "--background", "需要解决老流程不可见问题",
            "--goal", "上线群聊透明化",
            "--scope", "前端与脚本",
            "--phase", "需求对齐",
            "--members-json", json.dumps([{"id": "owner", "role": "coordinator", "duty": "统筹"}], ensure_ascii=False),
            env=env,
        ))
        assert init1["ok"] is True
        coord = next(m for m in init1["members"] if m["id"] == "owner")
        assert coord["session_id"] == "sess-auto-99"
        assert coord["duty"] == "统筹"

        run_gc("--cwd", str(repo), "brief", "--phase", "已交付", "--summary", "一期已全部完成", env=env)
        run_gc("--cwd", str(repo), "rename", "一期群（正式名）", env=env)
        st1 = json.loads(run_gc("--cwd", str(repo), "show", env=env))
        assert st1["title"] == "一期群（正式名）"
        assert st1["background"] == "需要解决老流程不可见问题"
        assert st1["phase"] == "已交付"
        assert st1["summary"] == "一期已全部完成"

        run_gc("--cwd", str(repo), "disband", env=env)
        # Starting a second group archives the first group under archive/ instead of deleting it.
        init2 = json.loads(run_gc("--cwd", str(repo), "init", "--group-id", "grp-two", "--title", "二期群", env=env))
        assert init2["archived_previous_dir"] is not None
        assert (Path(init2["archived_previous_dir"]) / "events.jsonl").is_file()


if __name__ == "__main__":
    test_event_stream_lifecycle_mentions_decisions_and_export()
    test_worktree_shared_resolution_and_concurrent_appends()
    test_stats_subcommand()
    test_brief_rename_archive_and_session_capture()
    test_peer_mention_routing()
    test_stability_guards()
    print("group chat stream & exporter OK")
