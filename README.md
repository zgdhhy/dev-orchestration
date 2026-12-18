# dev-orchestration

在 **Codex、OpenCode 或 Antigravity** 中明确要求使用本技能（如 `$dev-orchestration` 或多智能体编排）后，当前对话里的 Agent 会担任主控。本技能不会根据任务复杂度自动启用。它会根据任务难度和依赖关系决定如何分工、选用哪些模型，并在交付前安排独立审查。

简单请求默认由主控直接完成。需要协作时，可以在 **Orca** 中管理多个会话，也可以从**独立终端**调用本机已配置的 CLI。

[让 Agent 安装](#让-agent-安装) · [使用示例](#使用示例) · [编排原理](#编排原理) · [手动安装](#手动安装) · [故障排查](#故障排查) · [配置与恢复](#配置与恢复)

## 让 Agent 安装

在新设备上打开能操作本机终端的 Agent，复制下面整段话。

```text
请在这台设备上安装 https://github.com/zgdhhy/dev-orchestration

先阅读 README，检查操作系统、Git、Python 和仓库访问权限。
若已有本仓库，先检查本地改动，确认工作区干净后用 update.py 更新。
首次安装请使用仓库根目录的 sync.py，先检查再应用，保留已有全局规则。
如有冲突，保留双方内容并告诉我差异，不要强制覆盖。
安装后检查共享技能、客户端链接和触发规则，报告安装路径、版本及验证结果。
仅做本地验证，不启动真实模型任务。
```

### 第一次验证

新开一个对话，试试下面的请求。

> 请加载 dev-orchestration，预演一次“比较三款笔记软件并写出选型建议”的任务。说明用哪种执行模式、如何分工、选哪些模型、如何验收。不要启动执行者。

预演时，主控应说明哪些工作可以并行、哪些需要等待，以及由谁核查结论。实际执行还需要相应客户端已登录，并有权使用所选模型。

## 使用示例

| 目的 | 直接发给 Agent 的话 |
|---|---|
| 明确启动 | 请用多智能体编排完成这份竞品分析，列出来源，独立核查关键结论。 |
| 只看方案 | 请用 dev-orchestration 预演，先拆解这次数据迁移，列出依赖、风险和验收条件，等我确认再执行。 |
| 咨询参谋 | 请用 dev-orchestration 让参谋独立评估两种方案，指出最可能失败的假设和验证方法。 |
| 并行开发 | 请用多智能体编排，先确定前后端接口，再并行实现。集成后由独立会话运行回归测试。 |
| 跳过编排 | 这次由你直接完成，不启动其他 Agent。 |

支持技能快捷方式的客户端也可以输入 `$dev-orchestration`。若客户端没有识别明确的编排请求，可要求主控直接读取 `~/.agents/skills/dev-orchestration/SKILL.md`。

## 编排原理

以“为团队从三款笔记软件中选出一款”为例。你希望拿到一张对比表和一条有依据的建议。主控先和你明确预算、必备功能和迁移要求，再把可以独立核查的问题分给不同的执行者。

![笔记软件选型示例。主控按需咨询参谋，并行安排价格、功能和迁移调研，汇总后独立审查。错误退回修正，缺证补齐复审，通过后由用户验收。](docs/orchestration.svg)

### 谁来做，怎么分工？

- **主控决定人数和顺序。** 图中的三项调研可以并行。选型建议依赖三项结果，要等汇总后再写。每批默认最多 4 名执行者，人数随任务变化，同一客户端也可以启动多个实例。
- **关键取舍可以请参谋独立评估。** 例如，低价套餐的迁移限制是否会增加长期成本？主控仅从 Codex 和 Antigravity 当前可用的最强旗舰模型中选择参谋，也会考虑 Antigravity 提供的 Claude。胜任能力、额度压力和速度都相当时，优先听取不同模型家族的意见。涉及重大取舍或不可逆操作时，主控先与你确认。

### 谁决定模型和推理强度？

**主控按技能提示词为每项任务分别选择客户端、模型和推理强度。** 先判断模型能否可靠达到验收标准，再比较完成任务所需的额度，最后考虑速度。条件相当时优先选择较新且可靠的模型。OpenCode 仅使用 Huawei 渠道。模型目录不提供实时余额。

例如，整理大量价格条目可能只需常规推理，判断一条迁移限制能否影响最终选型却可能需要更深入的推理。主控会分别判断这两项工作。

在选模过程中，主控用 `plan.py --list` 查询可用模型，同一轮复用目录缓存。选定后用 `plan.py --assign` 校验选择并生成派发参数。脚本不按固定路由给模型打分，也不会自行换模型或降低推理强度。校验失败时，主控根据原因重新判断。

### 审查后，任务会去哪里？

独立审查由未参与本版成果制作的会话完成。它对照最初的验收条件检查证据，并区分以下情况。

| 发现 | 下一步 |
|---|---|
| 价格表混用了月付价和年付价 | 退回价格调研，统一口径后更新对比表和建议，再次审查。 |
| 整个方案漏掉了团队必须满足的离线使用要求 | 主控重新拆解，补派受影响的任务。 |
| 找不到迁移限制的可靠依据 | 标记为**未验证**，补充证据后再审。 |
| 所有必查项均有证据并通过 | 把对比表、建议和已知限制交给你验收。 |

同一问题最多自动返修两轮。仍未解决时，主控会说明卡点和可选方案。其他任务也按交付物确定检查方法，例如数据分析要复算关键指标，软件开发要检查差异并运行相关测试。

### 两种执行模式

| 能力 | Orca 会话 | 独立终端 |
|---|---|---|
| 如何识别 | 有会话身份且能查询当前编排状态 | 没有 Orca 会话身份 |
| 如何执行 | Orca Workers | 调用本机 codex、opencode、agy 进程 |
| 如何回收 | 消息、回调和工作区状态 | 等待进程结束，读取输出与状态文件 |
| 如何隔离 | 需要时使用独立工作树 | 默认共享目录，主控检查写入冲突 |
| 如何恢复 | 核对 Orca 实际状态和本地记录 | 核对进程、输出、任务记录和已有成果 |

Orca 模式使用官方的 `orca-cli` 和 `orchestration` 技能。独立终端无需安装 Orca 或这两个技能。即使 Orca 已打开，从外部终端启动的 Agent 通常仍使用独立模式。若已有 Orca 会话但无法查询状态，主控会先核对原任务，避免重复派发。

> 跨 CLI 协作会将必要的任务内容发送给对应的模型服务，并可能消耗相应账号的额度。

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

最后一次检查应显示 `文件变化 0，新增链接 0`，表示本机配置与仓库一致。

### 离线测试

在 Linux 仓库根目录运行以下测试。它们使用临时目录和模拟 CLI，不调用真实模型。

```bash
python3 -B skills/dev-orchestration/scripts/test_ledger.py
python3 -B skills/dev-orchestration/scripts/test_native.py
```

预期输出为 `isolated workflow OK` 和 `offline adapters OK`。目前已验证 Linux 安装和模拟执行。macOS、Windows 原生及 WSL 仍需在目标设备验证。

## 故障排查

| 现象 | 处理办法 |
|---|---|
| 已有独立技能目录或规则标记异常 | 先备份并比较已有文件。不要直接删除同名目录或覆盖其他全局规则。 |
| 存在未同步的本机改动 | 比较仓库 skills/ 与 ~/.agents/skills/ 的对应文件，手动合并并让两份内容一致，再执行 apply。 |
| 找不到模型或客户端 | 在启动主控的同一终端检查 PATH 和登录状态。独立模式读取 Codex 模型缓存、opencode models 和 agy models。 |
| 任务超时或进程中断 | 先核对原进程、客户端会话及输出。确认已终止后只补派受影响的任务。 |
| 审查显示未验证 | 查看缺失的验收证据或运行条件，补齐后针对同一版本复审。 |

## 配置与恢复

| 想修改的内容 | 对应文件 |
|---|---|
| 哪些请求触发编排 | [全局触发规则](trigger.md) |
| 各角色职责、选模与推理强度策略 | [技能主文件](skills/dev-orchestration/SKILL.md) |
| 模型渠道与每批并发上限 | [模型配置](skills/dev-orchestration/pool.json) |
| 模型目录、缓存、运行模式与参数校验 | [目录与校验工具](skills/dev-orchestration/scripts/plan.py) |
| 独立 CLI 进程与结果回收 | [独立执行器](skills/dev-orchestration/scripts/native.py) |
| 任务说明、审查证据和历史统计 | [运行手册](skills/dev-orchestration/workflow.md) · [本地记录工具](skills/dev-orchestration/scripts/ledger.py) |
| 安装、回收和拉取 | [安装工具](sync.py) · [更新工具](update.py) |

安装器将 dev-orchestration 放在 `~/.agents/skills/`，并在下列三个目录中维护技能链接和 AGENTS.md 里的 orca-flow 标记区块。orca-cli 和 orchestration 由 Orca 自带并随其版本更新，不在本仓库同步范围内。

- Codex 使用 `~/.codex/`
- OpenCode 使用 `~/.config/opencode/`
- Antigravity 使用 `~/.gemini/config/`

**恢复**时先保存现状，再从 `~/.local/state/orca-workflow-sync/backups/` 选择对应时间的备份。home/ 对应用户目录，package/ 对应仓库目录。备份只含被替换的文件。

**卸载**时只移除确认由安装器添加的技能链接和标记区块。其他客户端可能仍在使用共享技能目录，删除前先检查链接目标。任务记录保存在 `~/.local/state/orca-dev/`，模型目录缓存保存在 `~/.cache/orca-dev-plans/`，均不随 Git 同步。
