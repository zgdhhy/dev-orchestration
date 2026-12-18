"""Offline integration test. Never invoke a real model."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

def test_native():
    scripts = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory() as tmp:
        root=Path(tmp)
        env=dict(HOME=tmp,PATH=tmp,LANG="C.UTF-8")
        for name in ("codex","agy","opencode"):
            path=root/name
            path.write_text("#!"+sys.executable+"""
import sys,os
from pathlib import Path
if sys.argv[1]=="models":
    print("claude-opus-5-5-high" if sys.argv[0].endswith("agy") else "huawei/DeepSeek-V4-Pro")
    sys.exit()
assert os.environ["DEV_ORCHESTRATION_WORKER"]=="1"
if sys.argv[0].endswith("codex"):
    assert "read-only" in sys.argv and "受派" in sys.stdin.read()
    Path(sys.argv[sys.argv.index("-o")+1]).write_text("report")
elif sys.argv[0].endswith("agy"):
    assert "claude-opus-5-5-high" in sys.argv
    print("report")
else:
    assert "plan" in sys.argv
    if os.getenv("FAIL"): sys.exit(4)
    print("report")
""")
            path.chmod(0o700)
        (root/".codex").mkdir()
        (root/".codex/models_cache.json").write_text('{"models":[{"slug":"gpt-6.3-astra","visibility":"list"}]}')
        def call(*args,fail=False,with_err=False):
            r=subprocess.run([sys.executable,"-B",*args],cwd=tmp,env=env,text=True,capture_output=True)
            assert bool(r.returncode)==fail,r.stderr
            return (r.stdout,r.stderr) if with_err else r.stdout
        ids=["claude-opus-5-5","gpt-6.3-astra","huawei/DeepSeek-V4-Pro"]
        def assign(items, fail=False, with_err=False):
            return call(scripts/"plan.py","--assign",json.dumps(items),fail=fail,with_err=with_err)
        items=[dict(role=r,domain=d,agent=a,model=m,effort=e,difficulty="medium")
               for r,d,a,m,e in zip(["参谋","分析","核查"],["design","analysis","review"],
                                    ["antigravity","codex","opencode"],ids,["high",None,None])]
        listed=json.loads(call(scripts/"plan.py","--list"))
        assert len(listed["models"])==3 and listed["agents"]=={
            "antigravity":{"models":1},"codex":{"models":1},"opencode":{"models":1}
        }
        assert not (root/".local/state/orca-dev").exists()
        upd=json.loads(call(scripts/"plan.py","--update-profile",json.dumps({
            "opencode":{"quota":"充裕","status":"可用","strengths":["调研","常规任务"],"notes":"Huawei 渠道"},
            "codex":{"quota":"中等","strengths":["后端开发"]}
        },ensure_ascii=False)))
        assert upd["opencode"]["quota"]=="充裕" and "updated_at" in upd["opencode"]
        upd2=json.loads(call(scripts/"plan.py","--update-profile",json.dumps({
            "codex":{"status":"临时限流","notes":"稍后复核"}
        },ensure_ascii=False)))
        assert upd2["codex"]["quota"]=="中等" and upd2["codex"]["strengths"]==["后端开发"] and upd2["codex"]["status"]=="临时限流"
        call(scripts/"plan.py","--update-profile",json.dumps({"codex":{"bad":1}}),fail=True)
        listed_prof=json.loads(call(scripts/"plan.py","--list"))
        assert listed_prof["agents"]["opencode"]["profile"]["quota"]=="充裕"
        assert listed_prof["agents"]["codex"]["profile"]["strengths"]==["后端开发"]
        assert listed_prof["agents"]["codex"]["profile"]["status"]=="临时限流"
        assert "profile" not in listed_prof["agents"]["antigravity"]
        import hashlib, sqlite3
        db_dir=root/".local/state/orca-dev"/hashlib.sha256(str(root).encode()).hexdigest()
        db_dir.mkdir(parents=True)
        conn=sqlite3.connect(db_dir/"ledger.sqlite")
        conn.execute("CREATE TABLE results(run TEXT,task TEXT,agent TEXT,model TEXT,domain TEXT,level TEXT,outcome TEXT,seconds REAL,repairs INTEGER)")
        conn.execute("INSERT INTO results VALUES('r1','t1','opencode','huawei/DeepSeek-V4-Pro','research','low','pass',12.5,0)")
        conn.commit(); conn.close()
        other_db=root/".local/state/orca-dev"/"other-workspace"
        other_db.mkdir(parents=True)
        conn=sqlite3.connect(other_db/"ledger.sqlite")
        conn.execute("CREATE TABLE results(run TEXT,task TEXT,agent TEXT,model TEXT,domain TEXT,level TEXT,outcome TEXT,seconds REAL,repairs INTEGER)")
        conn.execute("INSERT INTO results VALUES('r2','t1','opencode','huawei/DeepSeek-V4-Pro','research','medium','pass',20.0,1)")
        conn.commit(); conn.close()
        listed_hist=json.loads(call(scripts/"plan.py","--list"))
        oc_row=[m for m in listed_hist["models"] if m["agent"]=="opencode"][0]
        assert oc_row["history"][0]["samples"]==1 and oc_row["history"][0]["first_pass"]==1.0
        assert all("history" not in m for m in listed_hist["models"] if m["agent"]!="opencode")
        assert listed_hist["agents"]["opencode"]["observed"]["research"]=={"samples":2,"first_pass":0.5,"avg_repairs":0.5}
        for invalid in [dict(items[0],effort="low"),dict(items[1],model="missing"),
                        dict(items[2],domain="design"),dict(items[2],effort="high")]:
            assign([invalid],fail=True)
        assign(items*2,fail=True)
        result,err=assign(items,with_err=True)
        assert not err.strip()
        single_out,single_err=assign([items[1],dict(items[1],role="分析2")],with_err=True)
        assert len(json.loads(single_out))==2 and not single_err.strip()
        assert json.loads(result)[0]["args"][-1]=="high"
        assert all(x["mode"]=="native" for x in json.loads(result))
        (root/"rows").write_text(result)
        for n in range(3):
            (root/str(n)).write_text('test\n{"write":[]}')
        cmd=[scripts/"native.py","rows","0","1","2"]
        assert "未启动" in call(*cmd)
        assert call(*cmd,"--execute").count("returned")==3
        env["FAIL"]="1"
        assert "check" in call(*cmd,"--execute",fail=True)
        env.pop("FAIL")
        for name in ("claude", "extra"):
            binary = root/name
            binary.write_text("#!"+sys.executable+"""
