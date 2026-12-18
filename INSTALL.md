# 安装、更新与迁移

请在用户目录操作。客户端能读取 Skill 就能作为主控，作为执行者还需要 Orca 或本机 CLI 的支持。首次安装只验证文件和链接，不调用付费模型。

## 1. 获取仓库

确认 Git、Python 3.10+ 和仓库访问权限。新设备执行以下命令。已有副本时核对 origin 和分支，跳到更新步骤，避免重复克隆。不要将密钥写入仓库。

```bash
cd ~
git clone https://github.com/zgdhhy/dev-orchestration.git
cd dev-orchestration
```

## 2. 共享一份 Skill

目标为仓库中的 `skills/dev-orchestration`。先检查链接目标。已有正确链接就跳过，遇到不同目录、断链或独立副本，先比较并保留原件。有本机修改须先合并。旧版迁移时比较原目录和更新前的 Git 版本，忽略 Python 字节码，确认一致后将旧目录移到仓库外的带时间戳备份位置，再建链接。保留原来指向共享目录的客户端链接。不要动 Orca 官方技能。

Linux、macOS、WSL 在仓库根目录执行，以下示例只用于目标尚不存在时。

```bash
mkdir -p "$HOME/.agents/skills"
ln -s "$PWD/skills/dev-orchestration" "$HOME/.agents/skills/dev-orchestration"
```

Windows PowerShell 在本机 NTFS 仓库根目录执行。Windows 与 WSL 分开配置。

```powershell
New-Item -ItemType Directory -Force "$HOME/.agents/skills"
New-Item -ItemType Junction -Path "$HOME/.agents/skills/dev-orchestration" -Target (Resolve-Path ./skills/dev-orchestration).Path
```

对每个已安装且需要使用的客户端，优先使用它原生识别的共享目录。若需专用目录，按相同方式在其技能根目录创建名为 dev-orchestration 的链接，目标为上述共享目录或仓库中的技能目录。常见位置如下，优先核对本机设置。

| 客户端 | 技能根目录 |
|---|---|
| Codex | ~/.codex/skills |
| Claude Code | ~/.claude/skills |
| OpenCode | ~/.config/opencode/skills |
| Antigravity | ~/.gemini/config/skills |
| 其他客户端 | 依本机技能发现机制确定。不能加载 Skill 时，显式读取共享目录中的 SKILL.md 和相对引用文件 |

仅为支持全局规则的客户端合并 [trigger.md](trigger.md)。先备份已有规则文件，只维护 `<!-- orca-flow:start -->` 和 `<!-- orca-flow:end -->` 之间的区块。没有区块则追加，内容冲突、标记异常或已有重复规则时先核对。无需全局规则也能点名读取技能。

## 3. 更新与恢复

在仓库内核对 `git remote get-url origin`、`git status -sb`，保留本机工作，干净的 main 分支执行 `git pull --ff-only`。若有未推送提交或分叉，先核对差异，不强制重置。目录链接会立即反映仓库改动。若 trigger.md 更新，单独合并规则区块。检查每个链接下的 SKILL.md 都指向同一文件，运行 README 的离线测试，新会话点名预演。报告版本、客户端和未验证项。编辑链接中的文件会直接修改仓库，跨设备共享前需要审阅、提交并推送。

恢复时保留当前改动，移开确认属于本技能的链接后还原备份。卸载只解除本技能链接、移除对应规则区块，避免递归删除链接目标。卸载共享目录前先检查其他客户端。

## 4. 扩展执行者

主控先核对用户允许的渠道、客户端登录、模型和权限。Claude Code 是独立渠道，使用前须获得该渠道授权。Orca 模式按实际 Agent ID 查询，只有 Orca 能派发的客户端才可用。独立模式内置 codex、opencode、agy、claude。Windows 独立执行需要原生可执行文件。

其他执行者在本机 `~/.config/dev-orchestration/agents.json` 中按需登记。下面是结构示例，请替换为实际 ID、路径、参数和模型。不要将此文件提交到仓库。

```json
{
  "orca-only-example": {"prefix": ""},
  "local-example": {
    "binary": "/absolute/path/to/trusted-agent",
    "models": ["model-id"],
    "read": ["--read-only", "--model", "{model}"],
    "write": ["--model", "{model}"]
  }
}
```

仅有 prefix 的条目用于扩展 Orca 查询范围。独立 CLI 需支持从标准输入读取任务、标准输出返回文本，成功退出码为零。read 和 write 是两套参数数组，可只配置支持的模式。必须有独立的 {model} 参数，effort 填 null。只读参数必须经核实，无法保证时不配置 read。只登记可信程序，禁止 shell 解释器或绕过审批的参数。不同协议需要专用适配器。内置 ID 不可覆盖，参谋渠道限制不变。用 `python3 -B skills/dev-orchestration/scripts/plan.py --list` 核对目录，登记不代表登录成功。
