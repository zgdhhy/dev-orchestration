"""Discover installed Orca agents/models, enforce local model permissions, and validate dispatch args."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from filelock import exclusive_lock  # noqa: E402
import ledger  # noqa: E402
import evolve  # noqa: E402

DIFFICULTIES = ("low", "medium", "high", "extreme")
LEVELS = ("low", "medium", "high")
EXTREME_EFFORTS = {"max", "ultra", "persistent"}
RECOMMENDED_EFFORT = {"low": "low", "medium": "medium", "high": "high", "extreme": "xhigh"}


def _recommended_effort(difficulty, policy=None):
    return evolve.recommended_effort(difficulty, policy)


@contextmanager
def _directory_lock(directory):
    with exclusive_lock(directory):
        yield


def resolve_cli(explicit=None):
    if os.getenv("DEV_ORCHESTRATION_WORKER"):
        raise SystemExit("Dispatched workers must not orchestrate recursively")
    path = explicit or os.getenv("ORCA_CLI_COMMAND") or shutil.which("orca-ide")
    if not path:
        raise SystemExit("No usable Orca CLI found; run this skill inside an Orca session")
    try:
        proc = subprocess.run(
            [path, "orchestration", "run-current", "--json"],
            capture_output=True,
            text=True,
            timeout=15,
        )
        body = json.loads(proc.stdout) if proc.stdout.strip() else {}
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise SystemExit(f"Orca session unavailable: {exc}") from exc
    if proc.returncode != 0 or not body.get("ok"):
        raise SystemExit("Not in an active Orca orchestration session; check Orca status and retry")
    return path


def _orca_json(cli, *args, timeout=45):
    proc = subprocess.run(
        [cli, *args, "--environment", "local", "--json"],
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    body = json.loads(proc.stdout) if proc.stdout.strip() else {}
    return proc.returncode, body


def _normalize_model(raw):
    efforts = [e["value"] for e in raw.get("efforts", []) if isinstance(e, dict) and e.get("value")]
    item = {"id": raw["id"], "efforts": efforts}
    for key in ("label", "description"):
        if raw.get(key):
            item[key] = raw[key]
    if raw.get("isDefault"):
        item["is_default"] = True
    if raw.get("defaultEffort"):
        item["default_effort"] = raw["defaultEffort"]
    return item


def _tid(value):
    return isinstance(value, str) and bool(value) and value == value.strip()


def _catalog_cache_path(cli):
    base = Path(os.getenv("XDG_CACHE_HOME") or (Path.home() / ".cache")) / "dev-orchestration"
    key = hashlib.sha1(str(cli).encode("utf-8")).hexdigest()[:10]
    return base / f"catalog-{key}.json"


def _read_catalog_cache(cli, ttl_seconds, agent_ids=None):
    if ttl_seconds <= 0:
        return None
    path = _catalog_cache_path(cli)
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        ts = float(payload.get("ts") or 0)
        if time.time() - ts > ttl_seconds:
            return None
        agents = payload.get("agents")
        if not isinstance(agents, dict):
            return None
        if agent_ids is not None:
            wanted = set(agent_ids)
            if not wanted.issubset(agents.keys()):
                return None
            return {"agents": {k: agents[k] for k in wanted}}
        if payload.get("complete"):
            return {"agents": agents}
    except (OSError, ValueError, TypeError):
        return None
    return None


def _write_catalog_cache(cli, data, complete=False):
    path = _catalog_cache_path(cli)
    try:
        with exclusive_lock(path.parent):
            existing = {}
            if path.is_file():
                try:
                    prev = json.loads(path.read_text(encoding="utf-8"))
                    if isinstance(prev.get("agents"), dict):
                        existing = prev["agents"]
                except (OSError, ValueError):
                    existing = {}
            merged = dict(existing, **data.get("agents", {})) if not complete else dict(data.get("agents", {}))
            payload = {"ts": time.time(), "complete": complete, "agents": merged}
            with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
                pending = Path(tmp) / path.name
                pending.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
                pending.replace(path)
    except OSError:
        pass


def catalog(cli, agent_ids=None, cache_ttl=0):
    if cache_ttl > 0:
        cached = _read_catalog_cache(cli, cache_ttl, agent_ids=agent_ids)
        if cached is not None:
            return cached
    code, body = _orca_json(cli, "agent", "installed")
    if code != 0 or not body.get("ok"):
        raise RuntimeError("Failed to query installed Orca agents")
    installed = body.get("result", {}).get("agents", [])
    if agent_ids is not None:
        wanted = set(agent_ids)
        installed = [info for info in installed if info.get("id") in wanted]

    def inspect_agent(info):
        agent_id = info["id"]
        entry = {
            "id": agent_id,
            "name": info.get("name") or agent_id,
            "models": [],
        }
        try:
            rc, resp = _orca_json(cli, "agent", "models", "--agent", agent_id, "--worktree", "current")
        except (OSError, subprocess.SubprocessError, ValueError) as exc:
            entry["model_selection"] = "unavailable"
            entry["error"] = type(exc).__name__
            print(agent_id, type(exc).__name__, file=sys.stderr)
            return entry

        if rc == 0 and resp.get("ok"):
            models = resp.get("result", {}).get("models", [])
            entry["model_selection"] = "explicit"
            entry["models"] = [_normalize_model(m) for m in models if isinstance(m, dict) and m.get("id")]
            return entry

        err = resp.get("error") or {}
        if err.get("code") == "capability_unsupported":
            entry["model_selection"] = "default_only"
            entry["note"] = err.get("message") or "Uses agent default model configuration"
            return entry

        entry["model_selection"] = "unavailable"
        entry["error"] = err.get("message") or err.get("code") or f"exit {rc}"
        print(agent_id, entry["error"], file=sys.stderr)
        return entry

    if not installed:
        return {"agents": {}}
    with ThreadPoolExecutor(max_workers=min(8, len(installed))) as pool:
        results = list(pool.map(inspect_agent, installed))
    result = {"agents": {item["id"]: item for item in results}}
    if cache_ttl > 0:
        _write_catalog_cache(cli, result, complete=(agent_ids is None))
    return result


def whitelist_path():
    return Path.home() / ".config" / "dev-orchestration" / "whitelist.json"


def _parse_whitelist(path):
    if not path.exists():
        return {}
    text = path.read_text(encoding="utf-8").strip()
    if not text:
        return {}
    raw = json.loads(text)
    if not isinstance(raw, dict):
        raise ValueError("whitelist.json must be a JSON object")
    for agent, cfg in raw.items():
        _validate_rule(agent, cfg)
    return raw


def _validate_profile(agent, mid, prof):
    if prof is None:
        return
    if not isinstance(prof, dict) or not prof or set(prof) - {"tier", "cost", "note"}:
        raise ValueError(f"{agent}.profiles.{mid} only supports tier, cost, and note")
    for key in ("tier", "cost"):
        if key in prof and prof[key] is not None and prof[key] not in LEVELS:
            raise ValueError(f"{agent}.profiles.{mid}.{key} must be one of {LEVELS}")
    if "note" in prof and prof["note"] is not None and not isinstance(prof["note"], str):
        raise ValueError(f"{agent}.profiles.{mid}.note must be a string")


def _validate_rule(agent, cfg):
    if not _tid(agent):
        raise ValueError("Invalid agent ID")
    if not isinstance(cfg, dict) or not cfg or set(cfg) - {"enabled", "models", "prefixes", "note", "profiles"}:
        raise ValueError(f"{agent} only supports enabled, models, prefixes, note, and profiles")
    if not isinstance(cfg.get("enabled", False), bool):
        raise ValueError(f"{agent}.enabled must be a boolean")
    if "note" in cfg and cfg["note"] is not None and not isinstance(cfg["note"], str):
        raise ValueError(f"{agent}.note must be a string")
    models = cfg.get("models", {})
    if not isinstance(models, dict) or not all(
        _tid(mid) and isinstance(flag, bool) for mid, flag in models.items()
    ):
        raise ValueError(f"{agent}.models must map model IDs to booleans")
    prefixes = cfg.get("prefixes", [])
    if not isinstance(prefixes, list) or not all(
        isinstance(prefix, str) and prefix.endswith("/") and len(prefix) > 1
        and not any(c.isspace() or c in "*?[]" for c in prefix)
        for prefix in prefixes
    ):
        raise ValueError(f"{agent}.prefixes must be an array of channel prefixes ending with '/'")
    profiles = cfg.get("profiles", {})
    if not isinstance(profiles, dict):
        raise ValueError(f"{agent}.profiles must be a JSON object")
    for mid, prof in profiles.items():
        if not _tid(mid):
            raise ValueError(f"Invalid model ID in {agent}.profiles")
        _validate_profile(agent, mid, prof)


def _write_whitelist(path, toggles):
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        pending = Path(tmp) / path.name
        pending.write_text(json.dumps(toggles, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        pending.chmod(0o600)
        pending.replace(path)


def _allowed(cfg, mid):
    # Prefix rules constrain the entire channel. Explicit denials always win.
    prefixes = cfg.get("prefixes", [])
    flag = cfg.get("models", {}).get(mid)
    if prefixes:
        return flag is not False and any(mid.startswith(p) and mid != p for p in prefixes)
    return flag is True


def _attach_profile(model, profiles):
    prof = profiles.get(model["id"])
    return dict(model, profile=prof) if prof else dict(model)


def whitelist_view(data, rules):
    """Show discovery and effective permissions without changing stored rules."""
    agents = {}
    for agent, info in data["agents"].items():
        cfg = rules.get(agent, {})
        enabled = cfg.get("enabled", False)
        profiles = cfg.get("profiles", {})
        models = [
            dict(_attach_profile(m, profiles), enabled=enabled and _allowed(cfg, m["id"]))
            for m in info.get("models", [])
        ]
        entry = dict(info, enabled=enabled, prefixes=cfg.get("prefixes", []),
                     models=models, dispatchable=info["model_selection"] == "explicit"
                     and any(m["enabled"] for m in models))
        if cfg.get("note"):
            entry["agent_note"] = cfg["note"]
        agents[agent] = entry
    return {"whitelist_path": str(whitelist_path()), "agents": agents}


def update_whitelist(data, patch):
    """Only explicit edits change permissions. Discovery never prunes saved IDs."""
    if not isinstance(patch, dict) or not patch:
        raise ValueError("--set-whitelist requires a non-empty JSON object")
    path = whitelist_path()
    with _directory_lock(path.parent):
        rules = _parse_whitelist(path)
        for agent, delta in patch.items():
            _validate_rule(agent, delta)
            info = data["agents"].get(agent)
            if info is None and agent not in rules:
                raise ValueError(f"Unknown agent '{agent}'")
            cfg = rules.setdefault(agent, {"enabled": False})
            if "enabled" in delta:
                cfg["enabled"] = delta["enabled"]
            if "prefixes" in delta:
                cfg["prefixes"] = delta["prefixes"]
            if "note" in delta:
                note = delta["note"].strip() if isinstance(delta["note"], str) else ""
                if note:
                    cfg["note"] = note
                else:
                    cfg.pop("note", None)
            visible = {m["id"] for m in (info or {}).get("models", [])}
            for mid, flag in delta.get("models", {}).items():
                if mid not in visible and mid not in cfg.get("models", {}):
                    raise ValueError(f"Unknown model '{agent}/{mid}'")
                cfg.setdefault("models", {})[mid] = flag
                if flag and not _allowed(cfg, mid):
                    raise ValueError(f"Model '{mid}' is outside authorized channel prefixes for {agent}")
            for mid, prof in delta.get("profiles", {}).items():
                known = visible | set(cfg.get("models", {})) | set(cfg.get("profiles", {}))
                if mid not in known:
                    raise ValueError(f"Unknown model '{agent}/{mid}'")
                profs = cfg.setdefault("profiles", {})
                if prof is None:
                    profs.pop(mid, None)
                else:
                    cur = dict(profs.get(mid, {}))
                    for k, v in prof.items():
                        val = v.strip() if isinstance(v, str) else v
                        if val is None or val == "":
                            cur.pop(k, None)
                        else:
                            cur[k] = val
                    if cur:
                        profs[mid] = cur
                    else:
                        profs.pop(mid, None)
                if not profs:
                    cfg.pop("profiles", None)
        _write_whitelist(path, rules)
    return whitelist_view(data, rules)


def apply_whitelist(data, rules):
    filtered = {}
    for agent, info in data["agents"].items():
        cfg = rules.get(agent, {})
        if not cfg.get("enabled", False) or info.get("model_selection") != "explicit":
            continue
        profiles = cfg.get("profiles", {})
        models = [_attach_profile(m, profiles) for m in info["models"] if _allowed(cfg, m["id"])]
        if models:
            entry = dict(info, models=models)
            if cfg.get("note"):
                entry["agent_note"] = cfg["note"]
            filtered[agent] = entry
    return {"agents": filtered}


def _assignment_warnings(agent_id, model_info, difficulty, effort):
    warnings = []
    mid = model_info["id"]
    prof = model_info.get("profile")
    if not prof:
        warnings.append(f"No local profile for '{agent_id}/{mid}'; consider setting tier/cost/note via --set-whitelist")
    recommended = _recommended_effort(difficulty)
    if effort in EXTREME_EFFORTS and difficulty != "extreme":
        warnings.append(f"Extreme effort '{effort}' on '{difficulty}' difficulty; reserve max/ultra/persistent for extreme tasks")
    elif difficulty == "low" and effort in {"high", "xhigh"}:
        warnings.append(f"High effort '{effort}' on low difficulty; consider a lower effort to save quota")
    if difficulty in ("high", "extreme") and effort == "low":
        warnings.append(f"Low effort on '{difficulty}' difficulty; consider raising effort")
    if recommended and effort is not None and effort != recommended and not (
        difficulty == "extreme" and effort in ("high", "max", "ultra", "persistent")
    ) and not (difficulty == "medium" and effort == "default") and not (difficulty == "low" and effort in {"high", "xhigh"}):
        warnings.append(f"Recommended effort for '{difficulty}' difficulty is '{recommended}', got '{effort}'")
    if isinstance(prof, dict):
        if difficulty == "low" and prof.get("cost") == "high":
            warnings.append(f"High-cost model '{agent_id}/{mid}' on low difficulty; consider a lower-cost model")
        if difficulty in ("high", "extreme") and prof.get("tier") == "low":
            warnings.append(f"Low-tier model '{agent_id}/{mid}' on '{difficulty}' difficulty; consider a higher-tier model")
    return warnings


def _ledger_index():
    """Load local outcome evidence by (agent, model, difficulty); empty when the ledger is absent."""
    try:
        rows = ledger.report().get("groups", [])
    except (OSError, ValueError):
        return {}
    return {(r["agent"], r["model"], r["difficulty"]): {
        "dispatches": r["dispatches"],
        "avg_rework_rounds": r["avg_rework_rounds"],
        "audit_pass_rate": r["audit_pass_rate"],
        "p0_p1_total": r["p0_p1_total"],
        "escalations": r["escalations"],
    } for r in rows}


def assign(tasks, data):
    if not isinstance(tasks, list) or not tasks:
        raise ValueError("Submit a non-empty JSON array of task assignments")
    agents = data.get("agents", {})
    required_fields = {"role", "difficulty", "agent", "model", "effort"}
    ledger_index = _ledger_index()
    policy = evolve.load_policy()
    rows = []
    for idx, task in enumerate(tasks, 1):
        if not isinstance(task, dict) or not required_fields.issubset(task):
            raise ValueError(f"Item {idx} must include role, difficulty, agent, model, and effort")
        for key in ("role", "difficulty", "agent"):
            if not isinstance(task[key], str) or not task[key].strip():
                raise ValueError(f"Item {idx} field '{key}' must be a non-empty string")
        raw_domain = task.get("domain")
        if raw_domain is None:
            domain = "general"
        elif isinstance(raw_domain, str) and raw_domain.strip():
            domain = raw_domain.strip()
        else:
            raise ValueError(f"Item {idx} field 'domain' must be a non-empty string when provided")

        difficulty = task["difficulty"].strip()
        if difficulty not in DIFFICULTIES:
            raise ValueError(f"Item {idx} difficulty '{difficulty}' must be one of {list(DIFFICULTIES)}")

        agent_id = task["agent"].strip()
        model_id = task["model"]
        effort = task["effort"]
        info = agents.get(agent_id)
        if not info or info.get("model_selection") != "explicit":
            raise ValueError(f"Item {idx} agent '{agent_id}' is not installed, disabled by whitelist, or unavailable")

        flags = ["--agent", agent_id]
        if not isinstance(model_id, str) or not model_id.strip():
            raise ValueError(f"Item {idx} must specify an explicit model for agent '{agent_id}'")
        by_id = {m["id"]: m for m in info.get("models", [])}
        if model_id not in by_id:
            raise ValueError(f"Item {idx} model '{model_id}' is not available for agent '{agent_id}'")
        model_info = by_id[model_id]
        choices = model_info.get("efforts", [])
        if choices:
            if effort is None:
                default_hint = f" (default_effort={model_info['default_effort']})" if model_info.get("default_effort") else ""
                raise ValueError(f"Item {idx} model '{model_id}' supports effort{default_hint}; specify an explicit value from {choices}")
            if effort not in choices:
                raise ValueError(f"Item {idx} effort '{effort}' is invalid; choices: {choices}")
        elif effort is not None:
            raise ValueError(f"Item {idx} model '{model_id}' does not support effort; set null")
        flags.extend(["--model", model_id])
        if effort is not None:
            flags.extend(["--effort", effort])

        row = {
            "role": task["role"].strip(),
            "domain": domain,
            "difficulty": difficulty,
            "agent": agent_id,
            "model": model_id,
            "effort": effort,
            "args": flags,
            "recommended_effort": _recommended_effort(difficulty, policy),
        }
        suggested_model = evolve.recommended_model(difficulty, policy)
        if suggested_model:
            row["recommended_model"] = suggested_model
        evidence = ledger_index.get((agent_id, model_id, difficulty))
        if evidence:
            row["ledger"] = evidence
        warnings = _assignment_warnings(agent_id, model_info, difficulty, effort)
        if warnings:
            row["warnings"] = warnings
        rows.append(row)
    return rows


def main():
    parser = argparse.ArgumentParser(description="Discover Orca agents/models and validate dispatch args.")
    parser.add_argument("--cli", help="Explicit Orca CLI path")
    parser.add_argument("--cache-ttl", type=int, default=0, help="Optional catalog cache TTL in seconds for --list/--assign (default: 0, live query)")
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--list", action="store_true", help="Discover and return whitelist-authorized Orca agents and models")
    action.add_argument("--assign", type=json.loads, help="Validate a dispatch assignment JSON array and emit Orca CLI args")
    action.add_argument("--whitelist", action="store_true", help="Inspect all installed agents/models and whitelist status read-only")
    action.add_argument("--set-whitelist", type=json.loads, help="Apply an incremental whitelist patch JSON and return updated state")
    args = parser.parse_args()

    cli = resolve_cli(args.cli)
    try:
        if args.set_whitelist is not None:
            output = update_whitelist(catalog(cli), args.set_whitelist)
        else:
            rules = _parse_whitelist(whitelist_path())
            if args.whitelist:
                output = whitelist_view(catalog(cli), rules)
            elif args.list:
                raw = catalog(cli, cache_ttl=args.cache_ttl)
                if not raw.get("agents"):
                    parser.error("No installed agents found in the current Orca environment")
                data = apply_whitelist(raw, rules)
                if not data["agents"]:
                    parser.error("No authorized dispatchable models available; inspect with --whitelist")
                output = data
            else:
                if not isinstance(args.assign, list) or not args.assign:
                    raise ValueError("Submit a non-empty JSON array of task assignments")
                requested = {
                    t["agent"].strip()
                    for t in args.assign
                    if isinstance(t, dict) and isinstance(t.get("agent"), str) and t["agent"].strip()
                }
                # Query only the agents referenced by this batch instead of rescanning every installed client.
                raw = catalog(cli, agent_ids=requested, cache_ttl=args.cache_ttl)
                data = apply_whitelist(raw, rules)
                output = assign(args.assign, data)
    except (RuntimeError, OSError, subprocess.SubprocessError, ValueError) as exc:
        parser.error(str(exc))
    print(json.dumps(output, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
