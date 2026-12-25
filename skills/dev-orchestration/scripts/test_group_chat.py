import json
import subprocess
import sys
import tempfile
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
SCRIPT = str(SCRIPTS_DIR / "group_chat.py")


def run_gc(payload, *args):
    proc = subprocess.run(
        [sys.executable, "-B", SCRIPT, *args],
        input=json.dumps(payload, ensure_ascii=False),
        text=True,
        capture_output=True,
    )
    assert proc.returncode == 0, f"group_chat.py failed: {proc.stderr}"
    return proc.stdout


def sample_spec(msg_count=4, *, lang=None, group_id="demo-auth"):
    members = [
        {"id": "boss", "role": "老板"},
        {"id": "owner", "role": "主控", "agent": "antigravity", "model": "gemini-4-neon", "effort": "high", "worktree": "main", "status": "协调中"},
        {"id": "advisor", "role": "advisor", "agent": "codex", "model": "gpt-6.3-astra", "effort": "high", "worktree": "current", "tag": "read-only", "status": "已交付"},
        {"id": "w1", "role": "worker", "agent": "opencode", "model": "DeepSeek-V4-Pro", "effort": "medium", "worktree": "wt-auth", "status": "工作中"},
        {"id": "audit", "role": "auditor", "agent": "antigravity", "model": "gemini-helium", "effort": "medium", "worktree": "current", "tag": "independent"},
    ]
    base_msgs = [
        {"type": "system", "text": "主控 {owner} 拉入 {advisor}（参谋）与 {w1}（执行）加入项目群"},
        {
            "from": "owner",
            "text": "请 @{w1} 在 `wt-auth` 完成回调验签。",
            "rationale": {
                "summary": "选模与分工依据",
                "items": ["难度 medium：选用 `DeepSeek-V4-Pro` 兼顾后端推理与低额度消耗", "单路改代码，后续并入前由独立审计核验"],
            },
        },
        {"from": "boss", "text": "同意方案，顺便确保兼容旧回调参数。"},
        {"from": "w1", "text": "已完成验签实现与单测，无 `<script>` 注入风险。", "evidence": ["✓ pytest tests/test_auth.py (12/12)"], "meta": "✓ 已交付"},
    ]
    msgs = list(base_msgs)
    idx = 0
    while len(msgs) < msg_count:
        idx += 1
        msgs.append({"from": "audit" if idx % 2 else "owner", "text": f"第 {idx} 条补充核验记录 {{w1}}"})
    spec = {
        "group_id": group_id,
        "title": "项目群 · 鉴权模块重构",
        "goal": "实现 OAuth2 回调校验与回归测试",
        "acceptance": "12 条单测通过且独立审计通过",
        "risk": "standard",
        "members": members,
        "messages": msgs[:msg_count],
        "pending": {"label": "等待拍板", "text": "确认合入 wt-auth", "options": ["立即合入", "继续补测"]},
    }
    if lang:
        spec["lang"] = lang
    return spec


