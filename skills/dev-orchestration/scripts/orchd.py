"""Executable orchestration engine: event-sourced task DAG, policy-as-code gates and crash recovery."""
import argparse
import json
import os
from pathlib import Path
import secrets
import sqlite3
import sys
import time

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import evolve  # noqa: E402
import ledger  # noqa: E402
import tasks as tasks_mod  # noqa: E402

DIFFICULTIES = ("low", "medium", "high", "extreme")
ROLES = ("advisor", "coordinator", "worker", "auditor")
READ_ONLY_ROLES = ("advisor", "auditor")
MAX_REWORK = 2
CORE_CHECKS = {
    "code": {"Code Review", "Acceptance Testing"},
    "general": {"Deliverable Review", "Requirement Verification"},
}


class PolicyError(ValueError):
    """Raised when an action violates an enforced orchestration policy."""


def _require(ok, msg):
    if not ok:
        raise PolicyError(msg)


def _nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def state_root():
    override = os.environ.get("DEV_ORCHESTRATION_STATE_ROOT") or os.environ.get("ORCA_GROUP_STATE_ROOT")
    if override:
        return Path(override).expanduser()
    xdg = os.environ.get("XDG_STATE_HOME")
    return (Path(xdg).expanduser() if xdg else Path.home() / ".local" / "state") / "dev-orchestration"


def db_path(explicit=None):
    return Path(explicit).expanduser() if explicit else state_root() / "engine.db"


def connect(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, ts INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id, seq)")
    conn.commit()
    return conn


def load_events(conn, task_id):
    rows = conn.execute("SELECT seq, ts, type, data FROM events WHERE task_id = ? ORDER BY seq", (task_id,)).fetchall()
    return [{"seq": r["seq"], "ts": r["ts"], "type": r["type"], "data": json.loads(r["data"])} for r in rows]


def append_event(conn, task_id, event_type, data, ts=None):
    now = int(ts if ts is not None else time.time() * 1000)
    cur = conn.execute(
        "INSERT INTO events (task_id, ts, type, data) VALUES (?, ?, ?, ?)",
        (task_id, now, event_type, json.dumps(data, ensure_ascii=False, separators=(",", ":"))),
    )
    conn.commit()
    return {"seq": cur.lastrowid, "ts": now, "type": event_type, "data": data}


def list_task_ids(conn):
    return [r["task_id"] for r in conn.execute("SELECT DISTINCT task_id FROM events ORDER BY task_id").fetchall()]


# ---------------------------------------------------------------------------
# Policy-as-code: enforced gates (spec, dispatch, review, delivery)
# ---------------------------------------------------------------------------

def validate_node_spec(node):
    _require(isinstance(node, dict), "node must be an object")
    _require(_nonempty(node.get("id")), "node id is required")
    _require(node.get("role") in ROLES, f"node {node.get('id')}: role must be one of {ROLES}")
    _require(node.get("difficulty") in DIFFICULTIES, f"node {node.get('id')}: difficulty must be one of {DIFFICULTIES}")
    _require(_nonempty(node.get("goal")), f"node {node.get('id')}: goal is required")
    _require(_nonempty(node.get("acceptance")), f"node {node.get('id')}: acceptance criteria are required")
    evidence = node.get("evidence")
    has_evidence = (isinstance(evidence, str) and bool(evidence.strip())) or (
        isinstance(evidence, list) and any(str(e).strip() for e in evidence)
    )
    _require(has_evidence, f"node {node.get('id')}: required evidence is missing")
    depends = node.get("depends_on") or []
    _require(isinstance(depends, list) and all(_nonempty(d) for d in depends), f"node {node.get('id')}: depends_on must be a list of ids")
    if node["role"] in READ_ONLY_ROLES:
        _require(node.get("read_only") is True, f"node {node.get('id')}: {node['role']} must be read_only")
        _require((node.get("worktree") or "current") == "current", f"node {node.get('id')}: {node['role']} must use the current workspace")
    kind = node.get("kind") or ("code" if node["role"] == "worker" else "general")
    _require(kind in CORE_CHECKS, f"node {node.get('id')}: kind must be 'code' or 'general'")
    checks = node.get("required_checks") or sorted(CORE_CHECKS[kind])
    _require(isinstance(checks, list) and all(_nonempty(c) for c in checks), f"node {node.get('id')}: required_checks must be a list of strings")
    _require(CORE_CHECKS[kind] <= set(checks), f"node {node.get('id')}: required_checks must include {sorted(CORE_CHECKS[kind])}")
    return {"kind": kind, "required_checks": checks}


