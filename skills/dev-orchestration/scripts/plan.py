"""Discover installed Orca agents/models, sync local toggle whitelist, and validate dispatch args."""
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

try:
    import fcntl
except ImportError:
    fcntl = None


@contextmanager
def _file_lock(lock_path):
    lock_path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    with lock_path.open("a+", encoding="utf-8") as handle:
        if fcntl is not None:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            if fcntl is not None:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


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


def snapshot(cli, run, refresh=False):
    if not run:
        return catalog(cli)
    key = json.dumps([cli, str(Path.cwd()), run], sort_keys=True)
    root = Path.home() / ".cache" / "orca-dev-plans"
    root.mkdir(parents=True, mode=0o700, exist_ok=True)
    path = root / (hashlib.sha256(key.encode()).hexdigest() + ".json")
    if not refresh:
        try:
            cached = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(cached, dict) and isinstance(cached.get("agents"), dict):
                return cached
        except (OSError, ValueError, TypeError):
            pass
    else:
        path.unlink(missing_ok=True)
    data = catalog(cli)
    if data.get("agents"):
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=root, delete=False) as tmp:
            json.dump(data, tmp, ensure_ascii=False)
        Path(tmp.name).replace(path)
    return data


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
    parsed = {}
    for agent, cfg in raw.items():
        if not isinstance(agent, str) or not agent.strip():
            raise ValueError("whitelist.json 的键必须为非空 Agent ID")
        key = agent.strip()
        if not isinstance(cfg, dict):
            raise ValueError(f"whitelist.json 中 '{key}' 必须为对象（含 enabled / models）")
        unknown = set(cfg) - {"enabled", "models"}
        if unknown:
            raise ValueError(f"whitelist.json 中 '{key}' 包含无效字段: {', '.join(sorted(unknown))}")
        enabled = cfg.get("enabled", True)
        if not isinstance(enabled, bool):
            raise ValueError(f"whitelist.json 中 '{key}.enabled' 必须为布尔值 true/false")
        entry = {"enabled": enabled}
        if "models" in cfg:
            models = cfg["models"]
            if not isinstance(models, dict) or not all(
                isinstance(m, str) and m.strip() and isinstance(v, bool) for m, v in models.items()
            ):
                raise ValueError(f"whitelist.json 中 '{key}.models' 必须为 {{模型ID: true/false}} 映射")
            entry["models"] = {m.strip(): v for m, v in models.items()}
        parsed[key] = entry
    return parsed


def _write_whitelist(path, toggles):
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as tmp:
        json.dump(toggles, tmp, ensure_ascii=False, indent=2)
        tmp.write("\n")
    Path(tmp.name).replace(path)


def _merge_with_catalog(data, existing):
    synced = {}
    for agent_id, info in data.get("agents", {}).items():
        prev = existing.get(agent_id, {})
        enabled = prev.get("enabled", True)
        mode = info.get("model_selection")
        if mode == "unavailable":
            entry = {"enabled": enabled}
            if "models" in prev:
                entry["models"] = dict(prev["models"])
            synced[agent_id] = entry
        elif mode == "default_only":
            synced[agent_id] = {"enabled": enabled}
        else:
            prev_models = prev.get("models", {})
            synced[agent_id] = {
                "enabled": enabled,
                "models": {m["id"]: prev_models.get(m["id"], True) for m in info.get("models", [])},
            }
    return synced


def sync_whitelist(data):
    """Sync whitelist.json with live Orca agents/models while preserving user false toggles."""
    path = whitelist_path()
    with _file_lock(path.with_suffix(".lock")):
        existing = _parse_whitelist(path)
        synced = _merge_with_catalog(data, existing)
        if not path.exists() or synced != existing:
            _write_whitelist(path, synced)
    return synced


def whitelist_view(data, toggles):
    """Return full agent/model catalog annotated with current enabled/disabled status."""
    agents = {}
    for agent_id, info in data.get("agents", {}).items():
        cfg = toggles.get(agent_id, {"enabled": True})
        entry = dict(info)
        entry["enabled"] = cfg.get("enabled", True)
        if info.get("model_selection") == "explicit":
            model_flags = cfg.get("models", {})
            entry["models"] = [
                dict(m, enabled=model_flags.get(m["id"], True)) for m in info.get("models", [])
            ]
        agents[agent_id] = entry
    return {"whitelist_path": str(whitelist_path()), "agents": agents}


