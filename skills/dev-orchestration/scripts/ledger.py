"""Append-only orchestration outcome ledger: evidence for model profiles, routing and skill evals."""
import argparse
import json
import os
from pathlib import Path
import sys
import time

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from filelock import exclusive_lock  # noqa: E402

DIFFICULTIES = ("low", "medium", "high", "extreme")
VERDICTS = ("pass", "fail", "unverified", "na", "none")
REQUIRED_TEXT = ("task", "role", "agent", "model")


def ledger_path(explicit=None):
    if explicit:
        return Path(explicit).expanduser()
    override = os.environ.get("DEV_ORCHESTRATION_STATE_ROOT") or os.environ.get("ORCA_GROUP_STATE_ROOT")
    if override:
        base = Path(override).expanduser()
    else:
        xdg = os.environ.get("XDG_STATE_HOME")
        base = (Path(xdg).expanduser() if xdg else Path.home() / ".local" / "state") / "dev-orchestration"
    return base / "ledger.jsonl"


def _nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def normalize_record(raw):
    if not isinstance(raw, dict):
        raise ValueError("Ledger record must be a JSON object")
    for key in REQUIRED_TEXT:
        if not _nonempty(raw.get(key)):
            raise ValueError(f"Missing or invalid '{key}'")
    difficulty = raw.get("difficulty")
    if difficulty not in DIFFICULTIES:
        raise ValueError(f"difficulty must be one of {', '.join(DIFFICULTIES)}")
    effort = raw.get("effort")
    if effort is not None and not _nonempty(effort):
        raise ValueError("effort must be a non-empty string or null")
    rounds = raw.get("rework_rounds", 0)
    if isinstance(rounds, bool) or not isinstance(rounds, int) or rounds < 0:
        raise ValueError("rework_rounds must be a non-negative integer")
    verdict = raw.get("audit_verdict", "none")
    if verdict not in VERDICTS:
        raise ValueError(f"audit_verdict must be one of {', '.join(VERDICTS)}")
    blocking = raw.get("p0_p1_count", 0)
    if isinstance(blocking, bool) or not isinstance(blocking, int) or blocking < 0:
        raise ValueError("p0_p1_count must be a non-negative integer")
    raw_ts = raw.get("ts")
    record = {
        "ts": int(raw_ts) if isinstance(raw_ts, (int, float)) and not isinstance(raw_ts, bool) else int(time.time() * 1000),
        "task": raw["task"].strip(),
        "role": raw["role"].strip(),
        "difficulty": difficulty,
        "agent": raw["agent"].strip(),
        "model": raw["model"].strip(),
        "effort": effort.strip() if isinstance(effort, str) else None,
        "rework_rounds": rounds,
        "audit_verdict": verdict,
        "p0_p1_count": blocking,
        "escalated": bool(raw.get("escalated", False)),
    }
    for optional in ("group_id", "notes", "policy_variant", "rule_version", "failure_mode"):
        if _nonempty(raw.get(optional)):
            record[optional] = raw[optional].strip()
    if "policy_variant" in record and record["policy_variant"] not in ("A", "B"):
        raise ValueError("policy_variant must be 'A' or 'B'")
    return record


def record(raw, path=None):
    item = normalize_record(raw)
    target = ledger_path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    with exclusive_lock(target.parent):
        with open(target, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n")
    return item


def read_records(path=None):
    target = ledger_path(path)
    if not target.is_file():
        return []
    records = []
    for line in target.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            records.append(normalize_record(json.loads(line)))
        except ValueError:
            continue
    return records


def report(path=None):
    records = read_records(path)
    buckets = {}
    for rec in records:
        key = (rec["agent"], rec["model"], rec["difficulty"])
        bucket = buckets.setdefault(key, {
            "agent": rec["agent"],
            "model": rec["model"],
            "difficulty": rec["difficulty"],
            "dispatches": 0,
            "rework_rounds_total": 0,
            "audited": 0,
            "audit_pass": 0,
            "p0_p1_total": 0,
            "escalations": 0,
        })
        bucket["dispatches"] += 1
        bucket["rework_rounds_total"] += rec["rework_rounds"]
        bucket["p0_p1_total"] += rec["p0_p1_count"]
        if rec["escalated"]:
            bucket["escalations"] += 1
        if rec["audit_verdict"] in ("pass", "fail", "unverified"):
            bucket["audited"] += 1
            if rec["audit_verdict"] == "pass":
                bucket["audit_pass"] += 1
    rows = []
    for bucket in sorted(buckets.values(), key=lambda b: (b["agent"], b["model"], b["difficulty"])):
        row = dict(bucket)
        row["avg_rework_rounds"] = round(bucket["rework_rounds_total"] / bucket["dispatches"], 3)
        row["audit_pass_rate"] = round(bucket["audit_pass"] / bucket["audited"], 3) if bucket["audited"] else None
        rows.append(row)
    return {"path": str(ledger_path(path)), "total_records": len(records), "groups": rows}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--path", help="Override ledger file path (default: out-of-tree state root).")
    sub = parser.add_subparsers(dest="action", required=True)
    rec = sub.add_parser("record", help="Append one orchestration outcome record (JSON from stdin).")
    rec.add_argument("--json", dest="payload", help="Inline JSON record instead of stdin.")
    sub.add_parser("report", help="Aggregate ledger outcomes by agent/model/difficulty.")
    args = parser.parse_args(argv)
    try:
        if args.action == "record":
            raw = json.loads(args.payload if args.payload is not None else sys.stdin.read())
            item = record(raw, path=args.path)
            print(json.dumps({"ok": True, "record": item}, ensure_ascii=False, indent=2))
        else:
            print(json.dumps(report(path=args.path), ensure_ascii=False, indent=2))
    except (ValueError, json.JSONDecodeError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