def validate_graph(nodes):
    ids = [n.get("id") for n in nodes]
    _require(len(ids) == len(set(ids)), "duplicate node ids in task graph")
    known = set(ids)
    for n in nodes:
        for dep in n.get("depends_on") or []:
            _require(dep in known, f"node {n['id']}: unknown dependency '{dep}'")
            _require(dep != n["id"], f"node {n['id']}: cannot depend on itself")
    # cycle detection
    visiting, done = set(), set()

    def visit(nid):
        if nid in done:
            return
        _require(nid not in visiting, f"cycle detected in task graph at '{nid}'")
        visiting.add(nid)
        node = next(n for n in nodes if n["id"] == nid)
        for dep in node.get("depends_on") or []:
            visit(dep)
        visiting.discard(nid)
        done.add(nid)

    for nid in ids:
        visit(nid)


def deps_satisfied(node, nodes):
    return all(nodes.get(dep, {}).get("status") in ("passed", "skipped", "cancelled") for dep in node.get("depends_on") or [])


def validate_dispatch(task, node):
    _require(task["status"] != "delivered", "task is already delivered")
    _require(task["status"] != "escalated", "task is escalated; resume it before dispatching more work")
    _require(node is not None, "unknown node")
    _require(deps_satisfied(node, task["_nodes"]), "dependencies are not satisfied")
    if node["status"] == "pending":
        pass
    elif node["status"] == "failed":
        _require(node["rework_rounds"] < MAX_REWORK, "stop-loss: rework rounds exhausted; escalate or resume first")
    else:
        raise PolicyError(f"node {node['id']} cannot be dispatched from status '{node['status']}'")
    validate_node_spec(node["spec"])


def validate_review(task, node, report):
    _require(node is not None, "unknown node")
    _require(node["status"] == "submitted", f"node {node['id']} is not awaiting review (status={node['status']})")
    _require(isinstance(report, dict), "review report must be an object")
    _require(_nonempty(report.get("reviewer")), "reviewer is required")
    _require(report.get("reviewer") != node.get("worker"), "reviewer must be independent from the worker")
    spec = node["spec"]
    info = validate_node_spec(spec)
    developers = [node.get("worker")] + [d for d in (spec.get("developers") or []) if _nonempty(d)]
    gate = {
        "kind": info["kind"],
        "required": info["required_checks"],
        "developers": developers,
        "revision": node.get("revision"),
    }
    clean_report = {
        "reviewer": report.get("reviewer"),
        "revision": report.get("revision"),
        "checks": report.get("checks"),
        "findings": report.get("findings"),
    }
    if "reviewer_session_id" in report:
        clean_report["reviewer_session_id"] = report["reviewer_session_id"]
    return tasks_mod.review(gate, clean_report)


def validate_delivery(task, nodes):
    _require(task["status"] != "delivered", "task is already delivered")
    blocked = [nid for nid in task["_order"] if nodes[nid]["status"] not in ("passed", "skipped", "cancelled")]
    details = ", ".join("{}={}".format(nid, nodes[nid]["status"]) for nid in blocked)
    _require(not blocked, "nodes not complete: " + details)
    if task["risk"] == "high":
        _require(any(nodes[nid]["role"] == "auditor" and nodes[nid]["status"] == "passed" for nid in task["_order"]),
                 "high-risk delivery requires a passed independent auditor node")


