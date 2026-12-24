"""Validate task batches and independent reviews entirely in memory."""
import argparse
import json
from pathlib import Path
import sys


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def nonempty(x):
    return isinstance(x, str) and bool(x.strip())


def task_ids(values):
    require(isinstance(values, list) and all(
        isinstance(value, str) and value.isascii() and value.isidentifier()
        for value in values
    ), "Dependencies and completed records must be arrays of valid task IDs")
    return set(values)


def packets(data):
    completed = task_ids(data.get("completed", []))
    owners = []
    output = {}
    require(data.get("tasks"), "Missing tasks")
    for task in data["tasks"]:
        for k in ("id", "role", "goal", "context", "accept"):
            require(nonempty(task.get(k)), k)
        name = task["id"]
        require(name not in output and name.isascii() and name.isidentifier(), "Duplicate or invalid task ID")
        require(name not in completed, f"{name} is listed in both current batch and completed; use a new ID for rework")
        missing = task_ids(task.get("depends_on", [])) - completed
        require(not missing, f"{name} has incomplete prerequisites: {sorted(missing)}")
        require(isinstance(task.get("write"), list), "write scope must be an array")
        for item in task["write"]:
            path = Path(item)
            require(not path.is_absolute() and path.parts and ".." not in path.parts
                    and not set("*?[]").intersection(item), "Use explicit project-relative paths")
            for prior, owner in owners:
                require(owner == name or not (path == prior or path in prior.parents or prior in path.parents),
                        f"Write conflict between {name} and {owner}")
            owners.append((path, name))
        refs = task.get("interfaces", [])
        contracts = {ref: data["contracts"][ref] for ref in refs}
        for contract in contracts.values():
            for field in ("version", "owner", "input", "output", "errors"):
                require(nonempty(contract.get(field)), field)
        payload = {k: task[k] for k in ("role", "goal", "context", "accept", "write")}
        payload["contracts"] = contracts
        output[name] = (
            "Execute only this task. Modify only paths listed in write (empty array means read-only). "
            "Report to the coordinator before changing contracts or expanding scope. "
            "Report diffs, commands, results, unverified items, and any unexpected complexity or simpler downstream scope.\n"
            + json.dumps(payload, ensure_ascii=False, indent=2)
        )
    return output


def review(spec, report):
    developers, reviewer = spec["developers"], report["reviewer"]
    require(isinstance(developers, list) and developers and
            all(nonempty(x) and x == x.strip() for x in developers), "Invalid developer IDs")
    require(nonempty(reviewer) and reviewer == reviewer.strip() and reviewer not in developers,
            "Independent reviewer required")
    require(nonempty(spec["revision"]) and report["revision"] == spec["revision"], "Revision mismatch")
    required = spec["required"]
    kind = spec.get("kind")
    core = {"Deliverable Review", "Requirement Verification"} if kind == "general" else {"Code Review", "Acceptance Testing"}
    require(kind in ("general", "code"), "kind must be 'general' or 'code'")
    require(isinstance(required, list) and all(nonempty(k) for k in required)
            and core <= set(required), "Missing required core checks")
    require(isinstance(report["checks"], dict), "Invalid checks format")
    blocked = False
    failed = False
    limitations = {}
    for key in required:
        check = report["checks"].get(key, {})
        status = check.get("status")
        evidence = check.get("evidence")
        if status == "fail":
            failed = True
        elif not nonempty(evidence):
            blocked = True
        elif status == "na":
            limitations[key] = evidence
        elif status != "pass":
            blocked = True
    # An environment exception can cover a specific probe, never the whole review.
    if limitations.keys() == set(required):
        blocked = True

    # A blocking finding applies even when discovered outside the required checks.
    require(isinstance(report["findings"], list), "Missing findings list")
    for issue in report["findings"]:
        require(issue["severity"] in ("P0", "P1", "P2", "P3") and nonempty(issue["detail"]), "Invalid finding fields")
        failed |= issue["severity"] in ("P0", "P1")
    result = {"verdict": "fail" if failed else "unverified" if blocked else "pass"}
    if limitations:
        result["limitations"] = limitations
    return result


def verdict(spec, report):
    return review(spec, report)["verdict"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("review", help="Validate gate and report, returning the verdict and any limitations")
    prepare = actions.add_parser("prepare", help="Validate a task batch and output per-task packets")
    prepare.add_argument("--task", help="Validate the entire batch and print only the specified task packet")
    args = parser.parse_args()
    try:
        data = json.load(sys.stdin)
        if args.action == "review":
            output = review(data["gate"], data["report"])
        else:
            output = packets(data)
            if args.task is not None:
                require(args.task in output, "Task ID not found")
                print(output[args.task])
                return
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        parser.error(str(exc))
    print(json.dumps(output, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
