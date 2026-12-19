"""Discover installed Orca agents/models, enforce local model permissions, and validate dispatch args."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

try:
    import fcntl
except ImportError:
    fcntl = None


@contextmanager
def _directory_lock(directory):
    directory.mkdir(parents=True, mode=0o700, exist_ok=True)
    if fcntl is None:
        yield
        return
    # The directory stays stable across atomic replacements of the whitelist.
    fd = os.open(directory, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def resolve_cli(explicit=None):
    if os.getenv("DEV_ORCHESTRATION_WORKER"):
        raise SystemExit("受派执行者禁止递归编排")
    path = explicit or os.getenv("ORCA_CLI_COMMAND") or shutil.which("orca-ide")
    if not path:
        raise SystemExit("未检测到可用的 Orca CLI，请在 Orca 会话中使用本技能")
    try:
        proc = subprocess.run(
            [path, "orchestration", "run-current", "--json"],
            capture_output=True,
            text=True,
            timeout=15,
        )
        body = json.loads(proc.stdout) if proc.stdout.strip() else {}
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise SystemExit(f"Orca 会话不可用: {exc}") from exc
    if proc.returncode != 0 or not body.get("ok"):
        raise SystemExit("当前不在可用的 Orca 编排会话中，请核对 Orca 状态后再试")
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
    item = {
        "id": raw["id"],
        "efforts": efforts,
    }
    if raw.get("label"):
        item["label"] = raw["label"]
    if raw.get("description"):
        item["description"] = raw["description"]
    if raw.get("isDefault"):
        item["is_default"] = True
    if raw.get("defaultEffort"):
        item["default_effort"] = raw["defaultEffort"]
    return item


def catalog(cli):
    code, body = _orca_json(cli, "agent", "installed")
    if code != 0 or not body.get("ok"):
        raise RuntimeError("无法查询 Orca 已安装的 Agent 列表")
    installed = body.get("result", {}).get("agents", [])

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
            entry["note"] = err.get("message") or "使用 Agent 自身默认模型配置"
            return entry

        entry["model_selection"] = "unavailable"
        entry["error"] = err.get("message") or err.get("code") or f"exit {rc}"
        print(agent_id, entry["error"], file=sys.stderr)
        return entry

    if not installed:
        return {"agents": {}}
    workers = min(8, len(installed))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(inspect_agent, installed))
    return {"agents": {item["id"]: item for item in results}}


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
        raise ValueError("whitelist.json 必须为 JSON 对象")
    for agent, cfg in raw.items():
        _validate_rule(agent, cfg)
    return raw


def _validate_rule(agent, cfg):
    if not isinstance(agent, str) or not agent or agent != agent.strip():
        raise ValueError("无效的 Agent ID")
    if not isinstance(cfg, dict) or not cfg or set(cfg) - {"enabled", "models", "prefixes"}:
        raise ValueError(f"{agent} 仅支持 enabled、models 和 prefixes")
    if not isinstance(cfg.get("enabled", False), bool):
        raise ValueError(f"{agent}.enabled 必须为布尔值")
    models = cfg.get("models", {})
    if not isinstance(models, dict) or not all(
        isinstance(mid, str) and mid and mid == mid.strip() and isinstance(flag, bool)
        for mid, flag in models.items()
    ):
        raise ValueError(f"{agent}.models 必须为模型 ID 到布尔值的映射")
    prefixes = cfg.get("prefixes", [])
    if not isinstance(prefixes, list) or not all(
        isinstance(prefix, str) and prefix.endswith("/") and len(prefix) > 1
        and not any(c.isspace() or c in "*?[]" for c in prefix)
        for prefix in prefixes
    ):
        raise ValueError(f"{agent}.prefixes 必须是以 / 结尾的渠道前缀数组")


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


def whitelist_view(data, rules):
    """Show discovery and effective permissions without changing stored rules."""
    agents = {}
    for agent, info in data["agents"].items():
        cfg = rules.get(agent, {})
        enabled = cfg.get("enabled", False)
        models = [
            dict(m, enabled=enabled and _allowed(cfg, m["id"]))
            for m in info.get("models", [])
        ]
        agents[agent] = dict(info, enabled=enabled, prefixes=cfg.get("prefixes", []),
                             models=models, dispatchable=info["model_selection"] == "explicit"
                             and any(m["enabled"] for m in models))
    return {"whitelist_path": str(whitelist_path()), "agents": agents}


def update_whitelist(data, patch):
    """Only explicit edits change permissions. Discovery never prunes saved IDs."""
    if not isinstance(patch, dict) or not patch:
        raise ValueError("--set-whitelist 需要非空 JSON 对象")
    path = whitelist_path()
    with _directory_lock(path.parent):
        rules = _parse_whitelist(path)
        for agent, delta in patch.items():
            _validate_rule(agent, delta)
            info = data["agents"].get(agent)
            if info is None and agent not in rules:
                raise ValueError(f"未知 Agent '{agent}'")
            cfg = rules.setdefault(agent, {"enabled": False})
            if "enabled" in delta:
                cfg["enabled"] = delta["enabled"]
            if "prefixes" in delta:
                cfg["prefixes"] = delta["prefixes"]
            visible = {m["id"] for m in (info or {}).get("models", [])}
            for mid, flag in delta.get("models", {}).items():
                if mid not in visible and mid not in cfg.get("models", {}):
                    raise ValueError(f"未知模型 '{agent}/{mid}'")
                cfg.setdefault("models", {})[mid] = flag
                if flag and not _allowed(cfg, mid):
                    raise ValueError(f"模型 '{mid}' 超出 {agent} 已授权的渠道范围")
        _write_whitelist(path, rules)
    return whitelist_view(data, rules)


def apply_whitelist(data, rules):
    filtered = {}
    for agent, info in data["agents"].items():
        cfg = rules.get(agent, {})
        if not cfg.get("enabled", False) or info.get("model_selection") != "explicit":
            continue
        models = [m for m in info["models"] if _allowed(cfg, m["id"])]
        if models:
            filtered[agent] = dict(info, models=models)
    return {"agents": filtered}


def assign(tasks, data):
    if not isinstance(tasks, list) or not tasks:
        raise ValueError("请提交非空的任务批次 JSON 数组")
    agents = data.get("agents", {})
    fields = {"role", "domain", "difficulty", "agent", "model", "effort"}
    rows = []
    for idx, task in enumerate(tasks, 1):
        if not isinstance(task, dict) or set(task) != fields:
            raise ValueError(f"第 {idx} 项需要 role/domain/difficulty/agent/model/effort 六个字段")
        for key in ("role", "domain", "difficulty", "agent"):
            if not isinstance(task[key], str) or not task[key].strip():
                raise ValueError(f"第 {idx} 项 {key} 必须为非空字符串")

        agent_id = task["agent"].strip()
        model_id = task["model"]
        effort = task["effort"]
        info = agents.get(agent_id)
        if not info or info.get("model_selection") != "explicit":
            raise ValueError(f"第 {idx} 项 Agent '{agent_id}' 未安装、已被白名单禁用或当前不可用")

        flags = ["--agent", agent_id]
        if not isinstance(model_id, str) or not model_id.strip():
            raise ValueError(f"第 {idx} 项请为 Agent '{agent_id}' 指定具体 model")
        by_id = {m["id"]: m for m in info.get("models", [])}
        if model_id not in by_id:
            raise ValueError(f"第 {idx} 项模型 '{model_id}' 不在 '{agent_id}' 当前可用列表中")
        choices = by_id[model_id].get("efforts", [])
        if effort is not None:
            if not choices:
                raise ValueError(f"第 {idx} 项模型 '{model_id}' 不支持 effort，请填 null")
            if effort not in choices:
                raise ValueError(f"第 {idx} 项 effort '{effort}' 不可用，可选值: {choices}")
        flags.extend(["--model", model_id])
        if effort is not None:
            flags.extend(["--effort", effort])

        rows.append(
            {
                "role": task["role"].strip(),
                "domain": task["domain"].strip(),
                "difficulty": task["difficulty"].strip(),
                "agent": agent_id,
                "model": model_id,
                "effort": effort,
                "args": flags,
            }
        )
    return rows


def main():
    parser = argparse.ArgumentParser(description="Discover Orca agents/models and validate dispatch args.")
    parser.add_argument("--cli", help="显式指定 Orca CLI 路径")
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--list", action="store_true", help="自动发现并返回白名单中已启用的 Orca Agent 与模型")
    action.add_argument("--assign", type=json.loads, help="校验主控指定的单批派发 JSON 数组并生成 Orca 参数")
    action.add_argument("--whitelist", action="store_true", help="只读查看本机全部 Agent/模型及当前白名单开关状态")
    action.add_argument("--set-whitelist", type=json.loads, help="增量更新本机白名单开关 JSON 并返回最新状态")
    args = parser.parse_args()

    cli = resolve_cli(args.cli)
    try:
        if args.set_whitelist is not None:
            output = update_whitelist(catalog(cli), args.set_whitelist)
        else:
            raw = catalog(cli)
            rules = _parse_whitelist(whitelist_path())
            if args.whitelist:
                output = whitelist_view(raw, rules)
            else:
                if not raw.get("agents"):
                    parser.error("当前 Orca 环境中没有已安装的 Agent")
                data = apply_whitelist(raw, rules)
                if not data["agents"]:
                    parser.error("没有可派发的已授权模型。请用 --whitelist 检查授权与工作区")
                output = data if args.list else assign(args.assign, data)
    except (RuntimeError, OSError, subprocess.SubprocessError, ValueError) as exc:
        parser.error(str(exc))
    print(json.dumps(output, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