# ---------------------------------------------------------------------------
# Event-sourced state reconstruction
# ---------------------------------------------------------------------------

def _new_node(node):
    spec = dict(node)
    return {
        "id": node["id"],
        "role": node.get("role", "worker"),
        "title": node.get("title", ""),
        "difficulty": node.get("difficulty", "medium"),
        "depends_on": list(node.get("depends_on") or []),
        "spec": spec,
        "status": "pending",
        "worker": None,
        "revision": None,
        "attempts": 0,
        "rework_rounds": 0,
        "reviewer": None,
        "verdict": None,
    }


def build_state(events):
    task = {
        "task_id": None, "title": "", "risk": "standard", "group_id": None,
        "status": "active", "replan_needed": False, "policy_variant": "A",
        "rule_version": None, "version": 0, "delivered": None,
    }
    nodes = {}
    order = []
    for evt in events:
        etype, data = evt["type"], evt["data"]
        if etype == "task.created":
            for key in ("task_id", "title", "risk", "group_id", "policy_variant", "rule_version"):
                if data.get(key) is not None:
                    task[key] = data[key]
            task["version"] = int(data.get("version") or 1)
            nodes.clear()
            order.clear()
            for raw in data.get("nodes", []):
                nodes[raw["id"]] = _new_node(raw)
                order.append(raw["id"])
        elif etype == "node.dispatched":
            n = nodes.get(data.get("node_id"))
            if n:
                n.update(status="running", worker=data.get("worker"), attempts=n["attempts"] + 1,
                         revision=None, reviewer=None, verdict=None)
        elif etype == "node.completed":
            n = nodes.get(data.get("node_id"))
            if n:
                n.update(status="submitted", revision=data.get("revision"),
                         summary=data.get("summary", ""), evidence=data.get("evidence") or [])
        elif etype == "node.reviewed":
            n = nodes.get(data.get("node_id"))
            if n:
                verdict = data.get("verdict")
                n["reviewer"] = data.get("reviewer")
                n["verdict"] = verdict
                if verdict == "pass":
                    n["status"] = "passed"
                elif verdict == "fail":
                    n["status"] = "failed"
                    n["rework_rounds"] = n["rework_rounds"] + 1
                    if n["rework_rounds"] >= MAX_REWORK:
                        n["status"] = "escalated"
                else:
                    n["status"] = "submitted"
        elif etype == "node.blocked":
            n = nodes.get(data.get("node_id"))
            if n:
                n["status"] = "blocked"
                n["block_reason"] = data.get("reason", "")
                task["replan_needed"] = True
        elif etype == "node.reopened":
            n = nodes.get(data.get("node_id"))
            if n and n["status"] == "blocked":
                n["status"] = "pending"
                n.pop("block_reason", None)
        elif etype in ("node.cancelled", "node.skipped"):
            n = nodes.get(data.get("node_id"))
            if n:
                n["status"] = "cancelled" if etype == "node.cancelled" else "skipped"
                n["reason"] = data.get("reason", "")
        elif etype == "task.replanned":
            task["version"] = int(data.get("version") or (task["version"] + 1))
            for raw in data.get("added", []):
                nodes[raw["id"]] = _new_node(raw)
                order.append(raw["id"])
            for upd in data.get("updated", []):
                n = nodes.get(upd.get("id"))
                if n and n["status"] in ("pending", "blocked"):
                    for key in ("difficulty", "depends_on", "title"):
                        if key in upd:
                            n[key] = upd[key]
                    if isinstance(upd.get("spec"), dict):
                        n["spec"].update(upd["spec"])
                    if "difficulty" in upd:
                        n["spec"]["difficulty"] = upd["difficulty"]
        elif etype == "task.resumed":
            for nid in data.get("node_ids", []):
                n = nodes.get(nid)
                if n and n["status"] == "escalated":
                    n["status"] = "pending"
                    n["rework_rounds"] = 0
        elif etype == "task.delivered":
            task["delivered"] = data.get("summary", "")
    for nid in order:
        n = nodes[nid]
        n["ready"] = n["status"] == "pending" and deps_satisfied(n, nodes)
        n["dispatchable"] = deps_satisfied(n, nodes) and (
            n["status"] == "pending" or (n["status"] == "failed" and n["rework_rounds"] < MAX_REWORK)
        )
    if not any(n["status"] == "blocked" for n in nodes.values()):
        task["replan_needed"] = False
    escalated = [nid for nid in order if nodes[nid]["status"] == "escalated"]
    task["status"] = "delivered" if task["delivered"] is not None else ("escalated" if escalated else "active")
    task["escalated_nodes"] = escalated
    task["_nodes"] = nodes
    task["_order"] = order
    return task, nodes, order


