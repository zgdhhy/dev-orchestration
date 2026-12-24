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
        report["findings"] = [dict(severity=severity, detail="finding from additional inspection")]
        assert verdict(gate, report) == ("fail" if severity in ("P0", "P1") else "pass")
    report["findings"] = []

    checks["Windows smoke test"] = dict(status="na", evidence="macOS host without a Windows runner")
    assert verdict(gate, report) == "pass"
    skipped = {key: dict(status="na", evidence="no runner available") for key in required}
    assert verdict(gate, dict(report, checks=skipped)) == "unverified"
    assert verdict(gate, dict(report, checks=skipped, findings=[dict(severity="P0", detail="data loss")])) == "fail"
    for status in ("pass", "na"):
        for evidence in (None, "", "  ", 1):
            checks["Windows smoke test"] = dict(status=status, evidence=evidence)
            assert verdict(gate, report) == "unverified"
    for status in ("blocked", "unknown"):
        checks["Windows smoke test"] = dict(status=status, evidence="not executed")
        assert verdict(gate, report) == "unverified"
    checks["Acceptance Testing"] = dict(status="fail", evidence="regression reproduced")
    assert verdict(gate, report) == "fail"


def test_flow():
    from tasks import packets, verdict
    task = dict(id="editor", role="Translator", goal="Translate", context="Source text", accept="Faithful", write=[])
    assert "Translator" in packets({"tasks": [task]})["editor"]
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
    batch, gate, report = examples
    with tempfile.TemporaryDirectory() as tmp:
        def call(action, data, *opts, reject=False):
            args = [sys.executable, "-B", str(Path(__file__).resolve().with_name("tasks.py")), action, *opts]
            proc = subprocess.run(args, cwd=tmp, env=dict(os.environ, HOME=tmp),
                                  input=json.dumps(data), text=True, capture_output=True)
            if reject:
                assert proc.returncode != 0 and not proc.stdout
                return
            assert proc.returncode == 0, proc.stderr
            return proc.stdout.rstrip() if opts else json.loads(proc.stdout)

        def review(current, reject=False):
            return call("review", {"gate": gate, "report": current}, reject=reject)

        dependent = dict(task, depends_on=["source"])
        call("prepare", {"tasks": [dependent]}, reject=True)
        call("prepare", {"tasks": [dict(task, id="source"), dependent]}, reject=True)
        ready = {"tasks": [dependent], "completed": ["source"]}
        assert "editor" in call("prepare", ready)
        call("prepare", dict(ready, completed=["source", "editor"]), reject=True)
        call("prepare", dict(ready, completed="source"), reject=True)
        bundle = call("prepare", batch)
        assert set(bundle) == {"api", "ui"}
        assert "Reuse existing layout" not in bundle["api"]
        assert "GET /profile" in bundle["api"]
        assert call("prepare", batch, "--task", "api") == bundle["api"]
        call("prepare", batch, "--task", "missing", reject=True)
        batch["tasks"][1]["write"] = ["src/api/sub"]
        call("prepare", batch, "--task", "api", reject=True)
        assert review(report) == {"verdict": "unverified"}
        missing_kind = dict(gate)
        missing_kind.pop("kind")
        call("review", {"gate": missing_kind, "report": report}, reject=True)
        report["checks"] = {k: dict(status="pass", evidence="simulated test") for k in gate["required"]}
        assert review(report) == {"verdict": "pass"}
        limitation = "Read-only access prevents a live source query"
        key = "Key Claims Fact-Check"
        limited = dict(report, checks={**report["checks"], key: dict(status="na", evidence=limitation)})
        assert review(limited) == {"verdict": "pass", "limitations": {key: limitation}}
        limited["checks"][key].pop("evidence")
        assert review(limited) == {"verdict": "unverified"}
        for k, v in [("revision", "old"), ("reviewer", "worker-session-id"), ("reviewer", "worker-session-id ")]:
            review(dict(report, **{k: v}), True)
        report["findings"] = [dict(severity="P1", detail="simulated defect")]
        assert review(report) == {"verdict": "fail"}
        report["findings"] = []
        report["checks"]["Requirement Verification"]["status"] = "fail"
        assert review(report) == {"verdict": "fail"}
        report["checks"]["Requirement Verification"]["status"] = "pass"
        assert review(report) == {"verdict": "pass"}
        assert not (Path(tmp) / ".local").exists()
        assert not [f for f in Path(tmp).rglob("*") if f.is_file() and "com.apple.python" not in f.parts]


if __name__ == "__main__":
    test_review_policy()
    test_flow()
    print("isolated workflow OK")
