# 安装与更新

需要 Git、Python 3.10+ 和 Orca。安装仅做本地验证，不启动真实模型任务。

## 1. 获取仓库

确认 Git、Python 3.10+、Orca 及仓库访问权限。新设备执行以下命令；已有副本时核对 `origin` 和分支，跳到更新步骤，避免重复克隆。不要将密钥写入仓库。

```bash
cd ~
git clone https://github.com/zgdhhy/dev-orchestration.git
cd dev-orchestration
```

## 2. 发现客户端，让用户选择安装位置

首次安装或增加客户端时，先只读检查本机应用、命令路径、技能目录和 `orca agent installed --json`。合并重复入口，区分不同配置档案和执行环境。仅更新时保留现有安装范围。

1. 按编号列出客户端、发现依据、安装路径、现有状态和限制，无法确认的标为“未验证”。
2. 用户未指定范围时请其多选，确认前不创建链接或修改全局规则。已指定范围则直接核对。
3. 只处理选中的目标，逐项报告结果。不要启动安装器、登录或读取密钥。

## 3. 按选择创建链接

将选中客户端的专用技能入口链接到仓库的 `skills/dev-orchestration`。已有正确链接就跳过。遇到断链、独立副本或本机修改，先比较并保留原件，合并差异后再处理。保留已有共享链接，不改 Orca 官方技能。

共享目录可能被未选客户端发现。仅在用户同意共享范围后使用，否则跳过。

以下共享目录示例仅用于用户接受共享范围且目标不存在时；专用安装将目标根目录替换为用户选中的客户端技能目录。Linux、macOS、WSL 在仓库根目录执行：

```bash
mkdir -p "$HOME/.agents/skills"
ln -s "$PWD/skills/dev-orchestration" "$HOME/.agents/skills/dev-orchestration"
```

Windows PowerShell 在本机 NTFS 仓库根目录执行（Windows 与 WSL 分开配置）：

```powershell
New-Item -ItemType Directory -Force "$HOME/.agents/skills"
New-Item -ItemType Junction -Path "$HOME/.agents/skills/dev-orchestration" -Target (Resolve-Path ./skills/dev-orchestration).Path
```

只在已选目标创建名为 `dev-orchestration` 的链接。常见位置如下，优先核对本机设置：

| 客户端 | 技能根目录 |
|---|---|
| Codex | `~/.codex/skills` |
| Claude Code | `~/.claude/skills` |
| OpenCode | `~/.config/opencode/skills` |
| Antigravity | `~/.gemini/config/skills` |
| 其他客户端 | 依本机技能发现机制确定；不能加载 Skill 时，显式读取仓库技能目录中的 `SKILL.md` 和相对引用文件 |

仅为已选且支持全局规则的客户端合并 [trigger.md](trigger.md)。先备份已有规则文件，只维护 `<!-- orca-flow:start -->` 和 `<!-- orca-flow:end -->` 之间的区块。没有区块则追加，内容冲突、标记异常或已有重复规则时先核对。无需全局规则也能点名读取技能。

## 4. 更新与恢复

在仓库内核对 `git remote get-url origin`、`git status -sb`，保留本机工作，干净的 `main` 分支执行 `git pull --ff-only`。若有未推送提交或分叉，先核对差异，不强制重置。目录链接会立即反映仓库改动。若 `trigger.md` 更新，单独合并规则区块。检查每个链接下的 `SKILL.md` 都指向同一文件，运行 [README 的离线测试](README.md#离线测试)，并在新会话点名预演。

恢复时保留当前改动，移开确认属于本技能的链接后还原备份。卸载只解除本技能链接、移除对应规则区块，避免递归删除链接目标。卸载共享目录前先检查其他客户端。

## 5. 本机白名单

在 Orca 工作区中，使用 `python3 "$SKILL_DIR/scripts/plan.py" --whitelist` 查看实时目录，`--list` 仅展示可派发项。无法指定型号的 Agent（`default_only`）仅供查看。每次调用实时查询目录。

首次使用先按 [README](README.md#首次授权与预演) 通过对话授权。新建白名单或调整模型时，主控按[白名单维护流程](skills/dev-orchestration/workflow.md#3-whitelist--profile-maintenance)查询实时目录与公开评测榜，结合本机额度给出推荐配置与模型 `note` 草案，经你确认后再用 `--set-whitelist` 增量写入；增量 JSON 示例同见该流程。

唯一授权文件是 `~/.config/dev-orchestration/whitelist.json`，不随 Git 同步。文件不存在、为空或没有授权时禁止派发。升级时保留已有开关。字段语义：

- `enabled` 控制整个 Agent。关闭会保留原有授权与画像，允许关闭最后一个 Agent。
- 省略 `prefixes` 或传入空数组时，仅允许 `models` 中明确标为 `true` 的型号。
- 非空 `prefixes` 限定可用渠道，按区分大小写的完整前缀匹配。只有用户明确允许整个渠道时才设置。匹配的现有和未来型号均可用，单项 `false` 始终优先。前缀外的型号即使曾启用也不能派发。
- `note`（Agent 运行时备注）和 `profiles`（模型可选画像：`tier`/`cost` 为 `low|medium|high`，`note` 为擅长或避坑备注）仅作为主控按难度平衡效果与额度的本机参考，不会自动开启授权；未配置时同样可正常派发。
- 查看、派发、模型下架或重新上线不会修改文件。用户显式调整后，下一次派发校验也会读取最新授权。

## 6. 安装项目群原生 Orca 插件（可选，推荐）

若希望在 Orca 中使用实时连续的**项目群**（右侧边栏 Panel、宽屏 Custom Editor 标签页、状态栏未读/拍板提示、`@` 点名直达及内置 MCP 发言工具），请按需安装仓库自带的 `orca-plugin/`（需 Orca `>=1.4.291`；未安装时自动降级为 `group_chat.py --markdown`）：

```bash
# 1. 先检查插件清单与最小权限集合（workspace:read / workspace:write / agent:read / terminal:send / notifications:show / storage:own / settings:own）
orca plugin inspect ./orca-plugin --json

# 2. 本地安装（首次会返回 approval_required 与确认指纹，确认权限后带上 --approve <fingerprint>）
orca plugin install ./orca-plugin --json
```

> 安全原则：安装或升级 `trusted-worker` 插件涉及本机权限审批，请先核对 `inspect` 输出的权限清单，再由你本人显式传入 Orca 返回的 `--approve <fingerprint>`；更新仓库后如需重载插件，可执行 `orca plugin update local.dev-orchestration-group --json`。连接 SSH 远端工作区时默认按 Orca 主机名复用本机免密 `ssh` 别名，若别名不同可在插件设置 `sshHostMap` 中覆盖映射。

## 7. 跨平台编排对话管理

通过 `python3 -B "$SKILL_DIR/scripts/sessions.py"` 统一管理 Codex、OpenCode、Claude Code、Antigravity 与 Orca 历史会话库中的编排子会话：`scan` 只读盘点（优先 Orca 血缘映射原生 ID，首轮派发特征兜底，不碰普通对话与打开标签页）；`clean` 默认预演，加 `--execute` 才删除（Codex 可 `--archive` 归档）。清理 Orca 历史库需退出 Orca 后执行 `clean --agents orca --execute`（自动备份）。完整参数见 [workflow.md §5](skills/dev-orchestration/workflow.md#5-targeted-disband--cross-platform-worker-session-cleanup-sessionspy)。