def snapshot(task, nodes, order):
    out = {k: v for k, v in task.items() if not k.startswith("_")}
    out["nodes"] = [
        {k: nodes[nid].get(k) for k in ("id", "role", "title", "difficulty", "depends_on", "status",
                                        "ready", "dispatchable", "worker", "revision", "attempts",
                                        "rework_rounds", "reviewer", "verdict", "block_reason", "reason")}
        for nid in order
    ]
    out["ready"] = [nid for nid in order if nodes[nid]["ready"]]
    out["dispatchable"] = [nid for nid in order if nodes[nid]["dispatchable"]]
    return out


# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------

def _load_task(conn, task_id):
    events = load_events(conn, task_id)
    _require(events, f"unknown task '{task_id}'")
    return build_state(events)


def cmd_create(conn, args):
    spec = json.loads(sys.stdin.read() if args.spec == "-" else Path(args.spec).read_text(encoding="utf-8"))
    raw_nodes = spec.get("nodes")
    _require(isinstance(raw_nodes, list) and raw_nodes, "spec.nodes must be a non-empty list")
    for node in raw_nodes:
        validate_node_spec(node)
    validate_graph(raw_nodes)
    task_id = args.task_id or spec.get("task_id") or f"task_{secrets.token_hex(4)}"
    _require(not load_events(conn, task_id), f"task '{task_id}' already exists")
    risk = args.risk or spec.get("risk") or "standard"
    _require(risk in ("low", "standard", "high"), "risk must be low, standard or high")
    policy = evolve.load_policy()
    variant = args.policy_variant or spec.get("policy_variant") or evolve.choose_variant(task_id, policy)
    data = {
        "task_id": task_id,
        "title": args.title or spec.get("title") or task_id,
        "risk": risk,
        "group_id": args.group_id or spec.get("group_id"),
        "policy_variant": variant,
        "rule_version": evolve.rule_version(),
        "version": 1,
        "nodes": raw_nodes,
    }
    evt = append_event(conn, task_id, "task.created", data)
    task, nodes, order = build_state(load_events(conn, task_id))
    return {"ok": True, "event_seq": evt["seq"], "task": snapshot(task, nodes, order)}


def cmd_status(conn, args):
    if not args.task_id:
        tasks_out = []
        for tid in list_task_ids(conn):
            task, nodes, order = _load_task(conn, tid)
            snap = snapshot(task, nodes, order)
            tasks_out.append({k: snap[k] for k in ("task_id", "title", "risk", "status", "version", "replan_needed", "policy_variant", "ready", "dispatchable", "escalated_nodes")})
        return {"ok": True, "tasks": tasks_out}
    task, nodes, order = _load_task(conn, args.task_id)
    return {"ok": True, "task": snapshot(task, nodes, order)}


def cmd_next(conn, args):
    task, nodes, order = _load_task(conn, args.task_id)
    return {"ok": True, "task_id": task["task_id"], "status": task["status"],
            "dispatchable": [{"id": nid, "role": nodes[nid]["role"], "difficulty": nodes[nid]["difficulty"],
                              "rework_rounds": nodes[nid]["rework_rounds"]} for nid in order if nodes[nid]["dispatchable"]]}


