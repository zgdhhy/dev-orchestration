# 安装、更新与迁移

请在用户目录操作。本技能面向 **Orca** 环境：客户端能读取 Skill 即可在 Orca 中担任主控；本机任何被 Orca 识别的 Agent 都会在编排时自动被发现并纳入评估，无需额外登记或配置画像。首次安装只验证文件和链接，不调用真实模型。

## 1. 获取仓库

确认 Git、Python 3.10+、Orca 及仓库访问权限。新设备执行以下命令；已有副本时核对 `origin` 和分支，跳到更新步骤，避免重复克隆。不要将密钥写入仓库。

```bash
cd ~
git clone https://github.com/zgdhhy/dev-orchestration.git
cd dev-orchestration
```

## 2. 发现客户端，让用户选择安装位置

首次安装、迁移或增加客户端时，先只读检查，再向用户展示候选。不要先创建共享链接或修改全局规则。只更新现有安装时沿用已有范围，不自动扩展。

1. 综合检查本机应用清单、PATH、用户配置和技能目录、当前环境可见的 Orca Agent（`orca agent installed --json`）。合并同一客户端的多个入口，区分不同配置档案、宿主与 WSL，允许用户补充未发现的名称和路径。
2. 核对可信客户端的技能发现方式与已有链接，按需使用不暴露凭据的只读状态检查。不要启动安装器、登录、读取密钥或发送真实任务。无法核实的项标“未验证”，不要推断为可用。
3. 向用户列出实际结果，每行包含编号、客户端、发现依据、技能安装位置、现有安装状态与限制。询问“要把 Skill 安装到哪些客户端？可多选编号，也可补充路径或跳过。”等待明确选择，未回复不默认全选。用户本轮已明确指定目标时按指定范围核对，不重复询问。
4. 只处理选中的目标。安装后逐项报告已安装、已有、跳过、失败或未验证及原因。

## 3. 按选择创建链接

目标为仓库中的 `skills/dev-orchestration`。先检查链接目标：已有正确链接就跳过；遇到不同目录、断链或独立副本，先比较并保留原件。有本机修改须先合并。旧版迁移时比较原目录和更新前的 Git 版本，忽略 Python 字节码，确认一致后将旧目录移到仓库外的带时间戳备份位置，再建链接。保留原来指向共享目录的客户端链接，不要动 Orca 官方技能。

**按客户端隔离**。默认从选中客户端的专用技能目录直接链接到仓库。如果共享目录会被未选客户端自动发现，不能用它代替专用链接。已有共享链接不要擅自删除，说明已有可见范围。若只能共享且无法隔离，先解释影响并取得用户同意，否则跳过。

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

在仓库内核对 `git remote get-url origin`、`git status -sb`，保留本机工作，干净的 `main` 分支执行 `git pull --ff-only`。若有未推送提交或分叉，先核对差异，不强制重置。目录链接会立即反映仓库改动。若 `trigger.md` 更新，单独合并规则区块。检查每个链接下的 `SKILL.md` 都指向同一文件，运行 README 的离线测试，并在新会话点名预演。

恢复时保留当前改动，移开确认属于本技能的链接后还原备份。卸载只解除本技能链接、移除对应规则区块，避免递归删除链接目标。卸载共享目录前先检查其他客户端。

## 5. 添加新的 Agent

不需要在本技能中做任何登记或配置：
- 只要新 Agent 安装在设备上并被 Orca 识别（`orca agent installed --json` 可见），下次编排调用 `plan.py --list` 时就会**自动检测到它**及其可用模型（若该 Agent 不支持 `--model` 参数，会自动标为 `default_only` 并使用自身默认配置启动），并与其他 Agent 平等参与评估。
- 若本轮目录已缓存，在 `plan.py` 命令中加 `--refresh` 即可立即刷新。

## 6. 本机自动同步白名单（对话维护）

默认情况下，所有已安装的 Orca Agent 及其模型都可以参与编排。**推荐直接通过对话维护白名单，无需手动编辑文件**：
- 对 Agent 说：“请用 dev-orchestration 看看我本机有哪些 Agent 和模型，给我推荐一份白名单，等我确认后更新。”
- 模型会通过 `plan.py --whitelist` 读取当前全部真实 Agent 与模型、给出推荐方案，听取你的意见后再通过 `plan.py --set-whitelist` 安全更新并清晰排版展示最终结果。

底层清单保存在 `~/.config/dev-orchestration/whitelist.json`（**不保存在 Git 仓库中**），每次运行 `plan.py` 都会自动与 Orca 真实状态同步：

```json
{
  "codex": {
    "enabled": true,
    "models": {
      "gpt-6.3-astra": true,
      "gpt-6.2-astra": false
    }
  },
  "opencode": {
    "enabled": true,
    "models": {
      "huawei/DeepSeek-V4-Pro": true,
      "deepseek/deepseek-flash": false
    }
  }
}
```

自动同步规则：
- **初始 / 删文件重置**：文件不存在或为空时自动按本机真实情况生成，全部默认 `true`（即全部可用）。
- **新增 Agent / 新发旗舰模型**：自动追加为 `true`，立即可被动态编排选用，无需手动维护。
- **卸载 Agent / 下线旧模型**：自动从清单中清理（若某 Agent 只是临时查询失败，会保留原有开关不误删）。
- **定制禁用**：通过对话（或手动）把不想用的 Agent 或模型设为 `false`，修改后**立即生效**，后续自动同步会永久保留你的 `false` 选择。
