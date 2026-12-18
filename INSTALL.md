# 安装、更新与迁移

请在用户目录操作。客户端能读取 Skill 就能作为主控，作为执行者还需要 Orca 或本机 CLI 的支持。首次安装只验证文件和链接，不调用付费模型。

## 1. 获取仓库

确认 Git、Python 3.10+ 和仓库访问权限。新设备执行以下命令。已有副本时核对 origin 和分支，跳到更新步骤，避免重复克隆。不要将密钥写入仓库。

```bash
cd ~
git clone https://github.com/zgdhhy/dev-orchestration.git
cd dev-orchestration
```

## 2. 发现客户端，让用户选择安装位置

首次安装、迁移或增加客户端时，先只读检查，再向用户展示候选。不要先创建共享链接或修改全局规则。只更新现有安装时沿用已有范围，不自动扩展。

1. 综合检查本机应用清单、PATH、用户配置和技能目录、当前环境可见的 Orca Agent。下面的客户端表仅是示例。合并同一客户端的多个入口，区分不同配置档案、宿主与 WSL。允许用户补充未发现的名称和路径。
2. 分别判断能否加载 Skill 和能否执行任务。核对可信客户端的版本、帮助、技能发现方式、已有链接，按需使用不暴露凭据的只读状态检查。残留配置、安装占位符、失效链接和缺少适配器应注明原因。不要启动安装器、登录、读取密钥或发送真实任务。无法核实的项标“未验证”，不要推断为可用。
3. 向用户列出实际结果。每行包含编号、客户端、发现依据、技能安装位置、现有安装状态、执行可用性和限制。询问“要把 Skill 安装到哪些客户端？可多选编号，也可补充路径或跳过。”有多选界面时使用多选。等待明确选择，未回复不默认全选。用户本轮已明确指定目标时按指定范围核对，不重复询问。
4. 只处理选中的目标。无法加载技能的目标报告原因，不擅自安装客户端。可加载但无法派发的客户端仍可按选择安装。选择安装仅决定技能入口，不等于授权向该渠道发送任务。安装后逐项报告已安装、已有、跳过、失败或未验证及原因。

## 3. 按选择创建链接

目标为仓库中的 `skills/dev-orchestration`。先检查链接目标。已有正确链接就跳过，遇到不同目录、断链或独立副本，先比较并保留原件。有本机修改须先合并。旧版迁移时比较原目录和更新前的 Git 版本，忽略 Python 字节码，确认一致后将旧目录移到仓库外的带时间戳备份位置，再建链接。保留原来指向共享目录的客户端链接。不要动 Orca 官方技能。

**按客户端隔离**。默认从选中客户端的专用技能目录直接链接到仓库。如果共享目录会被未选客户端自动发现，不能用它代替专用链接。已有共享链接不要擅自删除，说明已有可见范围。若只能共享且无法隔离，先解释影响并取得用户同意，否则跳过。

以下共享目录示例仅用于用户接受共享范围且目标不存在时。专用安装将目标根目录替换为用户选中的客户端技能目录。Linux、macOS、WSL 在仓库根目录执行。

```bash
mkdir -p "$HOME/.agents/skills"
ln -s "$PWD/skills/dev-orchestration" "$HOME/.agents/skills/dev-orchestration"
```

Windows PowerShell 在本机 NTFS 仓库根目录执行。Windows 与 WSL 分开配置。

```powershell
New-Item -ItemType Directory -Force "$HOME/.agents/skills"
New-Item -ItemType Junction -Path "$HOME/.agents/skills/dev-orchestration" -Target (Resolve-Path ./skills/dev-orchestration).Path
```

只在已选目标创建名为 dev-orchestration 的链接。常见位置如下，优先核对本机设置。

| 客户端 | 技能根目录 |
|---|---|
| Codex | ~/.codex/skills |
| Claude Code | ~/.claude/skills |
| OpenCode | ~/.config/opencode/skills |
| Antigravity | ~/.gemini/config/skills |
| 其他客户端 | 依本机技能发现机制确定。不能加载 Skill 时，显式读取仓库技能目录中的 SKILL.md 和相对引用文件 |

仅为已选且支持全局规则的客户端合并 [trigger.md](trigger.md)。先备份已有规则文件，只维护 `<!-- orca-flow:start -->` 和 `<!-- orca-flow:end -->` 之间的区块。没有区块则追加，内容冲突、标记异常或已有重复规则时先核对。无需全局规则也能点名读取技能。

## 4. 更新与恢复

在仓库内核对 `git remote get-url origin`、`git status -sb`，保留本机工作，干净的 main 分支执行 `git pull --ff-only`。若有未推送提交或分叉，先核对差异，不强制重置。目录链接会立即反映仓库改动。若 trigger.md 更新，单独合并规则区块。检查每个链接下的 SKILL.md 都指向同一文件，运行 README 的离线测试，新会话点名预演。报告版本、客户端和未验证项。编辑链接中的文件会直接修改仓库，跨设备共享前需要审阅、提交并推送。

恢复时保留当前改动，移开确认属于本技能的链接后还原备份。卸载只解除本技能链接、移除对应规则区块，避免递归删除链接目标。卸载共享目录前先检查其他客户端。

## 5. 配置本机 Agent 画像（推荐）

不同设备的订阅套餐、额度宽裕度和使用习惯各不相同，仓库不内置个人偏好。为了让主控在多 Agent 选派时掌握各渠道的定位与额度差异，可在安装后询问用户各可用 Agent 的**额度宽裕度**、**当前状态**、**擅长场景**与**使用备注**，通过 `plan.py --update-profile` 写入本机 `~/.config/dev-orchestration/profiles.json`（不要提交到仓库）。未配置时仍可正常运行。

示例结构（字段均为可选，按本机实际情况填写）：

```json
{
  "opencode": {
    "quota": "充裕",
    "status": "可用",
    "strengths": ["常规开发", "资料调研", "批量子任务"],
    "notes": "使用 Huawei 渠道，适合承接可胜任的常规任务"
  },
  "codex": {
    "quota": "中等",
    "status": "可用",
    "strengths": ["后端开发", "复杂调试与重构"],
    "notes": "支持多档推理强度"
  },
  "antigravity": {
    "quota": "中等",
    "status": "可用",
    "strengths": ["架构推演", "前端与交互", "跨视角审查"],
    "notes": "含多模型家族，适合参谋与独立审查"
  }
}
```

后续使用中画像支持动态演进：`plan.py --list` 会自动聚合跨工作区的 Agent 级与模型级真实任务实绩（`observed`，含近期 30 天表现 `recent_30d`）；需要排查环境时可运行非计费的 `python3 -B skills/dev-orchestration/scripts/plan.py --check`。当额度、可用状态或使用偏好变化时，主控也会通过 `plan.py --update-profile`（带文件锁，支持并发）增量更新此文件并刷新 `updated_at` 时间戳，无需手动维护 JSON。换机或重装时直接备份/复制 `~/.config/dev-orchestration/profiles.json` 即可，删除该文件即可重置为冷启动状态。

若某个敏感项目需要限制允许发送任务的渠道，可在该项目根目录放置 `.dev-orchestration.json`（仅允许 `allow_agents` 和 `deny_agents` 两个白/黑名单数组，不包含任何可执行路径或命令）。

## 6. 扩展执行者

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
