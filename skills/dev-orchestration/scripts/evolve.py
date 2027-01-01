"""Self-evolution loop: ledger-driven routing policy, A/B experiments, benchmarks and failure mining."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from filelock import exclusive_lock  # noqa: E402
import ledger  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_EFFORT = {"low": "low", "medium": "medium", "high": "high", "extreme": "xhigh"}
ESCALATE = {"low": "medium", "medium": "high", "high": "xhigh", "xhigh": "xhigh", "max": "max"}


def state_root():
    return ledger.ledger_path().parent


def policy_path():
    return state_root() / "policy.json"


def benchmarks_path():
    return state_root() / "benchmarks.jsonl"


def load_policy():
    path = policy_path()
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def save_policy(policy):
    path = policy_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with exclusive_lock(path.parent):
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(policy, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, path)
    return path


def recommended_effort(difficulty, policy=None):
    policy = load_policy() if policy is None else policy
    table = policy.get("effort_by_difficulty") if isinstance(policy.get("effort_by_difficulty"), dict) else {}
    value = table.get(difficulty)
    return value if isinstance(value, str) and value else DEFAULT_EFFORT.get(difficulty)


def recommended_model(difficulty, policy=None):
    policy = load_policy() if policy is None else policy
    models = policy.get("models") if isinstance(policy.get("models"), dict) else {}
    entry = models.get(difficulty)
    if isinstance(entry, dict) and entry.get("agent") and entry.get("model"):
        return {"agent": entry["agent"], "model": entry["model"], "score": entry.get("score"), "dispatches": entry.get("dispatches")}
    return None


def rule_version():
    skill = SCRIPTS_DIR.parent / "SKILL.md"
    try:
        digest = hashlib.sha256(skill.read_bytes()).hexdigest()[:12]
    except OSError:
        digest = "unknown"
    return digest


def choose_variant(task_id, policy=None):
    policy = load_policy() if policy is None else policy
    if policy.get("ab_test"):
        bucket = int(hashlib.sha1(str(task_id).encode("utf-8")).hexdigest(), 16) % 2
        return "A" if bucket == 0 else "B"
    active = policy.get("active_variant")
    return active if active in ("A", "B") else "A"


def _aggregate(records):
    buckets = {}
    for rec in records:
        key = (rec["difficulty"], rec["agent"], rec["model"])
        b = buckets.setdefault(key, {"difficulty": rec["difficulty"], "agent": rec["agent"], "model": rec["model"],
                                     "dispatches": 0, "rework_total": 0, "audited": 0, "audit_pass": 0,
                                     "p0_p1_total": 0, "escalations": 0})
        b["dispatches"] += 1
        b["rework_total"] += rec["rework_rounds"]
        b["p0_p1_total"] += rec["p0_p1_count"]
        b["escalations"] += 1 if rec["escalated"] else 0
        if rec["audit_verdict"] in ("pass", "fail", "unverified"):
            b["audited"] += 1
            b["audit_pass"] += 1 if rec["audit_verdict"] == "pass" else 0
    for b in buckets.values():
        b["avg_rework_rounds"] = round(b["rework_total"] / b["dispatches"], 3)
        b["audit_pass_rate"] = round(b["audit_pass"] / b["audited"], 3) if b["audited"] else None
        b["escalation_rate"] = round(b["escalations"] / b["dispatches"], 3)
        pass_rate = b["audit_pass_rate"] if b["audit_pass_rate"] is not None else 0.5
        b["score"] = round(pass_rate - 0.25 * b["avg_rework_rounds"] - 0.2 * b["escalation_rate"], 4)
    return list(buckets.values())


def learn(apply=False, min_samples=1):
    records = ledger.read_records()
    groups = _aggregate(records)
    current = load_policy()
    effort_by_difficulty = {}
    models = {}
    for difficulty in ("low", "medium", "high", "extreme"):
        diff_groups = [g for g in groups if g["difficulty"] == difficulty]
        if not diff_groups:
            effort_by_difficulty[difficulty] = recommended_effort(difficulty, current)
            continue
        total = sum(g["dispatches"] for g in diff_groups)
        avg_rework = sum(g["rework_total"] for g in diff_groups) / total
        audited = sum(g["audited"] for g in diff_groups)
        pass_rate = (sum(g["audit_pass"] for g in diff_groups) / audited) if audited else None
        effort = recommended_effort(difficulty, current)
        if avg_rework > 1.0 or (pass_rate is not None and pass_rate < 0.7):
            effort = ESCALATE.get(effort, effort)
        effort_by_difficulty[difficulty] = effort
        eligible = [g for g in diff_groups if g["dispatches"] >= min_samples]
        if eligible:
            best = sorted(eligible, key=lambda g: (-g["score"], g["avg_rework_rounds"], g["agent"], g["model"]))[0]
            models[difficulty] = {k: best[k] for k in ("agent", "model", "score", "dispatches", "audit_pass_rate",
                                                      "avg_rework_rounds", "escalations")}
    policy = {
        "version": int(current.get("version") or 0) + 1,
        "generated_at": int(time.time() * 1000),
        "active_variant": current.get("active_variant", "A"),
        "ab_test": bool(current.get("ab_test", False)),
        "effort_by_difficulty": effort_by_difficulty,
        "models": models,
        "samples": len(records),
    }
    if apply:
        save_policy(policy)
    return {"ok": True, "applied": bool(apply), "policy": policy}


def compare():
    buckets = {}
    for rec in ledger.read_records():
        variant = rec.get("policy_variant") or "untracked"
        b = buckets.setdefault(variant, {"variant": variant, "dispatches": 0, "rework_total": 0, "audited": 0,
                                         "audit_pass": 0, "p0_p1_total": 0, "escalations": 0})
        b["dispatches"] += 1
        b["rework_total"] += rec["rework_rounds"]
        b["p0_p1_total"] += rec["p0_p1_count"]
        b["escalations"] += 1 if rec["escalated"] else 0
        if rec["audit_verdict"] in ("pass", "fail", "unverified"):
            b["audited"] += 1
            b["audit_pass"] += 1 if rec["audit_verdict"] == "pass" else 0
    out = {}
    for variant, b in sorted(buckets.items()):
        out[variant] = {
            "dispatches": b["dispatches"],
            "audit_pass_rate": round(b["audit_pass"] / b["audited"], 3) if b["audited"] else None,
            "avg_rework_rounds": round(b["rework_total"] / b["dispatches"], 3),
            "p0_p1_total": b["p0_p1_total"],
            "escalation_rate": round(b["escalations"] / b["dispatches"], 3),
        }
    return {"ok": True, "variants": out}


def promote(threshold=0.05, min_samples=1):
    policy = load_policy()
    cmp = compare()["variants"]
    a, b = cmp.get("A"), cmp.get("B")
    promoted = False
    if b and b["dispatches"] >= min_samples and (a is None or a["dispatches"] == 0 or (
        (b["audit_pass_rate"] or 0) - (a["audit_pass_rate"] or 0) >= threshold
        and b["escalation_rate"] <= (a["escalation_rate"] or 0)
    )):
        promoted = True
    policy["active_variant"] = "B" if promoted else "A"
    policy["ab_test"] = False
    policy["version"] = int(policy.get("version") or 0) + 1
    policy["generated_at"] = int(time.time() * 1000)
    save_policy(policy)
    return {"ok": True, "promoted": promoted, "active_variant": policy["active_variant"], "comparison": cmp}


def benchmark():
    script = ROOT / "evals" / "run_evals.py"
    try:
        proc = subprocess.run([sys.executable, "-B", str(script)], cwd=str(ROOT), capture_output=True, text=True, timeout=120)
        ok = proc.returncode == 0
        output = (proc.stdout + proc.stderr).strip()[-500:]
    except (OSError, subprocess.SubprocessError) as exc:
        ok, output = False, str(exc)
    record = {"ts": int(time.time() * 1000), "rule_version": rule_version(), "ok": ok, "output": output}
    path = benchmarks_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with exclusive_lock(path.parent):
        with path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")
    return {"ok": ok, "record": record}


def failures():
    records = ledger.read_records()
    modes = {}
    by_model = {}
    for rec in records:
        mode = rec.get("failure_mode") or "unspecified"
        modes[mode] = modes.get(mode, 0) + 1
        key = f"{rec['agent']}/{rec['model']}"
        b = by_model.setdefault(key, {"dispatches": 0, "escalations": 0, "p0_p1_total": 0, "rework_total": 0})
        b["dispatches"] += 1
        b["escalations"] += 1 if rec["escalated"] else 0
        b["p0_p1_total"] += rec["p0_p1_count"]
        b["rework_total"] += rec["rework_rounds"]
    suggestions = []
    for key, b in sorted(by_model.items()):
        if b["escalations"] >= 2:
            suggestions.append(f"{key}: {b['escalations']} escalations — review profile note or route to a stronger model")
        if b["dispatches"] and b["rework_total"] / b["dispatches"] > 1.0:
            suggestions.append(f"{key}: average rework > 1.0 — consider raising effort or narrowing task scope")
    top_modes = sorted(modes.items(), key=lambda kv: (-kv[1], kv[0]))
    return {"ok": True, "total_records": len(records), "failure_modes": dict(top_modes), "by_model": by_model, "suggestions": suggestions}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    p = sub.add_parser("learn", help="Derive routing policy from ledger outcomes.")
    p.add_argument("--apply", action="store_true", help="Write policy.json (default: dry-run proposal).")
    p.add_argument("--min-samples", type=int, default=1)
    p = sub.add_parser("compare", help="Compare A/B policy variants from ledger.")
    p = sub.add_parser("promote", help="Promote the winning variant and disable A/B testing.")
    p.add_argument("--threshold", type=float, default=0.05)
    p.add_argument("--min-samples", type=int, default=1)
    sub.add_parser("benchmark", help="Run the offline eval suite and record the result.")
    sub.add_parser("failures", help="Mine ledger failure modes and suggestions.")
    args = parser.parse_args(argv)
    try:
        if args.action == "learn":
            output = learn(apply=args.apply, min_samples=args.min_samples)
        elif args.action == "compare":
            output = compare()
        elif args.action == "promote":
            output = promote(threshold=args.threshold, min_samples=args.min_samples)
        elif args.action == "benchmark":
            output = benchmark()
        else:
            output = failures()
    except (OSError, ValueError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1
    print(json.dumps(output, ensure_ascii=False, indent=2))
    return 0 if output.get("ok", True) else 1


if __name__ == "__main__":
    raise SystemExit(main())
