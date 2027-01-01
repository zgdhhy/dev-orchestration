"""Offline behavioral evals for dev-orchestration decisions, ledger aggregation and doc contracts."""
import json
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "skills" / "dev-orchestration" / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import ledger  # noqa: E402
from tasks import review  # noqa: E402


def run_review_cases(cases):
    for case in cases:
        expect = case["expect"]
        try:
            result = review(case["gate"], case["report"])
        except ValueError:
            if expect.get("reject"):
                continue
            raise AssertionError(f"{case['id']}: expected verdict, got rejection")
        if expect.get("reject"):
            raise AssertionError(f"{case['id']}: expected rejection, got {result}")
        assert result["verdict"] == expect["verdict"], f"{case['id']}: {result} != {expect}"


def run_ledger_case(case):
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "ledger.jsonl"
        for item in case["records"]:
            ledger.record(item, path=path)
        # Invalid records must be rejected and must not pollute the ledger.
        for bad in ({"task": "x"}, {"task": "x", "role": "w", "agent": "a", "model": "m", "difficulty": "impossible"}):
            try:
                ledger.record(bad, path=path)
            except ValueError:
                pass
            else:
                raise AssertionError(f"invalid ledger record accepted: {bad}")
        result = ledger.report(path=path)
        assert result["total_records"] == case["expect"]["total_records"], result
        group = next(g for g in result["groups"] if g["agent"] == case["expect"]["group"]["agent"]
                     and g["model"] == case["expect"]["group"]["model"]
                     and g["difficulty"] == case["expect"]["group"]["difficulty"])
        for key, value in case["expect"]["group"].items():
            assert group[key] == value, f"ledger.{key}: {group[key]} != {value}"


def run_doc_contracts(cases):
    for case in cases:
        text = (ROOT / case["file"]).read_text(encoding="utf-8")
        for needle in case["must_contain"]:
            assert needle.lower() in text.lower(), f"{case['file']} missing contract phrase: {needle}"


def main():
    scenarios = json.loads((ROOT / "evals" / "scenarios.json").read_text(encoding="utf-8"))
    run_review_cases(scenarios["review"])
    run_ledger_case(scenarios["ledger"])
    run_doc_contracts(scenarios["doc_contract"])
    print("orchestration evals OK")


if __name__ == "__main__":
    main()