def cmd_dispatch(conn, args):
    task, nodes, order = _load_task(conn, args.task_id)
    node = nodes.get(args.node_id)
    validate_dispatch(task, node)
    data = {"node_id": node["id"], "worker": args.worker, "agent": args.agent, "model": args.model,
            "effort": args.effort, "dispatch_id": args.dispatch_id}
    evt = append_event(conn, task["task_id"], "node.dispatched", data)
    task, nodes, order = build_state(load_events(conn, task["task_id"]))
    return {"ok": True, "event_seq": evt["seq"], "node": snapshot(task, nodes, order)["nodes"][order.index(node["id"])]}


def cmd_complete(conn, args):
    task, nodes, order = _load_task(conn, args.task_id)
    node = nodes.get(args.node_id)
    _require(node is not None, "unknown node")
    _require(node["status"] == "running", f"node {node['id']} is not running (status={node['status']})")
    _require(_nonempty(args.revision), "revision is required")
    data = {"node_id": node["id"], "revision": args.revision.strip(), "summary": args.summary or "", "evidence": args.evidence or []}
    evt = append_event(conn, task["task_id"], "node.completed", data)
    auto_passed = False
    if task["risk"] == "low" and node["role"] != "auditor":
        append_event(conn, task["task_id"], "node.reviewed", {
            "node_id": node["id"], "reviewer": "coordinator-self-check", "revision": data["revision"],
            "verdict": "pass", "self_check": True, "evidence": data["evidence"],
        })
        auto_passed = True
    task, nodes, order = build_state(load_events(conn, task["task_id"]))
    return {"ok": True, "event_seq": evt["seq"], "auto_passed": auto_passed,
            "node": snapshot(task, nodes, order)["nodes"][order.index(node["id"])]}


def cmd_review(conn, args):
    task, nodes, order = _load_task(conn, args.task_id)
    node = nodes.get(args.node_id)
    report = json.loads(sys.stdin.read() if args.report in (None, "-") else Path(args.report).read_text(encoding="utf-8"))
    result = validate_review(task, node, report)
    verdict = result["verdict"]
    data = {"node_id": node["id"], "reviewer": report["reviewer"], "revision": report["revision"],
            "verdict": verdict, "report": report}
    if result.get("limitations"):
        data["limitations"] = result["limitations"]
    evt = append_event(conn, task["task_id"], "node.reviewed", data)
    task, nodes, order = build_state(load_events(conn, task["task_id"]))
    return {"ok": True, "event_seq": evt["seq"], "verdict": verdict, "limitations": result.get("limitations"),
            "task_status": task["status"], "node": snapshot(task, nodes, order)["nodes"][order.index(node["id"])]}


def cmd_block(conn, args):
    task, nodes, order = _load_task(conn, args.task_id)
    node = nodes.get(args.node_id)
    _require(node is not None, "unknown node")
    _require(node["status"] in ("running", "pending"), f"node {node['id']} cannot be blocked from status '{node['status']}'")
    evt = append_event(conn, task["task_id"], "node.blocked", {"node_id": node["id"], "reason": args.reason})
    task, nodes, order = build_state(load_events(conn, task["task_id"]))
    return {"ok": True, "event_seq": evt["seq"], "replan_needed": task["replan_needed"]}


def cmd_reopen(conn, args):
    task, nodes, order = _load_task(conn, args.task_id)
    node = nodes.get(args.node_id)
    _require(node is not None and node["status"] == "blocked", "node is not blocked")
    evt = append_event(conn, task["task_id"], "node.reopened", {"node_id": node["id"]})
    return {"ok": True, "event_seq": evt["seq"]}


def cmd_cancel(conn, args):
    task, nodes, order = _load_task(conn, args.task_id)
    node = nodes.get(args.node_id)
    _require(node is not None, "unknown node")
    _require(node["status"] in ("pending", "blocked", "failed", "running", "submitted"), f"node cannot be {args.kind} from status '{node['status']}'")
    evt = append_event(conn, task["task_id"], f"node.{args.kind}", {"node_id": node["id"], "reason": args.reason or ""})
    return {"ok": True, "event_seq": evt["seq"]}


