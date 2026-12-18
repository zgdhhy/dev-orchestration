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
import time

BINS = {"codex":"codex","antigravity":"agy","claude":"claude","opencode":"opencode"}
MAX_ARGV_PROMPT = 32768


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


def extensions():
    """Only user-owned machine configuration, never a project file."""
    path = Path.home()/".config/dev-orchestration/agents.json"
    if not path.exists():
        return {}
    entries = json.loads(path.read_text(encoding="utf-8"))
    for agent, spec in entries.items():
        if agent in BINS or not re.fullmatch(r"[a-z][a-z0-9_-]*", agent):
            raise ValueError(f"无效或重复的 Agent ID {agent}")
        if not isinstance(spec, dict) or not isinstance(spec.get("prefix", ""), str):
            raise ValueError(f"{agent} 配置无效")
        if "binary" not in spec:
            continue  # Orca-only
        binary = spec["binary"]
        if not isinstance(binary, str) or not Path(binary).is_absolute():
            raise ValueError(f"{agent} 需要绝对可执行路径")
        if not isinstance(spec.get("models"), list) or not spec["models"] or not all(
            isinstance(m, str) and m.strip() and not m.startswith("-") for m in spec["models"]
        ):
            raise ValueError(f"{agent} 需要明确模型列表")
        for key in ("read", "write"):
            if key not in spec:
                continue
            args = spec[key]
            if not isinstance(args, list) or not all(isinstance(x, str) for x in args) or args.count("{model}") != 1:
                raise ValueError(f"{agent} {key} 需要独立的 {{model}} 参数")
        if "read" not in spec and "write" not in spec:
            raise ValueError(f"{agent} 未声明调用方式")
    return entries


def models(agent):
    if agent not in BINS:
        spec = extensions()[agent]
        if not spec.get("binary") or not shutil.which(spec["binary"]):
            return {}
        return {(agent,m):{"id":m, "efforts":[], "description":"本机声明，需确认权限和可用性"}
                for m in spec["models"]}
    if not shutil.which(BINS[agent]):
        return {}
    out = {}
    if agent == "claude":
        help_text = subprocess.run(["claude", "--help"], text=True, capture_output=True,
                                   check=True, timeout=15).stdout
        # Only aliases advertised by this CLI. No inferred per-model efforts.
        for alias in re.findall(r"'([a-z][a-z0-9.-]*)'", help_text.partition("--model <model>")[2].partition("full name")[0]):
            out[alias] = []
    elif agent == "codex":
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
    if agent == "claude":
        cmd = ["claude", "--print", "--no-session-persistence", "--model", mid]
        if readonly:
            cmd += ["--permission-mode", "plan", "--strict-mcp-config", "--tools", "Read,Glob,Grep"]
        return cmd, prompt
    if agent not in BINS:
        spec = extensions().get(agent, {})
        key = "read" if readonly else "write"
        if (key not in spec or mid not in spec["models"] or not mid.startswith(spec.get("prefix",""))
                or effort is not None):
            raise ValueError(f"{agent} 未配置该模式或模型")
        return [spec["binary"]] + [mid if x == "{model}" else x for x in spec[key]], prompt
    if agent=="codex":
        cmd = ["codex","exec","--ephemeral","--skip-git-repo-check","-s",
               "read-only" if readonly else "workspace-write","-m",mid,
               "-o",str(folder/"answer.txt")]
        if effort:
            cmd += ["-c","model_reasoning_effort="+json.dumps(effort)]
        return cmd+["-"],prompt
    if agent=="opencode" and mid.startswith("huawei/"):
        if len(prompt.encode("utf-8")) > MAX_ARGV_PROMPT:
            raise ValueError("opencode 提示词超过 32KB，请精简上下文或改用文件引用")
        return ["opencode","run","--agent","plan" if readonly else "build","-m",mid,prompt],None
    if agent=="antigravity" and effort:
        if len(prompt.encode("utf-8")) > MAX_ARGV_PROMPT:
            raise ValueError("antigravity 提示词超过 32KB，请精简上下文或改用文件引用")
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
        if args.execute and row.get("explicit") is not True:
            p.error("请用 --assign 重新校验主控指派")
        jobs.append((row,packet))
    from ledger import directory
    batch=Path(tempfile.mkdtemp(dir=directory(),prefix="batch-"))
    prepared=[]
    for i,(row,packet) in enumerate(jobs):
        folder=batch/str(i)
        folder.mkdir()
        cmd,stdin=command(row,packet,folder)
        prepared.append((cmd,stdin,folder,row["args"][1]))
    print(batch,flush=True)
    if not args.execute:
        print("预演完成，未启动执行者")
        return
    def run(job):
        cmd,stdin,folder,agent=job
        started=time.monotonic()
        with (folder/"stdout.txt").open("w") as out, (folder/"stderr.txt").open("w") as err:
            try:
                if os.name == "nt":
                    binary=shutil.which(cmd[0])
                    if not binary or Path(binary).suffix.lower() not in (".exe",".com"):
                        raise OSError("Windows 需要原生 CLI 可执行文件，请检查 PATH 或使用 WSL")
                    cmd[0]=binary
                r=subprocess.run(cmd,input=stdin,text=True,stdout=out,stderr=err,
                                 timeout=args.timeout,env=dict(os.environ,DEV_ORCHESTRATION_WORKER="1"))
                answer=folder/("answer.txt" if agent=="codex" else "stdout.txt")
                state="returned" if not r.returncode and answer.exists() and answer.read_text().strip() else "check"
            except (OSError,subprocess.TimeoutExpired) as exc:
                state=type(exc).__name__
        elapsed=round(max(0.1, time.monotonic()-started), 1)
        (folder/"status").write_text(state)
        (folder/"seconds").write_text(str(elapsed))
        return state, elapsed
    with ThreadPoolExecutor(len(jobs)) as ex:
        results=list(ex.map(run,prepared))
    states=[s for s,_ in results]
    durations=[d for _,d in results]
    print(states)
    print("seconds:", durations)
    if set(states)!={"returned"}:
        sys.exit(1)


if __name__=="__main__":
    main()