def test_html_render_and_incremental_avatar_reuse():
    with tempfile.TemporaryDirectory() as tmp:
        spec = sample_spec(msg_count=4)
        res1 = json.loads(run_gc(spec, "--out", tmp, "--file", "round1.html"))
        assert res1["file"] == "round1.html"
        assert res1["folded_count"] == 0
        assert res1["visible_count"] == 4
        assert '::orca-visual{file="round1.html"' in res1["visual_tag"]
        assert all(not a["reused"] for a in res1["avatars"])

        html_text = (Path(tmp) / "round1.html").read_text(encoding="utf-8")
        # Orca visual hygiene: no <script>, no 100vh, no :root token override
        assert "<script" not in html_text
        assert "100vh" not in html_text
        assert ":root" not in html_text
        # Safety: raw <script> in message text must be escaped
        assert "&lt;script&gt;" in html_text
        # Auto-generated short names <= 3 chars and unique (boss defaults to '老板')
        names_r1 = {a["id"]: a["name"] for a in res1["avatars"]}
        assert all(1 <= len(n) <= 3 for n in names_r1.values()), names_r1
        assert names_r1["boss"] == "老板"
        assert len(set(names_r1.values())) == 5
        w1_name = names_r1["w1"]

        # Core features: boss aligned right (no model/effort pill), coordinator aligned left, rationale fold, status strip, no '@'
        assert 'class="msg boss"' in html_text
        assert 'class="av-pill r-owner">主控</span>' in html_text
        assert 'class="msg coordinator"' in html_text
        # Top project-group header removed; compact IM topbar + pinned announcement title != goal; no disband button in inline mode
        assert 'class="group-header"' not in html_text
        assert 'class="chat-topbar"' in html_text
        assert 'class="status-footer"' in html_text
        assert 'class="st-pills"' in html_text
        assert html_text.index('class="stream"') < html_text.index('class="status-footer"')
        assert '<span class="pinned-txt">鉴权模块重构</span>' in html_text
        assert "disband-btn" not in html_text
        assert '<details class="rationale"' in html_text
        assert "选模与分工依据" in html_text
        body_html = html_text.split("<body", 1)[1]
        assert "@" not in body_html
        assert f'<span class="member-ref">{w1_name}</span>' in html_text
        assert '<span class="model-combo"><span>DeepSeek-V4-Pro</span><span class="sep">/</span><span>medium</span></span>' in html_text
        assert '<span class="model-combo"><span>gemini-4-neon</span><span class="sep">/</span><span class="eff-high">high</span></span>' in html_text
        assert '<span class="wt-tag">' in html_text and "<span>wt-auth</span>" in html_text
        assert 'fill="currentColor"' in html_text
        assert 'src="antigravity.svg"' in html_text
        assert (Path(tmp) / "antigravity.svg").is_file()
        assert (Path(tmp) / "codex.svg").is_file()
        assert '<details class="history-fold"' not in html_text

        # Snapshot existing owner avatar bytes & nickname, add a new worker mid-project, verify old faces & names stay stable
        owner_av = next(a["file"] for a in res1["avatars"] if a["id"] == "owner")
        owner_svg_before = (Path(tmp) / owner_av).read_text(encoding="utf-8")

        spec["members"].append(
            {"id": "w2", "role": "worker", "agent": "codex", "model": "gpt-6.2-sol", "effort": "medium", "tag": "wt-ui"}
        )
        spec["messages"].append({"from": "w2", "text": "已接手前端联调。"})
        res2 = json.loads(run_gc(spec, "--out", tmp, "--file", "round2.html"))
        by_id = {a["id"]: a for a in res2["avatars"]}
        assert by_id["owner"]["reused"] is True
        assert by_id["owner"]["name"] == names_r1["owner"]
        assert by_id["w1"]["reused"] is True
        assert by_id["w1"]["name"] == names_r1["w1"]
        assert by_id["w2"]["reused"] is False
        assert 1 <= len(by_id["w2"]["name"]) <= 3
        assert by_id["w2"]["name"] not in set(names_r1.values())
        assert (Path(tmp) / owner_av).read_text(encoding="utf-8") == owner_svg_before
        assert (Path(tmp) / by_id["w2"]["file"]).is_file()


def test_long_thread_folding_and_english_mode():
    with tempfile.TemporaryDirectory() as tmp:
        # 11 messages (> default fold_after=8) triggers native <details> folding
        long_spec = sample_spec(msg_count=11)
        res = json.loads(run_gc(long_spec, "--out", tmp, "--file", "long.html"))
        assert res["folded_count"] > 0
        assert res["folded_count"] + res["visible_count"] == 11
        html_text = (Path(tmp) / "long.html").read_text(encoding="utf-8")
        assert '<details class="history-fold"' in html_text
        assert f"展开早期 {res['folded_count']} 条群聊记录" in html_text

        # --fold-after 0 disables history folding (rationale <details> still allowed)
        res_flat = json.loads(run_gc(long_spec, "--out", tmp, "--file", "flat.html", "--fold-after", "0"))
        assert res_flat["folded_count"] == 0
        assert '<details class="history-fold"' not in (Path(tmp) / "flat.html").read_text(encoding="utf-8")

        # English auto-detection
        en_spec = {
            "group_id": "en-release",
            "title": "Project Group · API Migration",
            "goal": "Migrate v1 endpoints to v2",
            "acceptance": "All contract tests green",
            "risk": "high",
            "members": [
                {"id": "lead", "role": "coordinator", "agent": "antigravity", "name": "Lead"},
                {"id": "dev", "role": "worker", "agent": "codex", "name": "gpt-6.2-sol"},
            ],
            "messages": [{"from": "lead", "text": "Kickoff @gpt-6.2-sol"}] + [
                {"from": "dev", "text": f"Milestone {i}"} for i in range(9)
            ],
        }
        res_en = json.loads(run_gc(en_spec, "--out", tmp, "--file", "en.html"))
        en_html = (Path(tmp) / "en.html").read_text(encoding="utf-8")
        assert 'lang="en"' in en_html
        assert '<span class="pinned-tag">Pinned</span>' in en_html
        assert "Risk · High" in en_html
        assert f"Show {res_en['folded_count']} earlier group updates" in en_html


def test_markdown_fallback():
    spec = sample_spec(msg_count=4)
    md = run_gc(spec, "--markdown")
    assert "📌 置顶群公告 · 项目群 · 鉴权模块重构" in md
    assert "风险：中" in md
    assert "@" not in md
    assert "{w1}" not in md and "{owner}" not in md
    assert "**选模与分工依据**:" in md
    assert "**老板**：同意方案，顺便确保兼容旧回调参数。" in md
    assert "opencode · DeepSeek-V4-Pro/medium · wt-auth · ✓ 已交付" in md
    assert "✓ pytest tests/test_auth.py (12/12)" in md
    assert "**等待拍板**：确认合入 wt-auth" in md


