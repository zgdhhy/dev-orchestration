import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path


def test_review_policy():
    from tasks import verdict

    required = ["Code Review", "Acceptance Testing", "Windows smoke test"]
    gate = dict(kind="code", required=required, developers=["author"], revision="r1")
    checks = {key: dict(status="pass", evidence="verified") for key in required}
    report = dict(checks=checks, reviewer="reader", revision="r1", findings=[])

    for extra in ({"status": "fail"}, {"status": "blocked"}, {}):
        checks["Optional lint"] = extra
        assert verdict(gate, report) == "pass"
    for severity in ("P2", "P3", "P1", "P0"):
        finding = dict(severity=severity, detail="finding from additional inspection")
        if severity in ("P0", "P1"):
            finding.update(evidence="reproduced in test log", fix="guard the null input")
        report["findings"] = [finding]
        assert verdict(gate, report) == ("fail" if severity in ("P0", "P1") else "pass")
    for missing in ("evidence", "fix"):
        incomplete = dict(severity="P1", detail="blocking defect", evidence="reproduced", fix="add guard")
        incomplete.pop(missing)
        report["findings"] = [incomplete]
        try:
            verdict(gate, report)
        except ValueError:
            pass
        else:
            raise AssertionError(f"P1 finding without {missing} must be rejected")
    report["findings"] = []

    checks["Windows smoke test"] = dict(status="na", evidence="macOS host without a Windows runner")
    assert verdict(gate, report) == "pass"
    skipped = {key: dict(status="na", evidence="no runner available") for key in required}
    assert verdict(gate, dict(report, checks=skipped)) == "unverified"
    assert verdict(gate, dict(report, checks=skipped, findings=[dict(severity="P0", detail="data loss", evidence="reproduced", fix="rollback")])) == "fail"
    for status in ("pass", "na"):
        for evidence in (None, "", "  ", 1):
            checks["Windows smoke test"] = dict(status=status, evidence=evidence)
            assert verdict(gate, report) == "unverified"
    for status in ("blocked", "unknown"):
        checks["Windows smoke test"] = dict(status=status, evidence="not executed")
        assert verdict(gate, report) == "unverified"
    checks["Acceptance Testing"] = dict(status="fail", evidence="regression reproduced")
    assert verdict(gate, report) == "fail"


def test_revision():
    script = str(Path(__file__).resolve().with_name("tasks.py"))

    def run_rev(*opts, cwd):
        proc = subprocess.run(
            [sys.executable, "-B", script, "revision", *opts],
            cwd=cwd,
            text=True,
            capture_output=True,
        )
        assert proc.returncode == 0, proc.stderr
        return proc.stdout.strip()

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        # Non-git directory hashes files deterministically.
        empty = json.loads(run_rev(cwd=root))
        assert empty == {"kind": "files", "revision": "files.empty", "file_count": 0}
        (root / "doc.md").write_text("v1\n", encoding="utf-8")
        r_file_1 = json.loads(run_rev(cwd=root))
        assert r_file_1["kind"] == "files" and r_file_1["file_count"] == 1
        assert run_rev("--plain", cwd=root) == r_file_1["revision"]
        (root / "doc.md").write_text("v2\n", encoding="utf-8")
        r_file_2 = json.loads(run_rev(cwd=root))
        assert r_file_2["revision"] != r_file_1["revision"]

        # Git repository tracks clean HEAD, staged edits, unstaged edits, and untracked files.
        git_env = dict(
            os.environ,
            GIT_AUTHOR_NAME="Test",
            GIT_AUTHOR_EMAIL="test@example.com",
            GIT_COMMITTER_NAME="Test",
            GIT_COMMITTER_EMAIL="test@example.com",
        )

        def git(*args):
            proc = subprocess.run(["git", *args], cwd=root, env=git_env, text=True, capture_output=True)
            assert proc.returncode == 0, proc.stderr
            return proc.stdout.strip()

        git("init")
        unborn = json.loads(run_rev(cwd=root))
        assert unborn["kind"] == "git" and unborn["head"] == "unborn" and unborn["dirty"] is True

        git("add", "doc.md")
        git("commit", "-m", "initial")
        head = git("rev-parse", "HEAD")
        clean = json.loads(run_rev(cwd=root))
        assert clean == {"kind": "git", "revision": head, "head": head, "dirty": False}

        # Untracked file changes revision deterministically.
        (root / "notes.txt").write_text("draft 1\n", encoding="utf-8")
        dirty_1 = json.loads(run_rev(cwd=root))
        assert dirty_1["dirty"] is True and dirty_1["revision"].startswith(head + "+dirty.")
        assert json.loads(run_rev(cwd=root)) == dirty_1

        (root / "notes.txt").write_text("draft 2\n", encoding="utf-8")
        dirty_2 = json.loads(run_rev(cwd=root))
        assert dirty_2["revision"] != dirty_1["revision"]

        # Explicit --paths hashes only the targeted artifact.
        scoped = json.loads(run_rev("--paths", "doc.md", cwd=root))
        assert scoped["kind"] == "files" and scoped["file_count"] == 1


