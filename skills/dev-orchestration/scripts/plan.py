"""Discover models and validate explicit assignments without ranking."""
import argparse
from datetime import datetime
import hashlib
import sqlite3
import tempfile
import json
from pathlib import Path
import subprocess
import sys

LEVELS = ["low", "medium", "high", "xhigh"]
PROFILE_FIELDS = {"quota", "strengths", "status", "notes", "updated_at"}


def profile_path():
    return Path.home() / ".config/dev-orchestration/profiles.json"


def validate_profile(agent, info):
    if not isinstance(agent, str) or not agent.strip() or not isinstance(info, dict):
        raise ValueError(f"profiles.json 中 {agent} 配置无效")
    unknown = set(info) - PROFILE_FIELDS
    if unknown:
        raise ValueError(f"{agent} 包含不支持的画像字段: {', '.join(sorted(unknown))}")
    entry = {}
    for key in ("quota", "status", "updated_at"):
        if key in info:
            if not isinstance(info[key], str) or not info[key].strip():
                raise ValueError(f"{agent} 的 {key} 必须为非空字符串")
            entry[key] = info[key].strip()
    if "strengths" in info:
        if not isinstance(info["strengths"], list) or not all(
            isinstance(x, str) and x.strip() for x in info["strengths"]
        ):
            raise ValueError(f"{agent} 的 strengths 必须为非空字符串列表")
        entry["strengths"] = [x.strip() for x in info["strengths"]]
    if "notes" in info:
        if not isinstance(info["notes"], str):
            raise ValueError(f"{agent} 的 notes 必须为字符串")
        if info["notes"].strip():
            entry["notes"] = info["notes"].strip()
    return entry


def load_profiles():
    path = profile_path()
    if not path.exists():
        return {}
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError("profiles.json 必须为 JSON 对象")
    profiles = {}
    for agent, info in raw.items():
        entry = validate_profile(agent, info)
        if entry:
            profiles[agent] = entry
    return profiles


def update_profiles(patch):
    if not isinstance(patch, dict) or not patch:
        raise ValueError("--update-profile 需要非空 JSON 对象")
    path = profile_path()
    current = load_profiles()
    now = datetime.now().isoformat(timespec="seconds")
    updated = {}
    for agent, delta in patch.items():
        if not isinstance(agent, str) or not agent.strip() or not isinstance(delta, dict):
            raise ValueError(f"{agent} 的更新内容必须为 JSON 对象")
        unknown = set(delta) - (PROFILE_FIELDS - {"updated_at"})
        if unknown:
            raise ValueError(f"{agent} 包含不支持的画像字段: {', '.join(sorted(unknown))}")
        merged = dict(current.get(agent, {}))
        for key, value in delta.items():
            if value is None:
                merged.pop(key, None)
            else:
                merged[key] = value
        merged["updated_at"] = now
        entry = validate_profile(agent, merged)
        current[agent] = entry
        updated[agent] = entry
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as tmp:
        json.dump(current, tmp, ensure_ascii=False, indent=2)
        tmp.write("\n")
    Path(tmp.name).replace(path)
    return updated


def load_history():
    key = hashlib.sha256(str(Path.cwd()).encode()).hexdigest()
    db_path = Path.home() / ".local/state/orca-dev" / key / "ledger.sqlite"
    if not db_path.exists():
        return {}
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
        rows = conn.execute("""
            SELECT agent,model,domain,level,count(*) AS samples,
            round(avg(outcome='pass' AND repairs=0),3) AS first_pass,
            round(avg(seconds),1) AS avg_seconds,round(avg(repairs),2) AS avg_repairs
            FROM results GROUP BY agent,model,domain,level""").fetchall()
        conn.close()
    except sqlite3.Error:
        return {}
    grouped = {}
    for row in rows:
        item = dict(row)
        grouped.setdefault((item.pop("agent"), item.pop("model")), []).append(item)
    return grouped


def load_observed():
    state_root = Path.home() / ".local/state/orca-dev"
    if not state_root.exists():
        return {}
    buckets = {}
    for db_path in state_root.glob("*/ledger.sqlite"):
        try:
            conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
            conn.row_factory = sqlite3.Row
            rows = conn.execute("""
                SELECT agent,domain,count(*) AS samples,
                sum(CASE WHEN outcome='pass' AND repairs=0 THEN 1 ELSE 0 END) AS first_passes,
                sum(repairs) AS total_repairs
                FROM results GROUP BY agent,domain""").fetchall()
            conn.close()
        except sqlite3.Error:
            continue
        for row in rows:
            slot = buckets.setdefault((row["agent"], row["domain"]), [0, 0, 0])
            slot[0] += row["samples"]
            slot[1] += row["first_passes"]
            slot[2] += row["total_repairs"]
    observed = {}
    for (agent, domain), (samples, first_passes, total_repairs) in sorted(buckets.items()):
        observed.setdefault(agent, {})[domain] = dict(
            samples=samples,
            first_pass=round(first_passes / samples, 3),
            avg_repairs=round(total_repairs / samples, 2),
        )
    return observed


def catalog(cli, pool):
    if cli == "native":
        from native import catalog as local_catalog
        return local_catalog(pool)
    def query(*args):
        p = subprocess.run([cli, "agent", *args, "--environment", "local", "--json"],
                           capture_output=True, text=True, timeout=45, check=True)
        return json.loads(p.stdout)["result"]

    installed = {a["id"] for a in query("installed")["agents"]}
    available = {}
    for agent, ids in pool.items():
        if agent not in installed:
            continue
        try:
            for model in query("models", "--agent", agent, "--worktree", "current")["models"]:
                if model["id"].startswith(ids):
                    available[agent, model["id"]] = model
        except (subprocess.SubprocessError, KeyError, ValueError) as error:
            print(agent, type(error).__name__, file=sys.stderr)
    return available


