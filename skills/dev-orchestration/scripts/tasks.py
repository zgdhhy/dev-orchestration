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
    ), "依赖和完成记录必须为任务 ID 数组")
    return set(values)


def packets(data):
    completed = task_ids(data.get("completed", []))
    owners = []
    output = {}
    require(data.get("tasks"), "缺少任务")
    for task in data["tasks"]:
        for k in ("id","role","goal","context","accept"):
            require(nonempty(task.get(k)), k)
        name = task["id"]
        require(name not in output and name.isascii() and name.isidentifier(), "重复或非法任务 ID")
        require(name not in completed, f"{name} 同时出现在当前批次与已完成记录中，返修需使用新 ID")
        missing = task_ids(task.get("depends_on", [])) - completed
        require(not missing, f"{name} 前置任务未完成: {sorted(missing)}")
        require(isinstance(task.get("write"),list), "写入范围必须为数组")
        for item in task["write"]:
            path = Path(item)
            require(not path.is_absolute() and path.parts and ".." not in path.parts
                    and not set("*?[]").intersection(item), "请用明确的项目相对路径")
            for prior, owner in owners:
                require(owner == name or not (path == prior or path in prior.parents or prior in path.parents),
                        f"写入冲突 {name} / {owner}")
            owners.append((path,name))
        refs = task.get("interfaces", [])
        contracts = {ref:data["contracts"][ref] for ref in refs}
        for contract in contracts.values():
            for field in ("version","owner","input","output","errors"):
                require(nonempty(contract.get(field)), field)
        payload = {k:task[k] for k in ("role","goal","context","accept","write")}
        payload["contracts"] = contracts
        output[name] = ("只执行此任务。仅允许修改 write 所列范围，空数组表示只读。"
                        "需要更改契约或扩大范围时先向主控报告。回报差异、命令、结果及未验证项。\n"
                        + json.dumps(payload, ensure_ascii=False, indent=2))
    return output


def verdict(spec, report):
    developers, reviewer = spec["developers"], report["reviewer"]
    require(isinstance(developers, list) and developers and
            all(nonempty(x) and x == x.strip() for x in developers), "产出者 ID 无效")
    require(nonempty(reviewer) and reviewer == reviewer.strip() and reviewer not in developers,
            "需要独立审查")
    require(nonempty(spec["revision"]) and report["revision"] == spec["revision"], "版本不符")
    required = spec["required"]
    kind = spec.get("kind")
    core = {"成果审查","需求验收"} if kind == "general" else {"代码审查","验收测试"}
    require(kind in ("general","code"), "请选择 general 或 code")
    require(isinstance(required,list) and all(nonempty(k) for k in required)
            and core <= set(required), "缺少核心检查")
    require(isinstance(report["checks"],dict), "检查项格式错误")
    blocked = False
    failed = False
    for key in set(required) | set(report["checks"]):
        check = report["checks"].get(key,{})
        status = check.get("status")
        failed |= status == "fail"
        blocked |= status != "pass" or not nonempty(check.get("evidence"))
    require(isinstance(report["findings"],list), "缺少问题列表")
    for issue in report["findings"]:
        require(issue["severity"] in ("P0","P1","P2","P3") and nonempty(issue["detail"]), "问题字段无效")
        failed |= issue["severity"] in ("P0","P1")
    return "不通过" if failed else "未验证" if blocked else "通过"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("review", help="校验 gate 和 report，仅返回本次结论")
    prepare = actions.add_parser("prepare", help="校验整批任务，输出各任务说明")
    prepare.add_argument("--task", help="校验整批后只输出指定任务的纯文本说明")
    args = parser.parse_args()
    try:
        data = json.load(sys.stdin)
        if args.action == "review":
            output = {"verdict": verdict(data["gate"], data["report"])}
        else:
            output = packets(data)
            if args.task is not None:
                require(args.task in output, "找不到指定任务")
                print(output[args.task])
                return
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        parser.error(str(exc))
    print(json.dumps(output, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