def test_review_cli():
    from tasks import verdict

    for kind, keys in [("code", ["Code Review", "Acceptance Testing"]),
                       ("general", ["Deliverable Review", "Requirement Verification", "Translation Check"])]:
        spec = dict(kind=kind, required=keys, developers=["author"], revision="r1")
        checks = {k: dict(status="pass", evidence="simulated") for k in keys}
        report = dict(checks=checks, reviewer="reader", revision="r1", findings=[])
        assert verdict(spec, report) == "pass"
        checks.pop(keys[-1])
        assert verdict(spec, report) == "unverified"

    examples = [json.loads(x.split('```')[0]) for x in
                (Path(__file__).resolve().parents[1] / "workflow.md").read_text().split('```json')[1:]]
    gate, report = examples
    with tempfile.TemporaryDirectory() as tmp:
        def call(action, data, reject=False):
            args = [sys.executable, "-B", str(Path(__file__).resolve().with_name("tasks.py")), action]
            proc = subprocess.run(args, cwd=tmp, env=dict(os.environ, HOME=tmp),
                                  input=json.dumps(data), text=True, capture_output=True)
            if reject:
                assert proc.returncode != 0 and not proc.stdout
                return
            assert proc.returncode == 0, proc.stderr
            return json.loads(proc.stdout)

        def review_call(current, reject=False):
            return call("review", {"gate": gate, "report": current}, reject=reject)

        assert review_call(report) == {"verdict": "unverified"}
        missing_kind = dict(gate)
        missing_kind.pop("kind")
        call("review", {"gate": missing_kind, "report": report}, reject=True)
        report["checks"] = {k: dict(status="pass", evidence="simulated test") for k in gate["required"]}
        assert review_call(report) == {"verdict": "pass"}
        limitation = "Read-only access prevents a live source query"
        key = "Key Claims Fact-Check"
        limited = dict(report, checks={**report["checks"], key: dict(status="na", evidence=limitation)})
        assert review_call(limited) == {"verdict": "pass", "limitations": {key: limitation}}
        limited["checks"][key].pop("evidence")
        assert review_call(limited) == {"verdict": "unverified"}
        for k, v in [("revision", "old"), ("reviewer", "worker-session-id"), ("reviewer", "worker-session-id "),
                     ("reviewer_session_id", ""), ("reviewer_session_id", " sess_1 ")]:
            review_call(dict(report, **{k: v}), True)
        assert review_call(dict(report, reviewer_session_id="sess_auditor_1")) == {"verdict": "pass"}
        report["findings"] = [dict(severity="P1", detail="simulated defect", evidence="reproduced", fix="patch it")]
        assert review_call(report) == {"verdict": "fail"}
        report["findings"] = [dict(severity="P1", detail="simulated defect")]
        review_call(report, True)
        report["findings"] = []
        report["checks"]["Requirement Verification"]["status"] = "fail"
        assert review_call(report) == {"verdict": "fail"}
        report["checks"]["Requirement Verification"]["status"] = "pass"
        assert review_call(report) == {"verdict": "pass"}
        assert not (Path(tmp) / ".local").exists()
        assert not [f for f in Path(tmp).rglob("*") if f.is_file() and "com.apple.python" not in f.parts]


if __name__ == "__main__":
    test_review_policy()
    test_revision()
    test_review_cli()
    print("isolated workflow OK")
