# dev-orchestration

让 Codex、OpenCode 或 Antigravity 按照同一套规则组织多智能体协作。你向当前 Agent 说明目标，它负责拆解任务、选择模型、协调执行和独立审查，最后把成果和验证结果交给你。

支持 **Orca 和独立 CLI**。可用于调研、写作、数据分析、设计、软件开发及混合任务。简单请求默认直接处理，无需每次启动团队。

[让 Agent 安装](#让-agent-安装) · [使用示例](#使用示例) · [编排原理](#编排原理) · [手动安装](#手动安装) · [多设备同步](#多设备同步) · [故障排查](#故障排查) · [配置与恢复](#配置与恢复)

## 让 Agent 安装

在新设备上打开能操作本机终端的 Agent，复制下面整段话。**只发仓库链接和安装要求即可，无需把密钥发给 Agent。**

```text
请在这台设备上安装 https://github.com/zgdhhy/dev-orchestration

先阅读 README，检查操作系统、Git、Python 和仓库访问权限。
若已有本仓库，检查本地改动后按更新流程处理，不要重复克隆。
首次安装请使用仓库根目录的 sync.py，先检查再应用，保留已有全局规则。
如有冲突，保留双方内容并告诉我差异，不要强制覆盖。
安装后检查共享技能、客户端链接和触发规则，报告安装路径、版本及验证结果。
仅做本地验证，不启动真实模型任务。
```

仓库为私有。新设备需要有读取权限的 GitHub 登录或 SSH 密钥。安装器只配置编排技能和触发规则。各客户端、模型账号和 Orca 需按实际需要另行安装或登录。

### 第一次验证

安装后新开一个对话，发送以下请求。

> 请加载 dev-orchestration，预演一次“比较三款笔记软件并写出选型建议”的任务。说明用哪种执行模式、如何分工、选哪些模型、如何验收。不要启动执行者。

检查主控能否解释分工依据、哪些步骤可以并行、最终由谁核查。预演能验证技能是否被读取，真实派发仍取决于客户端权限、账号和模型可用性。

## 使用示例

| 目的 | 直接发给 Agent 的话 |
|---|---|
| 明确启动 | 请用多智能体编排完成这份竞品分析，列出来源，独立核查关键结论。 |
| 只看方案 | 先拆解这次数据迁移，列出依赖、风险和验收条件，等我确认再执行。 |
| 咨询参谋 | 让参谋独立评估两种方案，指出最可能失败的假设和验证方法。 |
| 并行开发 | 先确定前后端接口，再并行实现。集成后由独立会话运行回归测试。 |
| 跳过编排 | 这次由你直接完成，不启动其他 Agent。 |

支持技能快捷方式的客户端也可以输入 `$dev-orchestration`。自动触发依赖当前客户端对全局规则的加载和执行。若没有触发，可要求主控直接读取 `~/.agents/skills/dev-orchestration/SKILL.md`。

## 编排原理

```mermaid
flowchart TD
    A[用户目标] --> B[主控明确验收标准]
    B --> C{是否需要协作}
    C -->|简单任务| D[直接完成并自检]
    C -->|需要协作| E[拆解任务并选择执行者]
    E -.->|有关键疑问| F[参谋独立评估]
    F -.-> E
    E --> G[独立任务并行执行 有依赖的任务分批执行]
    G --> H[主控整合成果]
    H --> I[独立测试与审查]
    I -->|不通过| J[定位问题并返修]
    J --> H
    I -->|未验证| K[补齐验证条件]
    K --> I
    I -->|通过| L[人工验收]
    D --> L
```

**人数随任务变化。** 主控根据依赖、专业需求和写入冲突决定启动多少人。当前默认每批最多 4 名执行者，超出后分批。同一种客户端可承担多个任务。涉及重大取舍或不可逆变更时，先确认方案。

**选模先看胜任能力，再看额度，最后看速度。** 同等条件下优先选择同系列新版。OpenCode 仅使用 Huawei 渠道。参谋按需启用，候选来自 Codex 的 GPT Astra 和 Antigravity 的 Claude Opus、Gemini Neon。多种旗舰都胜任时，优先听取与主控不同模型家族的意见。目录不提供实时余额，历史表现由主控记录和参考。

**验收标准按交付物制定。** 调研核查来源与结论，分析复算关键指标，写作核对事实与受众，软件检查代码差异并实测。独立审查者不能参与该版本的产出。关键证据缺失时标为“未验证”。同一问题最多自动返修两轮，仍未解决时报告卡点。

### 两种执行模式

| 能力 | Orca 会话 | 独立终端 |
|---|---|---|
| 如何识别 | 有会话身份且能查询当前编排状态 | 没有 Orca 会话身份 |
| 如何执行 | Orca Workers | 调用本机 codex、opencode、agy 进程 |
| 如何回收 | 消息、回调和工作区状态 | 等待进程结束，读取输出与状态文件 |
| 如何隔离 | 需要时使用独立工作树 | 默认共享目录，主控检查写入冲突 |
| 如何恢复 | 核对 Orca 实际状态和本地记录 | 核对进程、输出、任务记录和已有成果 |

仅打开 Orca 桌面应用不会让外部终端自动成为 Orca 会话。已有 Orca 身份但状态查询失败时，先核对原任务，避免重复派发。独立模式没有 Orca 自动唤醒。跨 CLI 调用会把必要的任务上下文交给对应服务，并可能消耗该账号额度。

## 手动安装

已让 Agent 安装的设备可以跳过本节。准备 Git、Python 3.10 或更高版本，以及需要的客户端。先核对仓库来源和脚本内容。以下命令在用户目录下创建独立的配置仓库，不需要进入业务项目。

### Linux、macOS 和 WSL

```bash
cd ~
git clone git@github.com:zgdhhy/dev-orchestration.git
cd dev-orchestration
python3 sync.py status
python3 sync.py apply
python3 sync.py status
```

已配置 GitHub HTTPS 凭据的设备可将克隆地址换成 `https://github.com/zgdhhy/dev-orchestration.git`。Windows 和 WSL 使用各自的用户目录，需分别安装。

### Windows 原生 PowerShell

在本机 NTFS 用户目录运行。安装器使用目录联接。独立派发需要 PATH 中可直接调用的原生可执行文件。若客户端只有 npm 的 .cmd 或 .ps1 启动器，建议在 WSL 内安装对应的 Linux 客户端。

```powershell
cd $HOME
git clone git@github.com:zgdhhy/dev-orchestration.git
cd dev-orchestration
py -3 -X utf8 sync.py status
py -3 -X utf8 sync.py apply
py -3 -X utf8 sync.py status
```

首次 status 只显示计划变化。最后一次应显示 **文件变化 0，新增链接 0**。这表示本地安装与仓库一致，不代表各模型已登录。

### 离线测试

在 Linux 仓库根目录运行以下测试。它们使用临时目录和模拟 CLI，不调用真实模型。

```bash
python3 -B skills/dev-orchestration/scripts/test_ledger.py
python3 -B skills/dev-orchestration/scripts/test_native.py
```

预期输出为 `isolated workflow OK` 和 `offline adapters OK`。目前已验证 Linux 安装和模拟执行。macOS、Windows 原生及 WSL 仍需在目标设备验证。

## 多设备同步

采用 **手动发布、按需拉取**。GitHub 保存版本，各设备保留自己的账号、项目、模型缓存、运行记录和备份。正在执行的任务不会跨设备迁移。

### 在设备 B 获取设备 A 已发布的配置

可以直接把这段话发给 Agent。

> 请更新本机 dev-orchestration 到 zgdhhy/dev-orchestration 的最新 main 版本。先检查本地修改，遇到冲突不要覆盖。完成后报告版本和安装状态。

也可在仓库根目录运行以下命令之一。

| 系统 | 更新命令 |
|---|---|
| Linux、macOS、WSL | `python3 update.py` |
| Windows PowerShell | `py -3 -X utf8 update.py` |

更新工具要求当前位于干净的 main 分支，且没有未推送的本地提交。它先快进到远端版本，再执行安装。若安装阶段发现冲突，仓库可能已经更新，需在合并后重新执行 apply。离线 ZIP 可以安装，后续 Git 更新需要克隆仓库。

### 在设备 A 发布修改

开始编辑前先更新。根据你实际修改的位置选一个方向，避免把旧版覆盖到新版上。

| 修改位置 | 操作 | 数据方向 |
|---|---|---|
| 仓库内的 skills/ 或 trigger.md | `python3 sync.py apply` | 仓库 → 当前设备 |
| 已安装的 ~/.agents/skills/ | `python3 sync.py collect` | 当前设备 → 仓库 |
| 只想看差异 | `python3 sync.py status` | 只读，不联网 |

全局触发规则统一编辑 [trigger.md](trigger.md)。collect 只回收 [sync.py](sync.py) 清单中的技能文件。新增脚本时还需更新清单并显式加入 Git。

```bash
git status --short
git diff
git add -u -- skills/ trigger.md
git diff --cached
git commit -m "更新个人编排规则"
git push origin main
```

提交前核对暂存内容，只发布通用配置。不要提交密钥、账号凭据、聊天记录或业务数据。其他设备再运行更新命令。

## 故障排查

| 现象 | 处理办法 |
|---|---|
| Repository not found 或 403 | 确认当前账号有私有仓库权限。HTTPS 和 SSH 可使用不同身份，运行 git remote -v 核对连接方式。 |
| Permission denied (publickey) | 用 ssh -T git@github.com 核对识别到的账号，或使用已授权的 HTTPS 凭据。 |
| 已有独立技能目录或规则标记异常 | 先备份并比较已有文件。不要直接删除同名目录或覆盖其他全局规则。 |
| 存在未同步的本机改动 | 比较仓库 skills/ 与 ~/.agents/skills/ 的对应文件，手动合并并让两份内容一致，再执行 apply。 |
| 找不到模型或客户端 | 在启动主控的同一终端检查 PATH 和登录状态。独立模式读取 Codex 模型缓存、opencode models 和 agy models。 |
| 任务超时或进程中断 | 先核对原进程、客户端会话及输出。确认已终止后只补派受影响的任务。 |
| 审查显示未验证 | 查看缺失的验收证据或运行条件，补齐后针对同一版本复审。 |

## 配置与恢复

| 想修改的内容 | 对应文件 |
|---|---|
| 哪些请求触发编排 | [全局触发规则](trigger.md) |
| 主控、参谋、执行与审查职责 | [技能主文件](skills/dev-orchestration/SKILL.md) |
| 模型系列偏好与每批并发上限 | [模型配置](skills/dev-orchestration/pool.json) |
| 选模、缓存与运行模式 | [规划器](skills/dev-orchestration/scripts/plan.py) |
| 独立 CLI 进程与结果回收 | [独立执行器](skills/dev-orchestration/scripts/native.py) |
| 任务说明、审查证据和历史统计 | [运行手册](skills/dev-orchestration/workflow.md) · [本地记录工具](skills/dev-orchestration/scripts/ledger.py) |
| 安装、回收和拉取 | [安装工具](sync.py) · [更新工具](update.py) |

安装器将 dev-orchestration、orca-cli 和 orchestration 放在 `~/.agents/skills/`，并在下列三个目录中维护技能链接和 AGENTS.md 里的 orca-flow 标记区块。

- Codex 使用 `~/.codex/`
- OpenCode 使用 `~/.config/opencode/`
- Antigravity 使用 `~/.gemini/config/`

**恢复**时先保存现状，再从 `~/.local/state/orca-workflow-sync/backups/` 选择对应时间的备份。home/ 对应用户目录，package/ 对应仓库目录。备份只含被替换的文件。

**卸载**时只移除确认由安装器添加的技能链接和标记区块。其他客户端可能仍在使用共享技能目录，删除前先检查链接目标。任务记录保存在 `~/.local/state/orca-dev/`，模型目录缓存保存在 `~/.cache/orca-dev-plans/`，均不随 Git 同步。