def update_whitelist(data, patch):
    """Apply validated partial toggle updates to whitelist.json and return updated view."""
    if not isinstance(patch, dict) or not patch:
        raise ValueError("--set-whitelist 需要非空 JSON 对象")
    path = whitelist_path()
    with _file_lock(path.with_suffix(".lock")):
        existing = _parse_whitelist(path)
        synced = _merge_with_catalog(data, existing)
        for agent_id, delta in patch.items():
            if not isinstance(agent_id, str) or not agent_id.strip():
                raise ValueError("Agent ID 必须为非空字符串")
            key = agent_id.strip()
            if key not in synced:
                raise ValueError(f"Agent '{key}' 不在当前本机已安装列表中")
            if not isinstance(delta, dict) or not delta:
                raise ValueError(f"'{key}' 的更新内容必须为非空对象（含 enabled 和/或 models）")
            unknown = set(delta) - {"enabled", "models"}
            if unknown:
                raise ValueError(f"'{key}' 包含无效字段: {', '.join(sorted(unknown))}")
            if "enabled" in delta:
                if not isinstance(delta["enabled"], bool):
                    raise ValueError(f"'{key}.enabled' 必须为布尔值 true/false")
                synced[key]["enabled"] = delta["enabled"]
            if "models" in delta:
                if "models" not in synced[key]:
                    raise ValueError(f"Agent '{key}' 不支持按模型粒度配置开关")
                models_patch = delta["models"]
                if not isinstance(models_patch, dict) or not models_patch:
                    raise ValueError(f"'{key}.models' 必须为非空 {{模型ID: true/false}} 映射")
                for mid, flag in models_patch.items():
                    if not isinstance(mid, str) or not mid.strip() or not isinstance(flag, bool):
                        raise ValueError(f"'{key}.models' 中 '{mid}' 的值必须为布尔值 true/false")
                    mkey = mid.strip()
                    if mkey not in synced[key]["models"]:
                        raise ValueError(f"模型 '{mkey}' 不在 '{key}' 当前可用列表中")
                    synced[key]["models"][mkey] = flag

        if not apply_whitelist(data, synced).get("agents"):
            raise ValueError("更新后将没有任何可用 Agent 或模型，请至少保留一项启用")
        _write_whitelist(path, synced)
    return whitelist_view(data, synced)


def apply_whitelist(data, toggles):
    filtered = {}
    for agent_id, info in data.get("agents", {}).items():
        cfg = toggles.get(agent_id, {"enabled": True})
        if not cfg.get("enabled", True):
            continue
        if info.get("model_selection") == "explicit":
            model_flags = cfg.get("models", {})
            models = [m for m in info.get("models", []) if model_flags.get(m["id"], True)]
            if not models:
                continue
            entry = dict(info)
            entry["models"] = models
            filtered[agent_id] = entry
        else:
            filtered[agent_id] = dict(info)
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
        if not info or info.get("model_selection") == "unavailable":
            raise ValueError(f"第 {idx} 项 Agent '{agent_id}' 未安装、已被白名单禁用或当前不可用")

        flags = ["--agent", agent_id]
        if info["model_selection"] == "default_only":
            if model_id is not None or effort is not None:
                raise ValueError(
                    f"第 {idx} 项 Agent '{agent_id}' 使用自身默认模型配置，model 和 effort 请填 null"
                )
        else:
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
    parser.add_argument("--run", help="本次编排唯一 ID（用于同轮复用模型目录缓存）")
    parser.add_argument("--refresh", action="store_true", help="刷新本轮模型目录缓存")
    parser.add_argument("--cli", help="显式指定 Orca CLI 路径")
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--list", action="store_true", help="自动发现并返回白名单中已启用的 Orca Agent 与模型")
    action.add_argument("--assign", type=json.loads, help="校验主控指定的单批派发 JSON 数组并生成 Orca 参数")
    action.add_argument("--whitelist", action="store_true", help="同步并返回本机全部 Agent/模型及当前白名单开关状态")
    action.add_argument("--set-whitelist", type=json.loads, help="增量更新本机白名单开关 JSON 并返回最新状态")
    args = parser.parse_args()

    cli = resolve_cli(args.cli)
    try:
        raw_data = snapshot(cli, args.run, args.refresh)
    except RuntimeError as exc:
        parser.error(str(exc))

    if not raw_data.get("agents"):
        parser.error("当前 Orca 环境中没有已安装的 Agent")

    if args.set_whitelist is not None:
        try:
            output = update_whitelist(raw_data, args.set_whitelist)
        except (OSError, ValueError) as exc:
            parser.error(str(exc))
        print(json.dumps(output, ensure_ascii=False, indent=2))
        return

    try:
        toggles = sync_whitelist(raw_data)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))

    if args.whitelist:
        output = whitelist_view(raw_data, toggles)
    else:
        data = apply_whitelist(raw_data, toggles)
        if not data.get("agents"):
            parser.error(
                f"所有 Agent 或模型均已在 {whitelist_path()} 中禁用，请启用至少一项或删除该文件"
            )
        if args.list:
            output = data
        else:
            try:
                output = assign(args.assign, data)
            except ValueError as exc:
                parser.error(str(exc))

    print(json.dumps(output, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
