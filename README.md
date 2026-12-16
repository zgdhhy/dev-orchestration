# dev-orchestration

用一个私有仓库维护 Codex、OpenCode 和 Antigravity 的四角色编排。配置手动发布、按需更新。Orca 为可选执行环境。每台设备分别安装 Git、Python 3.10+ 和需要使用的 CLI，登录有仓库权限的 GitHub 账号和各自模型服务。建议先核对来源及脚本再执行。

## 安装

Linux、macOS、WSL 在各自的用户目录运行。WSL 与 Windows 需要分别安装。

```bash
cd ~
git clone https://github.com/zgdhhy/dev-orchestration.git
cd dev-orchestration
python3 sync.py status
python3 sync.py apply
```

Windows 原生 PowerShell 在本机 NTFS 用户目录运行。安装工具使用目录联接。脚本中的 python3 命令在 Windows 上对应 py -3 -X utf8。独立派发要求 PATH 中有原生 exe，若客户端仅有 npm 的 cmd 或 ps1 启动器，建议在 WSL 安装 Linux 版本。当前仅 Linux 完成测试。

```powershell
cd $HOME
git clone https://github.com/zgdhhy/dev-orchestration.git
cd dev-orchestration
py -3 -X utf8 sync.py status
py -3 -X utf8 sync.py apply
```

安装后新开对话，输入“请用四角色编排预演一个调研任务，不启动执行者”。不同客户端的指令加载、权限、模型目录和 CLI 版本可能有差异。若自动发现失败，可以指定读取 ~/.agents/skills/dev-orchestration/SKILL.md。

## 拉取更新

在仓库目录执行 `python3 update.py` 或 `py -3 -X utf8 update.py`。只允许干净的 main 分支快进更新，随后执行 apply。若本机已修改同一份技能，安装会停止，先比较仓库 skills/ 与 ~/.agents/skills/ 下对应文件，确认合并结果后保持二者一致，再执行 apply。不要强推。离线 ZIP 可以安装，Git 更新需克隆仓库。

## 发布改动

开始编辑前先拉取。若编辑的是安装后的技能，先执行 `python3 sync.py collect` 将清单内的文件收回仓库。若直接编辑仓库里的 skills/ 或 trigger.md，执行 `python3 sync.py apply` 安装到本机。触发规则只从 trigger.md 分发，保留各设备规则标记外的内容。新增脚本需同时更新 sync.py 的路径清单。

```bash
git diff
git add -u
git diff --cached
git commit -m "更新个人编排规则"
git push origin main
```

只提交核对过的通用规则与工具。其他设备运行 update.py 拉取。不自动联网发布，也不同步项目、登录信息、API 密钥、任务历史、模型缓存和本地服务设置。正在运行的任务不能直接跨设备接续。

## 安装范围与恢复

技能安装在 ~/.agents/skills，客户端目录为 ~/.codex、~/.config/opencode、~/.gemini/config。工具管理这三处 AGENTS.md 的 orca-flow 区块以及 skills 下的三个技能链接。若已有独立目录或冲突规则，先手动核对。被替换文件的旧版保存在 ~/.local/state/orca-workflow-sync/backups，原路径对应 home/ 或 package/ 子目录。需要恢复时先备份现状，再按相对路径还原。卸载时只移除工具添加的链接和标记区块，注意保留原有共享文件。

模型偏好见 skills/dev-orchestration/pool.json。启动方式、能力评估和审查规则见该目录下的 SKILL.md、workflow.md。测试脚本 test_ledger.py 和 test_native.py 在 Linux 临时目录模拟运行，不调用真实模型。
