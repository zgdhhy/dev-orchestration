import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path



def test_flow():
    from ledger import packets, verdict
    task = dict(id="editor",role="译者",goal="翻译",context="原文",accept="忠实",write=[])
    assert "译者" in packets({"tasks":[task]})["editor"]
    for keys in (["代码审查","验收测试"],["成果审查","需求验收","译文核对"]):
        spec = dict(required=keys,developers=["author"],revision="r1")
        checks = {k:dict(status="pass", evidence="模拟") for k in keys}
        report = dict(checks=checks,reviewer="reader",revision="r1",findings=[])
        assert verdict(spec,report)=="通过"
        checks.pop(keys[-1])
        assert verdict(spec,report)=="未验证"
    examples = [json.loads(x.split('```')[0]) for x in
                (Path(__file__).resolve().parents[1]/"workflow.md").read_text().split('```json')[1:]]
    batch, progress, gate, report, result = examples
    with tempfile.TemporaryDirectory() as tmp:
        def call(action, data=None, reject=False):
            args = [sys.executable, str(Path(__file__).resolve().with_name("ledger.py")), action]
            if action != "stats":
                args.append("sim")
            if data is not None:
                f = Path(tmp)/"data.json"
                f.write_text(json.dumps(data))
                args.append(str(f))
            proc = subprocess.run(args, cwd=tmp, env=dict(os.environ,HOME=tmp),
                                  text=True,capture_output=True)
            if reject:
                assert proc.returncode != 0
            else:
                assert proc.returncode == 0, proc.stderr
                return json.loads(proc.stdout)
        files = call("prepare",batch)
        assert "复用已有布局" not in Path(files["api"]).read_text()
        batch["tasks"][1]["write"]=["src/api/sub"]
        call("prepare",batch,True)
        call("checkpoint",progress)
        assert len(call("show"))==2
        call("checkpoint",gate)
        assert call("review",report)["verdict"]=="未验证"
        report["checks"]={k:dict(status="pass",evidence="模拟测试") for k in gate["gate"]["required"]}
        assert call("review",report)["verdict"]=="通过"
        for k,v in [("revision","old"),("reviewer","执行会话ID")]:
            call("review",dict(report,**{k:v}),True)
        report["findings"]=[dict(severity="P1",detail="模拟缺陷")]
        assert call("review",report)["verdict"]=="不通过"
        report["findings"]=[]
        report["checks"]["需求验收"]["status"]="fail"
        assert call("review",report)["verdict"]=="不通过"
        call("result",result,True)
        report["checks"]["需求验收"]["status"]="pass"
        call("review",report)
        call("result",dict(result,revision="old"),True)
        res=call("result",result)
        assert res["summary"]["samples"]==1 and res["summary"]["first_pass"]==0 and res["summary"]["avg_repairs"]==1
        call("result",result,True)
        row=call("stats")[0]
        assert row["samples"]==1 and row["first_pass"]==0 and row["avg_repairs"]==1


if __name__=="__main__":
    test_flow()
    print("isolated workflow OK")
