"""CLI adapter for local coordination, without Orca."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

BINS = {"codex":"codex","antigravity":"agy","opencode":"opencode"}


def detect(cli=None):
    if os.getenv("DEV_ORCHESTRATION_WORKER"):
        raise SystemExit("受派执行者不能递归编排")
    if os.getenv("ORCA_AGENT_SESSION_ID") or os.getenv("ORCA_TERMINAL_HANDLE"):
        path = cli or os.getenv("ORCA_CLI_COMMAND") or shutil.which("orca-ide")
        if not path:
            raise SystemExit("Orca 会话存在但 CLI 不可用，请核对会话")
        r = subprocess.run([path,"orchestration","run-current","--json"],
                           capture_output=True,text=True,timeout=12)
        if not r.returncode and json.loads(r.stdout).get("ok"):
            return path
        raise SystemExit("Orca 会话状态异常，先核对现有派发，禁止重复启动")
    return "native"


def models(agent):
    if not shutil.which(BINS[agent]):
        return {}
    out = {}
    if agent == "codex":
        root = Path(os.getenv("CODEX_HOME") or Path.home()/".codex")
        for m in json.loads((root/"models_cache.json").read_text())["models"]:
            if m.get("visibility") == "list":
                mid = m["slug"]
                out[mid] = [e["effort"] for e in m.get("supported_reasoning_levels",[])]
    else:
        lines = subprocess.run([BINS[agent],"models"],text=True,capture_output=True,
                               check=True,timeout=30).stdout.splitlines()
        for line in lines:
            if not line.strip():
                continue
            mid = line.split()[0]
            if agent=="opencode" and mid.startswith("huawei/"):
                out[mid]=[]
            elif agent=="antigravity":
                m = re.fullmatch(r"([\w.-]+)-(low|medium|high|xhigh|max)",mid)
                if m:
                    out.setdefault(m[1],[]).append(m[2])
    return {(agent,k):{"id":k,"efforts":[{"value":e} for e in v]} for k,v in out.items()}


def catalog(pool):
    def read(agent):
        try:
            return models(agent)
        except (OSError,ValueError,KeyError,subprocess.SubprocessError) as e:
            print(agent,type(e).__name__,file=sys.stderr)
            return {}
    with ThreadPoolExecutor(3) as ex:
        return {k:v for group in ex.map(read,pool) for k,v in group.items()
                if k[1].startswith(pool[k[0]])}


def command(row, packet, folder):
    flags = row["args"]
    opts = dict(zip(flags[::2],flags[1::2]))
    agent,mid,effort = opts["--agent"],opts["--model"],opts.get("--effort")
    text = Path(packet).read_text()
    payload = json.loads(text.split("\n",1)[1])
    readonly = not payload["write"]
    if row["domain"] in ("design","review") and not readonly:
        raise ValueError("参谋与审查必须只读")
    prompt = "你是受派执行者，禁止再派发任务。完成后直接回复主控。\n"+text
    if agent=="codex":
        cmd = ["codex","exec","--ephemeral","--skip-git-repo-check","-s",
               "read-only" if readonly else "workspace-write","-m",mid,
               "-o",str(folder/"answer.txt")]
        if effort:
            cmd += ["-c","model_reasoning_effort="+json.dumps(effort)]
        return cmd+["-"],prompt
    if agent=="opencode" and mid.startswith("huawei/"):
        return ["opencode","run","--agent","plan" if readonly else "build","-m",mid,prompt],None
    if agent=="antigravity" and effort:
        cmd = ["agy","--disable-slash-commands","--model",mid+"-"+effort]
        if readonly:
            cmd += ["--mode","plan"]
        return cmd+["--print",prompt],None
    raise ValueError("不支持的模型或档位")


def main():
    p=argparse.ArgumentParser()
    p.add_argument("plan",type=Path)
    p.add_argument("packets",nargs="+")
    p.add_argument("--execute",action="store_true")
    p.add_argument("--timeout",type=int,default=1200)
    args=p.parse_args()
    if os.getenv("DEV_ORCHESTRATION_WORKER"):
        p.error("禁止递归")
    rows=json.loads(args.plan.read_text())
    config=json.loads(Path(__file__).resolve().parents[1].joinpath("pool.json").read_text())
    if len(rows)!=len(args.packets) or len(rows)>config["parallel"]:
        p.error("仅提交同一批，任务说明与规划必须一一对应")
    jobs=[]
    for row,packet in zip(rows,args.packets):
        if row.get("mode")!="native" or row["batch"]!=1:
            p.error("仅接收独立模式单批计划")
        if args.execute and row["difficulty"] in ("high","xhigh") and not row["assessed"]:
            p.error("困难任务须先评估")
        jobs.append((row,packet))
    from ledger import directory
    batch=Path(tempfile.mkdtemp(dir=directory(),prefix="batch-"))
    prepared=[]
    for i,(row,packet) in enumerate(jobs):
        folder=batch/str(i)
        folder.mkdir()
        cmd,stdin=command(row,packet,folder)
        prepared.append((cmd,stdin,folder))
    print(batch,flush=True)
    if not args.execute:
        print("预演完成，未启动执行者")
        return
    def run(job):
        cmd,stdin,folder=job
        with (folder/"stdout.txt").open("w") as out, (folder/"stderr.txt").open("w") as err:
            try:
                if os.name == "nt":
                    binary=shutil.which(cmd[0])
                    if not binary or Path(binary).suffix.lower() not in (".exe",".com"):
                        raise OSError("Windows 需要原生 CLI 可执行文件，请检查 PATH 或使用 WSL")
                    cmd[0]=binary
                r=subprocess.run(cmd,input=stdin,text=True,stdout=out,stderr=err,
                                 timeout=args.timeout,env=dict(os.environ,DEV_ORCHESTRATION_WORKER="1"))
                answer=folder/("answer.txt" if cmd[0]=="codex" else "stdout.txt")
                state="returned" if not r.returncode and answer.exists() and answer.read_text().strip() else "check"
            except (OSError,subprocess.TimeoutExpired) as exc:
                state=type(exc).__name__
        (folder/"status").write_text(state)
        return state
    with ThreadPoolExecutor(len(jobs)) as ex:
        states=list(ex.map(run,prepared))
    print(states)
    if set(states)!={"returned"}:
        sys.exit(1)


if __name__=="__main__":
    main()
