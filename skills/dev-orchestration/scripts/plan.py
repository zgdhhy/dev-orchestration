"""Orca dispatch planner. Each input describes one independent assignment."""
import argparse
import hashlib
import tempfile
import re
import json
from pathlib import Path
import subprocess
import sys

LEVELS = ["low", "medium", "high", "xhigh"]


def series(mid):
    name = mid.lower()
    opus = re.fullmatch(r"claude-opus-(\d+)(?:[-.](\d+))?", name)
    if opus:
        return "claude-opus", ((int(opus[1]), int(opus[2] or 0)), 0)
    if re.search(r'(preview|experimental|beta|alpha|orchestrator|/model-)', name):
        return None, ()
    match = re.fullmatch(r'(.+?)(\d+(?:\.\d+)*)(-[a-z]+(?:-[a-z]+)*)?(?:-(\d{4}|\d{8}))?', name)
    if not match:
        return None, ()
    prefix, version, suffix, build = match.groups()
    return prefix.rstrip('-') + (suffix or ''), (tuple(map(int, version.split('.'))), int(build or 0))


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


def plan(tasks, config, available, preferred=None, assess=None, lead=None):
    if not available:
        raise ValueError("授权池内没有可查询的模型，请检查 Orca 或模型配置")
    if isinstance(assess, list):
        if len(assess) != len(tasks) or any(x is not None and not isinstance(x, dict) for x in assess):
            raise ValueError("评估列表须与任务一一对应")
        rows = []
        for i, (task, item) in enumerate(zip(tasks, assess)):
            row = plan([task], config, available, preferred, item, lead)[0]
            row["batch"] = 1 + i // config["parallel"]
            rows.append(row)
        return rows
    if assess is not None:
        if preferred or len(tasks) != 1 or not isinstance(assess, dict) or not assess:
            raise ValueError("每次只能评估一个任务，需提供胜任者且不能同时指定偏好")
        for pair in assess.values():
            if not isinstance(pair, list) or len(pair)!=2 or any(type(x)!=int or x<0 for x in pair):
                raise ValueError("需要两个非负整数表示额度压力和耗时")
    result = []
    for i, task in enumerate(tasks):
        role, domain, level = task.split(":")
        advisor = domain == "design" or "参谋" in role
        if advisor:
            domain = "design"
            level = "xhigh" if level == "xhigh" else "high"
        order = config["routes"].get(domain, config["routes"]["general"])[level]
        eligible = available
        if advisor:
            newest = {}
            for key in available:
                family, version = series(key[1])
                if config["advisor"].get(family) == key[0]:
                    if family not in newest or version > newest[family][0]:
                        newest[family] = (version, key)
            eligible = [key for _, key in newest.values()]
            if not eligible:
                raise ValueError("无可用旗舰参谋，禁止降级")
        candidates = [key for key in eligible if not preferred or key[1] == preferred]
        if assess is not None:
            candidates = [k for k in candidates if k[1] in assess]
            if not candidates:
                raise ValueError("已评估的胜任者均不可用")
        elif not preferred:
            candidates = [k for k in candidates if series(k[1])[0] in order]
        if not preferred and not candidates:
            raise ValueError("无匹配候选，请使用 --assess 评估")
        if not candidates:
            raise ValueError("指定型号不在当前授权目录中")
        if advisor and lead:
            other = [k for k in candidates if k[1].split("-")[0] != lead]
            candidates = other or candidates
        rank = LEVELS.index(level)
        def score(key):
            family, version = series(key[1])
            quota, duration = assess[key[1]] if assess is not None else (int(key[0] != "opencode"), 0) if level in ("low", "medium") else (0, 0)
            return (-quota, -duration, -order.index(family) if family in order else -len(order), version)
        agent, mid = max(candidates, key=score)
        model = available[agent, mid]
        flags = ["--agent", agent, "--model", mid]
        choices = [e["value"] for e in model.get("efforts", []) if e["value"] in LEVELS]
        if agent != "opencode" and choices:
            effort = min(choices, key=lambda e: abs(LEVELS.index(e)-rank))
            flags.extend(["--effort", effort])
        result.append(dict(role=role, domain=domain, assessed=assess is not None, batch=1+i//config["parallel"], args=flags, difficulty=level,
                           fallback=not preferred and series(mid)[0] != order[0], existing_workspace_only=agent=="opencode"))
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--run", help="本次编排唯一 ID")
    parser.add_argument("--refresh", action="store_true")
    parser.add_argument("--lead", choices=["gpt","gemini","claude","other"], help="主控模型家族")
    parser.add_argument("--cli")
    parser.add_argument("--mode", choices=["auto","native","orca"],default="auto")
    parser.add_argument("--assess", type=json.loads, help="胜任模型 ID 到 [额度压力,耗时] 等级的映射")
    parser.add_argument("--prefer", help="经任务评估指定的授权模型 ID")
    parser.add_argument("--exclude", action="append", default=[], choices=["codex","antigravity","opencode"])
    parser.add_argument("tasks", nargs="+", help="专业角色:方向:推理强度")
    args = parser.parse_args()
    config = json.loads(Path(__file__).resolve().parents[1].joinpath("pool.json").read_text())
    from native import detect
    import os
    if os.getenv("DEV_ORCHESTRATION_WORKER"):
        parser.error("禁止递归")
    cli = "native" if args.mode=="native" else detect(args.cli)
    if args.mode=="orca" and cli=="native":
        parser.error("没有可用的 Orca 会话")
    data = snapshot(cli, config["pool"], args.run, args.refresh)
    available = {k:v for k,v in data.items() if k[0] not in args.exclude}
    rows=plan(args.tasks, config, available, args.prefer, args.assess, args.lead)
    for row in rows:
        row["mode"]="native" if cli=="native" else "orca"
        if cli=="native":
            row["existing_workspace_only"]=False
    print(json.dumps(rows,ensure_ascii=False,indent=2))
