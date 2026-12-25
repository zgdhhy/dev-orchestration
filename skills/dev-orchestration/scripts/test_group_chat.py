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
        {"id": "owner", "role": "群主", "agent": "antigravity", "model": "gemini-4-neon", "effort": "high", "worktree": "main"},
        {"id": "advisor", "role": "advisor", "agent": "codex", "model": "gpt-6.3-astra", "effort": "high", "worktree": "current", "tag": "read-only"},
        {"id": "w1", "role": "worker", "agent": "opencode", "model": "DeepSeek-V4-Pro", "effort": "medium", "worktree": "wt-auth"},
        {"id": "audit", "role": "auditor", "agent": "antigravity", "model": "gemini-helium", "effort": "medium", "worktree": "current", "tag": "independent"},
    ]
    base_msgs = [
        {"type": "system", "text": "群主 {owner} 拉入 {advisor}（参谋）与 {w1}（执行）加入项目群"},
        {"from": "owner", "text": "请 @{w1} 在 `wt-auth` 完成回调验签。"},
        {"from": "advisor", "text": "建议先锁定 state 校验契约，避开重放攻击。", "card": {"title": "共享契约", "items": ["`state` 单次有效", "超时 5 分钟"]}},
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
        # Auto-generated short names <= 3 chars and unique
        names_r1 = {a["id"]: a["name"] for a in res1["avatars"]}
        assert all(1 <= len(n) <= 3 for n in names_r1.values()), names_r1
        assert len(set(names_r1.values())) == 4
        w1_name = names_r1["w1"]

        # Core features: owner aligned right, icon + name + combined model/effort pill + worktree badge, no '@'
        assert 'class="msg owner"' in html_text
        assert "@" not in html_text
        assert f'<span class="member-ref">{w1_name}</span>' in html_text
        assert '<span class="model-combo"><span>DeepSeek-V4-Pro</span><span class="sep">/</span><span>medium</span></span>' in html_text
        assert '<span class="model-combo"><span>gpt-6.3-astra</span><span class="sep">/</span><span class="eff-high">high</span></span>' in html_text
        assert '<span class="wt-tag">' in html_text and "<span>wt-auth</span>" in html_text
        assert 'fill="currentColor"' in html_text
        assert 'src="antigravity.svg"' in html_text
        assert (Path(tmp) / "antigravity.svg").is_file()
        assert (Path(tmp) / "codex.svg").is_file()
        assert "<details" not in html_text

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
        assert '<details class="history-fold">' in html_text
        assert f"展开早期 {res['folded_count']} 条群聊记录" in html_text

        # --fold-after 0 disables folding
        res_flat = json.loads(run_gc(long_spec, "--out", tmp, "--file", "flat.html", "--fold-after", "0"))
        assert res_flat["folded_count"] == 0
        assert "<details" not in (Path(tmp) / "flat.html").read_text(encoding="utf-8")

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
        assert "📌 Pinned" in en_html
        assert "Risk: High" in en_html
        assert f"Show {res_en['folded_count']} earlier group updates" in en_html


def test_markdown_fallback():
    spec = sample_spec(msg_count=4)
    md = run_gc(spec, "--markdown")
    assert "📌 置顶群公告 · 项目群 · 鉴权模块重构" in md
    assert "风险：中" in md
    assert "@" not in md
    assert "{w1}" not in md and "{owner}" not in md
    assert "opencode · DeepSeek-V4-Pro/medium · wt-auth · ✓ 已交付" in md
    assert "✓ pytest tests/test_auth.py (12/12)" in md
    assert "**等待拍板**：确认合入 wt-auth" in md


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
    test_strip_at_after_cjk_preserves_emails()
    print("group chat renderer OK")
