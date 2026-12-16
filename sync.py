"""Portable personal workflow. Never copy credentials or session data."""
import argparse
import subprocess
import os
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import time

root = Path(__file__).resolve().parent
home = Path.home().resolve()
local = home / ".local/state/orca-workflow-sync"
state = local / "baseline.json"
clients = [".codex", ".config/opencode", ".gemini/config"]
names = ["dev-orchestration", "orca-cli", "orchestration"]
paths = [Path(n)/"SKILL.md" for n in names]
paths += [Path(names[0])/s for s in ("workflow.md","pool.json","scripts/plan.py",
    "scripts/ledger.py","scripts/native.py","scripts/test_native.py","scripts/test_ledger.py")]
start = "<!-- orca-flow:start -->"
end = "<!-- orca-flow:end -->"


def read(p):
    if p.is_symlink() or p.resolve()!=p.absolute():
        raise SystemExit(f"路径含链接，先检查目标 {p}")
    return p.read_bytes() if p.exists() else None


def digest(b):
    return hashlib.sha256(b).hexdigest() if b is not None else None


def write(p,b):
    p.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=p.parent,delete=False) as f:
        f.write(b)
    Path(f.name).replace(p)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("action",choices=["status","apply","collect"])
    args=parser.parse_args()
    old=json.loads(state.read_text()) if state.exists() else {}
    new,updates,links,errors={},[],[],[]
    for rel in paths:
        a,b=root/"skills"/rel,home/".agents/skills"/rel
        shared,mine=read(a),read(b)
        key=rel.as_posix()
        if not shared:
            errors.append("包不完整 "+key)
            continue
        if shared!=mine:
            print(key,"本机",str(digest(mine))[:10],"同步包",digest(shared)[:10])
            if args.action=="collect":
                if not mine or old.get(key)!=digest(shared):
                    errors.append("请先核对同步包变化 "+key)
                else:
                    updates.append((a,mine))
                    shared=mine
            elif mine is not None and old.get(key)!=digest(mine):
                errors.append("存在未同步的本机改动 "+key)
            else:
                updates.append((b,shared))
        new[key]=digest(shared)
    rule=read(root/"trigger.md").decode().strip()
    if not rule or start in rule or end in rule:
        raise SystemExit("触发规则格式不正确")
    block=start+"\n"+rule+"\n"+end
    for client in clients:
        folder=home/client
        p=folder/"AGENTS.md"
        text=(read(p) or b"").decode()
        if start in text or end in text:
            if text.count(start)!=1 or text.count(end)!=1 or text.find(end)<text.find(start):
                errors.append("规则标记异常 "+str(p))
                continue
            before,current=text.split(start)
            current,after=current.split(end)
            if current.strip()!=rule and (old.get("rule")!=digest(current.strip().encode()) or args.action=="collect"):
                errors.append("请先合并触发规则 "+str(p))
            target=before+block+after
        elif rule in text:
            target=text.replace(rule,block,1)
        elif "dev-orchestration" in text:
            errors.append("已有不同编排规则 "+str(p))
            continue
        else:
            target=text+("\n\n" if text else "")+block+"\n"
        if text!=target:
            updates.append((p,target.encode()))
        for n in names:
            dst=folder/"skills"/n
            src=home/".agents/skills"/n
            if dst.resolve()==src.resolve():
                continue
            if dst.exists() or dst.is_symlink():
                errors.append("已有独立技能目录 "+str(dst))
            else:
                links.append((dst,src))
    new["rule"]=digest(rule.encode())
    if errors:
        raise SystemExit("\n".join(errors))
    if args.action=="collect" and (links or any(root not in p.parents for p,_ in updates)):
        raise SystemExit("请先 apply 建立安装基线")
    print(f"文件变化 {len(updates)}，新增链接 {len(links)}")
    if args.action=="status":
        return
    backup=local/"backups"/str(time.time_ns())
    for p,b in updates:
        if p.exists():
            q=backup/("package" if root in p.parents else "home")/p.relative_to(root if root in p.parents else home)
            q.parent.mkdir(parents=True,exist_ok=True)
            shutil.copy2(p,q)
        write(p,b)
    for dst,src in links:
        dst.parent.mkdir(parents=True,exist_ok=True)
        if os.name=="nt":
            subprocess.run(["powershell.exe","-NoProfile","-NonInteractive","-Command",
                "$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:FLOW_DST -Target $env:FLOW_SRC | Out-Null"],
                env=dict(os.environ,FLOW_DST=str(dst),FLOW_SRC=str(src)),check=True)
        else:
            dst.symlink_to(src,target_is_directory=True)
    write(state,json.dumps(new).encode())
    if backup.exists():
        print("备份",backup)


if __name__=="__main__":
    main()