import sys
if "--help" in sys.argv:
    print("--model <model> alias 'opus' or full name")
else:
    assert "受派" in sys.stdin.read()
    if sys.argv[0].endswith("claude"):
        assert "opus" in sys.argv and "plan" in sys.argv and "--strict-mcp-config" in sys.argv
    else:
        assert sys.argv[1:] == ["--read", "new-id"]
    print("report")
""")
            binary.chmod(0o700)
        settings=root/".config/dev-orchestration/agents.json"
        settings.parent.mkdir(parents=True,exist_ok=True)
        settings.write_text(json.dumps({"extra":{"binary":str(root/"extra"),"models":["new-id"],
                                                "read":["--read","{model}"]},"other":{}}))
        extra=dict(items[2],agent="extra",model="new-id")
        claude=dict(items[2],agent="claude",model="opus")
        assign([dict(claude,domain="design")],fail=True)
        (root/"rows").write_text(assign([claude,extra]))
        assert call(*cmd[:-1],"--execute").count("returned")==2
        (root/"rows").write_text(assign([dict(extra,domain="code")]))
        (root/"0").write_text('test\n{"write":["target"]}')
        call(*cmd[:-2],"--execute",fail=True)
        env["DEV_ORCHESTRATION_WORKER"]="1"
        call(*cmd,"--execute",fail=True)

if __name__=="__main__":
    test_native()
    print("offline adapters OK")
