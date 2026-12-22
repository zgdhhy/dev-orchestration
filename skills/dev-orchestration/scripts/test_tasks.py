import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path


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
    test_flow()
    print("isolated workflow OK")