def cmd_replan(conn, args):
    task, nodes, order = _load_task(conn, args.task_id)
    _require(task["status"] != "delivered", "task is already delivered")
    patch = json.loads(sys.stdin.read() if args.spec in (None, "-") else Path(args.spec).read_text(encoding="utf-8"))
    added = patch.get("added") or []
    updated = patch.get("updated") or []
    for node in added:
        _require(node.get("id") not in nodes, f"node '{node.get('id')}' already exists")
        validate_node_spec(node)
    existing = [nodes[nid]["spec"] for nid in order]
    merged = existing + added
    for upd in updated:
        _require(upd.get("id") in nodes, f"unknown node '{upd.get('id')}'")
        n = nodes[upd["id"]]
        _require(n["status"] in ("pending", "blocked"), f"node {n['id']} cannot be updated in status '{n['status']}'")
        merged = [dict(x, **({"difficulty": upd["difficulty"]} if x["id"] == upd["id"] and "difficulty" in upd else {}),
                       **({"depends_on": upd["depends_on"]} if x["id"] == upd["id"] and "depends_on" in upd else {})) for x in merged]
    validate_graph(merged)
    evt = append_event(conn, task["task_id"], "task.replanned", {
        "version": task["version"] + 1, "added": added, "updated": updated, "reason": patch.get("reason", ""),
    })
    task, nodes, order = build_state(load_events(conn, task["task_id"]))
    return {"ok": True, "event_seq": evt["seq"], "version": task["version"], "task": snapshot(task, nodes, order)}


def cmd_resume(conn, args):
    task, nodes, order = _load_task(conn, args.task_id)
    escalated = [nid for nid in order if nodes[nid]["status"] == "escalated"]
    _require(escalated, "task has no escalated nodes to resume")
    evt = append_event(conn, task["task_id"], "task.resumed", {"node_ids": escalated, "reason": args.reason or ""})
    task, nodes, order = build_state(load_events(conn, task["task_id"]))
    return {"ok": True, "event_seq": evt["seq"], "resumed": escalated, "task_status": task["status"]}


def cmd_deliver(conn, args):
    task, nodes, order = _load_task(conn, args.task_id)
    validate_delivery(task, nodes)
    evt = append_event(conn, task["task_id"], "task.delivered", {"summary": args.summary or ""})
    task, nodes, order = build_state(load_events(conn, task["task_id"]))
    return {"ok": True, "event_seq": evt["seq"], "task": snapshot(task, nodes, order)}


def cmd_recover(conn, args):
    task_ids = [args.task_id] if args.task_id else list_task_ids(conn)
    out = []
    for tid in task_ids:
        events = load_events(conn, tid)
        if not events:
            continue
        task, nodes, order = build_state(events)
        resumable = [nid for nid in order if nodes[nid]["status"] in ("running", "blocked")]
        out.append({"task_id": tid, "status": task["status"], "replan_needed": task["replan_needed"],
                    "resumable": [{"id": nid, "status": nodes[nid]["status"], "worker": nodes[nid].get("worker"),
                                   "revision": nodes[nid].get("revision"), "rework_rounds": nodes[nid]["rework_rounds"]}
                                  for nid in resumable],
                    "events": len(events), "last_seq": events[-1]["seq"]})
    return {"ok": True, "recovered": out}