def test_delta_continuation_and_fixed_boss_avatar():
    with tempfile.TemporaryDirectory() as tmp:
        spec = sample_spec(msg_count=2, group_id="stream-alpha")
        r1 = json.loads(run_gc(spec, "--out", tmp, "--view", "full", "--file", "r1.html"))
        assert r1["view"] == "full"
        assert r1["next_since"] == 2
        assert r1["message_count"] == 2

        # Boss intervenes in main chat -> coordinator logs boss + worker response in same state JSON, renders delta from since=2
        spec["messages"].append({"from": "boss", "text": "顺便兼容旧版回调参数"})
        spec["messages"].append({"from": "w1", "text": "收到，已完成兼容并跑通 14 条单测。", "evidence": "✓ pytest (14/14)"})
        r2 = json.loads(run_gc(spec, "--out", tmp, "--view", "delta", "--since", str(r1["next_since"]), "--file", "r2.html"))
        assert r2["view"] == "delta"
        assert r2["message_count"] == 1  # boss echo omitted in delta by default
        assert r2["total_messages"] == 4
        assert r2["next_since"] == 4
        assert all(a["reused"] for a in r2["avatars"])

        delta_html = (Path(tmp) / "r2.html").read_text(encoding="utf-8")
        assert "<script" not in delta_html
        assert 'class="group-shell delta-shell"' in delta_html
        assert 'class="chat-topbar"' not in delta_html
        assert 'class="pinned"' not in delta_html
        assert 'class="msg boss"' not in delta_html
        assert "顺便兼容旧版回调参数" not in delta_html
        assert "已完成兼容并跑通 14 条单测" in delta_html
        assert 'class="status-footer"' in delta_html

        # Delta Markdown also omits pinned header and boss echo
        delta_md = run_gc(spec, "--markdown", "--view", "delta", "--since", "2")
        assert "📌 置顶群公告" not in delta_md
        assert "顺便兼容旧版回调参数" not in delta_md
        assert "已完成兼容并跑通 14 条单测" in delta_md
        assert "> **状态**：" in delta_md

        # Closeout full archive renders complete history WITH right-aligned boss directive
        r3 = json.loads(run_gc(spec, "--out", tmp, "--view", "full", "--file", "closeout.html"))
        full_html = (Path(tmp) / "closeout.html").read_text(encoding="utf-8")
        assert "<script" not in full_html
        assert 'class="chat-topbar"' in full_html
        assert 'class="pinned"' in full_html
        assert 'class="msg boss"' in full_html
        assert "顺便兼容旧版回调参数" in full_html

        # Fixed boss avatar is byte-identical across distinct group IDs
        spec_b = sample_spec(msg_count=2, group_id="stream-beta")
        run_gc(spec_b, "--out", tmp, "--view", "full")
        assert (Path(tmp) / "gc-stream-alpha-boss.svg").read_text(encoding="utf-8") == (
            Path(tmp) / "gc-stream-beta-boss.svg"
        ).read_text(encoding="utf-8")


def test_strip_at_after_cjk_preserves_emails():
    sys.path.insert(0, str(SCRIPTS_DIR))
    import group_chat

    members = {"w1": {"name": "夏禾"}}
    assert "@" not in group_chat.format_rich_text("请@{w1}处理", members)
    assert "@" not in group_chat.normalize_message_text("请@{w1}处理", members)
    assert "@" not in group_chat.format_rich_text("找@夏禾确认", members)
    assert "@" not in group_chat.format_rich_text("接手后）@{w1}跟进", members)
    assert "@" not in group_chat.normalize_message_text("接手后）@{w1}跟进", members)
    assert "user@example.com" in group_chat.format_rich_text("联系 user@example.com 核对", members)
    assert "用户@example.com" in group_chat.format_rich_text("请联系 用户@example.com", members)
    assert "用户@example.com" in group_chat.normalize_message_text("请联系 用户@example.com", members)
    spec = sample_spec(msg_count=2)
    spec["messages"][1]["card"] = {"title": "核对", "items": ["Ask @{w1} now"]}
    md = run_gc(spec, "--markdown")
    assert "@" not in md and "{w1}" not in md and "Ask " in md


if __name__ == "__main__":
    test_html_render_and_incremental_avatar_reuse()
    test_long_thread_folding_and_english_mode()
    test_markdown_fallback()
    test_delta_continuation_and_fixed_boss_avatar()
    test_strip_at_after_cjk_preserves_emails()
    print("group chat renderer OK")
