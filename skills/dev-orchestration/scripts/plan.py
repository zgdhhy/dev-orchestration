"""Discover models and validate explicit assignments without ranking."""
import argparse
import hashlib
import tempfile
import json
from pathlib import Path
import subprocess
import sys

LEVELS = ["low", "medium", "high", "xhigh"]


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
    action.add_argument("--list", action="store_true", help="列出授权目录和可传档位")
    action.add_argument("--assign", type=json.loads, help="主控明确指定的单批 JSON 数组")
    args = parser.parse_args()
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
        agent_counts = {}
        for agent, _ in data:
            agent_counts[agent] = agent_counts.get(agent, 0) + 1
        rows = dict(mode=mode, parallel=config["parallel"],
                    agents=dict(sorted(agent_counts.items())),
                    models=[
                        dict(agent=a, model=m, efforts=efforts(a, info), description=info.get("description", ""))
                        for (a, m), info in data.items()])
    else:
        try:
            rows = plan(args.assign, config, data, mode)
        except ValueError as error:
            parser.error(str(error))
        used_agents = {row["args"][1] for row in rows}
        all_agents = sorted({agent for agent, _ in data})
        if len(rows) > 1 and len(used_agents) == 1 and len(all_agents) > 1:
            sole = next(iter(used_agents))
            others = ", ".join(a for a in all_agents if a != sole)
            print(
                f"提示：当前批次 {len(rows)} 项任务均指派给了 {sole}，目录中还有其他可用 Agent（{others}）。"
                "主控所属或擅长该任务的 Agent 可以继续使用，但请确认是否适合与其他可用 Agent 搭配分摊，并在分工说明中简述原因。",
                file=sys.stderr,
            )
    print(json.dumps(rows, ensure_ascii=False, indent=2))