def cmd_events(conn, args):
    events = load_events(conn, args.task_id)
    _require(events, f"unknown task '{args.task_id}'")
    return {"ok": True, "task_id": args.task_id, "events": [e for e in events if e["seq"] > (args.since or 0)]}


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", help="Override engine SQLite path (default: out-of-tree state root).")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("create", help="Create a task DAG (nodes JSON via --spec).")
    p.add_argument("--task-id")
    p.add_argument("--title")
    p.add_argument("--risk", choices=("low", "standard", "high"))
    p.add_argument("--group-id")
    p.add_argument("--spec", required=True, help="Path to nodes JSON or '-' for stdin.")
    p.add_argument("--policy-variant", choices=("A", "B"))

    p = sub.add_parser("status", help="Show task state, or list all tasks.")
    p.add_argument("--task-id")

    p = sub.add_parser("next", help="List dispatchable nodes.")
    p.add_argument("--task-id", required=True)

    p = sub.add_parser("dispatch", help="Dispatch a ready/rework node (policy validated).")
    p.add_argument("--task-id", required=True)
    p.add_argument("--node-id", required=True)
    p.add_argument("--worker", required=True)
    p.add_argument("--agent")
    p.add_argument("--model")
    p.add_argument("--effort")
    p.add_argument("--dispatch-id")

    p = sub.add_parser("complete", help="Record worker completion with locked revision.")
    p.add_argument("--task-id", required=True)
    p.add_argument("--node-id", required=True)
    p.add_argument("--revision", required=True)
    p.add_argument("--summary")
    p.add_argument("--evidence", action="append", default=[])

    p = sub.add_parser("review", help="Record an independent audit verdict (policy validated).")
    p.add_argument("--task-id", required=True)
    p.add_argument("--node-id", required=True)
    p.add_argument("--report", help="Path to review report JSON or '-' for stdin (default stdin).")

    p = sub.add_parser("block", help="Mark a node blocked (triggers replan flag).")
    p.add_argument("--task-id", required=True)
    p.add_argument("--node-id", required=True)
    p.add_argument("--reason", required=True)

    p = sub.add_parser("reopen", help="Reopen a blocked node.")
    p.add_argument("--task-id", required=True)
    p.add_argument("--node-id", required=True)

    for kind in ("cancel", "skip"):
        p = sub.add_parser(kind, help=f"Mark a node {kind}ed with a reason.")
        p.add_argument("--task-id", required=True)
        p.add_argument("--node-id", required=True)
        p.add_argument("--reason", default="")
        p.set_defaults(kind=kind)

    p = sub.add_parser("replan", help="Add/update nodes and bump task graph version.")
    p.add_argument("--task-id", required=True)
    p.add_argument("--spec", help="Path to replan JSON or '-' for stdin (default stdin).")

    p = sub.add_parser("resume", help="Resume an escalated task after a decision.")
    p.add_argument("--task-id", required=True)
    p.add_argument("--reason")

    p = sub.add_parser("deliver", help="Mark task delivered (policy validated).")
    p.add_argument("--task-id", required=True)
    p.add_argument("--summary")

    p = sub.add_parser("recover", help="Rebuild state from events and list resumable nodes.")
    p.add_argument("--task-id")

    p = sub.add_parser("events", help="List task events.")
    p.add_argument("--task-id", required=True)
    p.add_argument("--since", type=int, default=0)
    return parser


def main(argv=None):
    if os.getenv("DEV_ORCHESTRATION_WORKER"):
        print(json.dumps({"ok": False, "error": "Dispatched workers must not orchestrate recursively"}, ensure_ascii=False), file=sys.stderr)
        return 1
    parser = build_parser()
    args = parser.parse_args(argv)
    handlers = {
        "create": cmd_create, "status": cmd_status, "next": cmd_next, "dispatch": cmd_dispatch,
        "complete": cmd_complete, "review": cmd_review, "block": cmd_block, "reopen": cmd_reopen,
        "cancel": cmd_cancel, "skip": cmd_cancel, "replan": cmd_replan, "resume": cmd_resume,
        "deliver": cmd_deliver, "recover": cmd_recover, "events": cmd_events,
    }
    try:
        conn = connect(db_path(args.db))
        try:
            output = handlers[args.cmd](conn, args)
        finally:
            conn.close()
    except (PolicyError, ValueError, KeyError, TypeError, OSError, sqlite3.Error, json.JSONDecodeError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1
    print(json.dumps(output, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