def snapshot(cli, pool, run, refresh=False):
    if not run:
        return catalog(cli, pool)
    key = json.dumps([cli, str(Path.cwd()), pool, run], sort_keys=True)
    root = Path.home()/".cache"/"orca-dev-plans"
    root.mkdir(parents=True, mode=0o700, exist_ok=True)
    path = root / (hashlib.sha256(key.encode()).hexdigest() + ".json")
    if not refresh:
        try:
            return {(a, m["id"]): m for a, m in json.loads(path.read_text())}
        except (OSError, ValueError, KeyError, TypeError):
            pass
    else:
        path.unlink(missing_ok=True)
    data = catalog(cli, pool)
    if data:
        with tempfile.NamedTemporaryFile(mode="w", dir=root, delete=False) as tmp:
            json.dump([(a, m) for (a, _), m in data.items()], tmp)
        Path(tmp.name).replace(path)
    return data


def efforts(agent, model):
    if agent == "opencode":
        return []
    return [e["value"] for e in model.get("efforts", []) if e.get("value")]


def plan(tasks, config, available, mode):
    if not isinstance(tasks, list) or not 1 <= len(tasks) <= config["parallel"]:
        raise ValueError("请提交一个非空批次，数量不得超过并发上限")
    rows = []
    fields = {"role", "domain", "difficulty", "agent", "model", "effort"}
    for i, task in enumerate(tasks, 1):
        if not isinstance(task, dict) or set(task) != fields or not all(
            isinstance(task[k], str) and task[k].strip() for k in fields - {"effort"}
        ):
            raise ValueError(f"第 {i} 项需要 role/domain/difficulty/agent/model/effort 六个字段")
        agent, mid, effort = task["agent"], task["model"], task["effort"]
        if task["difficulty"] not in LEVELS:
            raise ValueError(f"第 {i} 项难度无效")
        if (agent, mid) not in available or agent not in config["pool"] or not mid.startswith(config["pool"][agent]):
            raise ValueError(f"第 {i} 项渠道或型号不可用，请主控重选")
        if "参谋" in task["role"] and task["domain"] != "design":
            raise ValueError("参谋须声明 design")
        if task["domain"] == "design" and agent not in ("codex", "antigravity"):
            raise ValueError("参谋只允许 Codex 或 Antigravity")
        choices = efforts(agent, available[agent, mid])
        if (choices and effort not in choices) or (not choices and effort is not None):
            raise ValueError(f"第 {i} 项档位不可用，请主控明确选择 {choices or [None]}")
        if mode == "native" and agent == "antigravity" and not choices:
            raise ValueError("独立 agy 需要明确档位")
        flags = ["--agent", agent, "--model", mid]
        if effort is not None:
            flags.extend(["--effort", effort])
        rows.append(dict(role=task["role"], domain=task["domain"], difficulty=task["difficulty"],
                         batch=1, mode=mode, args=flags, explicit=True,
                         existing_workspace_only=mode == "orca" and agent == "opencode"))
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run", help="本次编排唯一 ID")
    parser.add_argument("--refresh", action="store_true")
    parser.add_argument("--cli")
    parser.add_argument("--mode", choices=["auto","native","orca"],default="auto")
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--list", action="store_true", help="列出授权目录、本机画像和历史实绩")
    action.add_argument("--assign", type=json.loads, help="主控明确指定的单批 JSON 数组")
    action.add_argument("--update-profile", type=json.loads, help="增量更新本机 Agent 画像 JSON")
    args = parser.parse_args()
    if args.update_profile is not None:
        try:
            updated = update_profiles(args.update_profile)
        except (OSError, ValueError) as error:
            parser.error(str(error))
        print(json.dumps(updated, ensure_ascii=False, indent=2))
        sys.exit(0)
    config = json.loads(Path(__file__).resolve().parents[1].joinpath("pool.json").read_text())
    from native import detect, extensions
    import os
    if os.getenv("DEV_ORCHESTRATION_WORKER"):
        parser.error("禁止递归")
    cli = "native" if args.mode=="native" else detect(args.cli)
    if args.mode=="orca" and cli=="native":
        parser.error("没有可用的 Orca 会话")
    extra = extensions()
    config["pool"].update({k:v.get("prefix","") for k,v in extra.items()})
    run = args.run
    if run and extra:
        run += ":" + hashlib.sha256(json.dumps(extra, sort_keys=True).encode()).hexdigest()
    data = snapshot(cli, config["pool"], run, args.refresh)
    mode = "native" if cli == "native" else "orca"
    if not data:
        parser.error("授权池内没有可查询的模型，请检查客户端和目录")
    if args.list:
        try:
            profiles = load_profiles()
        except (OSError, ValueError) as error:
            parser.error(str(error))
        hist = load_history()
        observed = load_observed()
        agents_summary = {}
        for agent, _ in data:
            entry = agents_summary.setdefault(agent, {"models": 0})
            entry["models"] += 1
        for agent, entry in agents_summary.items():
            if agent in profiles:
                entry["profile"] = profiles[agent]
            if agent in observed:
                entry["observed"] = observed[agent]
        model_rows = []
        for (a, m), info in data.items():
            row = dict(agent=a, model=m, efforts=efforts(a, info), description=info.get("description", ""))
            if (a, m) in hist:
                row["history"] = hist[(a, m)]
            model_rows.append(row)
        rows = dict(mode=mode, parallel=config["parallel"],
                    agents=dict(sorted(agents_summary.items())),
                    models=model_rows)
    else:
        try:
            rows = plan(args.assign, config, data, mode)
        except ValueError as error:
            parser.error(str(error))
    print(json.dumps(rows, ensure_ascii=False, indent=2))
