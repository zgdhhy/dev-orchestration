"""Local coordinator ledger. No Orca launches or repository writes."""
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def nonempty(x):
    return isinstance(x, str) and bool(x.strip())


def directory():
    key = hashlib.sha256(str(Path.cwd()).encode()).hexdigest()
    root = Path.home()/".local/state/orca-dev"/key
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    return root


def history(db):
    return [dict(row) for row in db.execute("""
        SELECT agent,model,domain,level,count(*) AS samples,
        round(avg(outcome='pass' AND repairs=0),3) AS first_pass,
        round(avg(seconds),1) AS avg_seconds,round(avg(repairs),2) AS avg_repairs
        FROM results GROUP BY agent,model,domain,level""")]


def packets(data):
    owners = []
    output = {}
    require(data.get("tasks"), "缺少任务")
    for task in data["tasks"]:
        for k in ("id","role","goal","context","accept"):
            require(nonempty(task.get(k)), k)
        name = task["id"]
        require(name not in output and name.isascii() and name.isidentifier(), "重复或非法任务 ID")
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
    require(report["reviewer"] not in spec["developers"] and nonempty(report["reviewer"]), "需要独立审查")
    require(isinstance(spec["developers"],list) and spec["developers"] and all(nonempty(x) for x in spec["developers"]) and nonempty(spec["revision"]) and report["revision"] == spec["revision"], "版本不符")
    required = spec["required"]
    kind = spec.get("kind", "code" if "代码审查" in required else "general")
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
    parser = argparse.ArgumentParser()
    parser.add_argument("action",choices=["prepare","checkpoint","show","review","result","stats"])
    parser.add_argument("run", nargs="?")
    parser.add_argument("file",nargs="?",type=Path)
    args = parser.parse_args()
    run, action = args.run, args.action
    require(run or action=="stats", "需要 Run ID")
    root = directory()
    db = sqlite3.connect(root/"ledger.sqlite")
    db.row_factory = sqlite3.Row
    db.executescript("""
    CREATE TABLE IF NOT EXISTS events(run TEXT,at TEXT DEFAULT CURRENT_TIMESTAMP,kind TEXT,payload TEXT);
    CREATE TABLE IF NOT EXISTS results(run TEXT,task TEXT,agent TEXT,model TEXT,domain TEXT,level TEXT,
        outcome TEXT,seconds REAL,repairs INTEGER,at TEXT DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(run,task));
    """)
    cols = {r["name"] for r in db.execute("PRAGMA table_info(results)")}
    if "at" not in cols:
        db.execute("ALTER TABLE results ADD COLUMN at TEXT")
    if action=="stats":
        return history(db)
    if action=="show":
        return [dict(r) for r in db.execute("SELECT * FROM events WHERE run=? ORDER BY rowid",(run,))]
    data = json.loads(args.file.read_text())
    with db:
        db.execute("BEGIN IMMEDIATE")
        if action=="prepare":
            bundle = packets(data)
            folder = root/hashlib.sha256(run.encode()).hexdigest()
            folder.mkdir(exist_ok=True)
            for name, text in bundle.items():
                dest = folder/(name+"-"+hashlib.sha256(text.encode()).hexdigest()[:12]+".txt")
                dest.write_text(text)
                bundle[name] = str(dest)
            data = bundle
        elif action=="checkpoint":
            require(all(nonempty(data.get(k)) for k in ("stage","next")), "需要阶段和下一步")
        elif action=="review":
            row = db.execute("SELECT payload FROM events WHERE run=? AND kind='checkpoint' AND json_type(payload,'$.gate')='object' ORDER BY rowid DESC LIMIT 1",(run,)).fetchone()
            require(row, "未登记集成版本和必测项")
            data["verdict"] = verdict(json.loads(row[0])["gate"], data)
        elif action=="result":
            row = db.execute("""SELECT kind,payload FROM events WHERE run=? AND
                (kind='review' OR (kind='checkpoint' AND json_type(payload,'$.gate')='object'))
                ORDER BY rowid DESC LIMIT 1""",(run,)).fetchone()
            require(row and row["kind"] == "review", "当前版本尚未审查")
            review = json.loads(row["payload"])
            require(review["revision"] == data["revision"] and
                    review["verdict"] == {"pass":"通过","fail":"不通过"}.get(data["outcome"]),
                    "成绩与当前版本审查结论不符")
            fields = "task agent model domain level outcome seconds repairs".split()
            require(all(nonempty(data[k]) for k in fields[:5]) and data["outcome"] in ("pass","fail")
                    and type(data["repairs"]) is int and data["repairs"]>=0
                    and (data["seconds"] is None or data["seconds"]>0), "记录无效")
            db.execute(
                "INSERT INTO results(run,task,agent,model,domain,level,outcome,seconds,repairs) VALUES(?,?,?,?,?,?,?,?,?)",
                (run, *(data[k] for k in fields)),
            )
            agg = db.execute("""
                SELECT count(*) AS samples,
                round(avg(outcome='pass' AND repairs=0),3) AS first_pass,
                round(avg(seconds),1) AS avg_seconds,round(avg(repairs),2) AS avg_repairs
                FROM results WHERE agent=? AND model=? AND domain=?""",
                (data["agent"], data["model"], data["domain"])).fetchone()
            data["summary"] = dict(agg)
        db.execute("INSERT INTO events(run,kind,payload) VALUES(?,?,?)",(run,action,json.dumps(data,ensure_ascii=False)))
    return data


if __name__=="__main__":
    print(json.dumps(main(),ensure_ascii=False,indent=2))
