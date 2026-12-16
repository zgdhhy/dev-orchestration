"""Fast-forward the trusted private checkout and apply the current package."""
import subprocess
import sys
from pathlib import Path

root=Path(__file__).resolve().parent
def git(*args):
    return subprocess.check_output(["git",*args],cwd=root,text=True).strip()

if __name__=="__main__":
    if git("status","--porcelain") or git("branch","--show-current")!="main":
        raise SystemExit("请先处理仓库改动并切回 main")
    git("fetch","origin","main")
    if git("rev-list","--count","origin/main..HEAD")!="0":
        raise SystemExit("本机存在未推送的提交，请先核对")
    git("merge","--ff-only","origin/main")
    subprocess.run([sys.executable,"-X","utf8","sync.py","apply"],cwd=root,check=True)
    print("当前版本",git("rev-parse","--short","HEAD"))
