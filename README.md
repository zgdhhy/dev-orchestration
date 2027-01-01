# dev-orchestration

在 Orca 对话中输入 `$dev-orchestration` 或明确要求多智能体编排，当前会话即负责拆分任务、从已授权模型中选派执行者，并按交付风险安排验证。普通请求不会自动触发编排。

## 快速安装

### 方式一：让 Agent 自动安装（推荐）

在 Orca 中打开一个能操作本机终端的对话，复制发送下面整段话：

```text
请在这台设备上安装 https://github.com/zgdhhy/dev-orchestration

请按 INSTALL.md 发现本机所有可识别的 Agent，列出安装状态和限制。
首次安装或增加客户端时先让我多选，确认后只安装到选中的位置。更新时保留原有范围。
如有冲突，保留双方内容并告诉我差异，不要强制覆盖。
安装后检查技能文件、客户端链接和触发规则，报告安装路径、版本及验证结果。
仅做本地验证，不启动真实模型任务。
```

### 方式二：手动安装

按 [INSTALL.md](INSTALL.md) 将 `skills/dev-orchestration` 软链接到所选客户端的技能目录，并合并 [trigger.md](trigger.md)；更新执行 `git pull --ff-only`。配套脚本需要 Python 3.10+。

### 首次授权与预演

在 Orca 工作区新开对话，先让主控查看白名单。新 Agent 和新型号默认关闭，只有明确授权的渠道会自动接纳该渠道的新型号。授权保存在本机，详见 [白名单设置](INSTALL.md#5-本机白名单)。

> 请用 dev-orchestration 列出本机 Agent 和模型，给出推荐白名单，等我确认后再更新。

确认后可预演分工、模型和验收方案，预演不会启动执行者。

## 使用示例

| 场景 | 直接发给 Agent 的话 |
|---|---|
| 启动编排 | 请用多智能体编排完成这份竞品分析，列出来源，独立核查关键结论。 |
| 仅预演方案 | 请用 dev-orchestration 预演，先拆解这次数据迁移，列出依赖、风险和验收条件，等我确认再执行。 |
| 咨询参谋 | 请用 dev-orchestration 让参谋独立评估两种架构方案，指出最可能失败的假设和验证方法。 |
| 并行开发 | 请用多智能体编排，先确定前后端接口契约，再并行实现。集成后由独立会话运行回归测试。 |
| 清理对话 | 请用 dev-orchestration 扫描并清理编排在各平台产生的历史子对话，先给我看清单再确认。 |
| 跳过编排 | 这次由你直接完成，不启动其他 Agent。 |

## 工作机制

以团队选择笔记软件为例：主控先侦察改动面、用可观察锚点评定难度并确认验收标准，再并行安排调研；下图展示用户要求独立核查价格与迁移结论的情形。派发前列出分工、依赖和交付物，重大方向取舍或不可逆操作先征得用户确认。

![笔记软件选型示例。主控按需咨询参谋，并行安排价格、功能和迁移调研，汇总后独立审查。错误退回修正，缺证补齐复审，通过后由用户验收。](docs/orchestration.svg)

| 编号与角色 | Agent / 模型 / 强度 | 交付物 | 依赖 | 状态 |
|---|---|---|---|---|
| 主控 | 当前会话 | 验收标准与最终建议 | 汇总 A、B、C | 已确定标准 |
| A 价格调研 | Agent 甲 / 型号甲 / 默认 | 同一计费周期的价格表 | 无 | 待派发 |
| B 功能核查 | Agent 乙 / 型号乙 / medium | 功能差异与来源 | 无 | 待派发 |
| C 迁移评估 | Agent 乙 / 型号丙 / high | 迁移限制与风险 | 无 | 待派发 |
| D 独立审查 | 待定 | 复核价格与结论 | 主控整合 | 等待依赖 |

四个角色（术语定义见 [GLOSSARY.md](GLOSSARY.md)，操作规则见 [SKILL.md](skills/dev-orchestration/SKILL.md)）：

- **项目经理**　当前会话作为轻量主控，负责需求对齐、委托路由、结果集成与交付；简单任务可直接完成并自检。面向用户采用**项目群**交互范式，规范见 [group-chat.md](skills/dev-orchestration/group-chat.md)。
- **参谋**　只读高阶专家，承担复杂任务的前置探索、拆解草案与重大取舍的反例评审，由主控裁决。
- **执行者**　围绕目标、轻量契约与验收标准自治工作；主控按专业、工具支持和实际表现选模及推理档位，单路/只读用当前工作区，多路并行写代码默认隔离工作树，局部返修优先 `send` 唤醒原会话。
- **独立审计**　未参与产出的全新只读会话，核对原始需求、锁定版本与验收证据。

### 如何决定审查力度

主控按出错后果选择审查方式，组队人数不影响分档；用户明确要求的独立审查和必测项始终保留。风险分级表以 [SKILL.md](skills/dev-orchestration/SKILL.md#verification-by-delivery-risk) 为唯一来源。

必测项失败、有证据的 P0 安全/数据风险、可复现的范围内功能错误或明确违反验收标准（P1）会阻断交付；环境受限项可记 `na` 并随交付说明未测范围与风险。常规审查后的局部小修可由主控附证据闭环，高风险返修须重新独立审查，自动返修最多两轮；两轮用尽后触发止损，由参谋或决策卡升级处理。门禁、状态与返修细则见[审查与返修流程](skills/dev-orchestration/workflow.md#4-risk-based-review--deterministic-revision-taskspy)。

Orca 自身的会话、任务历史及用户交付物由相应客户端或项目管理。

> 本技能基于 Orca 官方提供的 `orca-cli` 与 `orchestration` 技能运行。跨 Agent 协作会将必要的任务上下文发送至对应的模型服务。

---

## 离线测试

在仓库根目录运行以下离线测试（使用临时目录和模拟 Orca Host/CLI，不调用真实模型）：

```bash
python3 -B skills/dev-orchestration/scripts/test_tasks.py
python3 -B skills/dev-orchestration/scripts/test_plan.py
python3 -B skills/dev-orchestration/scripts/test_sessions.py
python3 -B skills/dev-orchestration/scripts/test_avatar.py
python3 -B skills/dev-orchestration/scripts/test_group_chat.py
python3 -B skills/dev-orchestration/scripts/test_orchd.py
python3 -B skills/dev-orchestration/scripts/test_evolve.py
python3 -B evals/run_evals.py
orca plugin validate ./orca-plugin --json
orca plugin test ./orca-plugin --json
orca plugin check ./orca-plugin --json
```

预期输出为 `isolated workflow OK`、`orca plan OK`、`session cleanup OK`、`dual-engine avatar generator OK`、`group chat stream & exporter OK`、`orchestration engine OK`、`self-evolution OK`、`orchestration evals OK`，且 `orca-plugin` 的 `validate` / `test` / `check` 均为 `"ok": true`。

---

## 故障排查

| 现象 | 处理办法 |
|---|---|
| 新装的 Agent 或新模型未出现 | 确认 `orca agent installed --json` 可见，再运行 `plan.py --whitelist` 查询实时目录。 |
| 某个 Agent 或模型被跳过 | 用 `plan.py --whitelist` 检查 Agent 开关、渠道、型号与可派发状态。配置缺失或为空时全部禁用。 |
| 执行中遇限流、额度不足或登录失效 | 检查对应客户端的登录与额度状态。 |
| 审查显示“未验证” | 补齐必测项和证据，再提交同版本报告。符合环境豁免条件的项目可注明具体原因并标记为 `na`。 |
| 更新仓库时存在本地修改 | 先用 `git diff` 核对并保留本地改动，再执行 `git pull --ff-only`。 |

---

## 项目结构

| 文件 | 说明 |
|---|---|
| [GLOSSARY.md](GLOSSARY.md) | 领域术语表（角色边界、交付风险、项目群、点名直达与解散群聊） |
| [docs/adr/](docs/adr/) | 架构决策记录（[ADR-0003](docs/adr/0003-orca-plugin-interactive-group-chat.md)：原生 Orca 插件项目群与外置共享事件流） |
| [orca-plugin/](orca-plugin/) | Orca 原生 `trusted-worker` 插件：模块化 `worker*` / `remote*`（SSH 远端桥接与多级缓存）/ `store/` / `ui/`（Panel + Custom Editor + Status Bar、Agent 图标与模型展示、`@` 点名直达、决策卡、MCP 桥接与单测） |
| [trigger.md](trigger.md) | 客户端全局显式触发与防递归规则 |
| [INSTALL.md](INSTALL.md) | 安装、客户端链接、插件安装授权、更新与白名单语义 |
| [skills/dev-orchestration/SKILL.md](skills/dev-orchestration/SKILL.md) | 主控契约：四角色软护栏、选模策略与风险分级审查 |
| [skills/dev-orchestration/workflow.md](skills/dev-orchestration/workflow.md) | 操作手册：派发、Worktree 隔离合入、`send` 返修、确定性审计门禁与精准清场 |
| [skills/dev-orchestration/group-chat.md](skills/dev-orchestration/group-chat.md) | 项目群协议规范（外置 `events.jsonl`、四节点发言、MCP/CLI 双通道与导出解散） |
| [skills/dev-orchestration/assets/](skills/dev-orchestration/assets/) | 离线开源资产：Lorelei (CC0) + React Nice Avatar (MIT) 双引擎部件包（58 KB）与官方 Agent Logo |
| [skills/dev-orchestration/scripts/group_stream.py](skills/dev-orchestration/scripts/group_stream.py) · [group_chat.py](skills/dev-orchestration/scripts/group_chat.py) · [group_export.py](skills/dev-orchestration/scripts/group_export.py) | 外置共享事件流原子追加协议（跨平台锁、保留 `@` 提及、幂等决策）、CLI 入口与自包含 HTML/Markdown 归档导出器 |
| [skills/dev-orchestration/scripts/filelock.py](skills/dev-orchestration/scripts/filelock.py) | 跨平台排他文件/目录锁（POSIX `fcntl` + Windows `msvcrt`） |
| [skills/dev-orchestration/scripts/avatar.py](skills/dev-orchestration/scripts/avatar.py) | 离线双引擎随机 SVG 头像生成器（`mix` / `lorelei` / `nice` 与 `--skip-existing`） |
| [skills/dev-orchestration/scripts/plan.py](skills/dev-orchestration/scripts/plan.py) | Orca 按需目录发现、本机授权管理与派发参数校验 |
| [skills/dev-orchestration/scripts/ledger.py](skills/dev-orchestration/scripts/ledger.py) | 本机编排结果台账（追加记录与按模型/难度聚合报告），为画像调整与评测提供证据 |
| [skills/dev-orchestration/scripts/orchd.py](skills/dev-orchestration/scripts/orchd.py) | 可执行编排引擎：事件溯源任务 DAG、策略即代码门禁（派发/审查/交付）、崩溃恢复 |
| [skills/dev-orchestration/scripts/evolve.py](skills/dev-orchestration/scripts/evolve.py) | 自进化闭环：从台账学习路由策略、A/B 对比晋升、规则基准与失败模式挖掘 |
| [skills/dev-orchestration/engine.md](skills/dev-orchestration/engine.md) | 引擎、策略门禁与自进化闭环使用说明 |
| [evals/](evals/) | 离线行为评测：审查门禁、台账聚合与文档契约场景（`run_evals.py` + `scenarios.json`） |
| [skills/dev-orchestration/scripts/tasks.py](skills/dev-orchestration/scripts/tasks.py) | 确定性 `revision` 版本摘要计算与独立审查门禁校验 |
| [skills/dev-orchestration/scripts/sessions.py](skills/dev-orchestration/scripts/sessions.py) | 跨平台编排子会话只读扫描与安全归档/清理 |
| [skills/dev-orchestration/scripts/test_plan.py](skills/dev-orchestration/scripts/test_plan.py) · [test_tasks.py](skills/dev-orchestration/scripts/test_tasks.py) · [test_sessions.py](skills/dev-orchestration/scripts/test_sessions.py) · [test_avatar.py](skills/dev-orchestration/scripts/test_avatar.py) · [test_group_chat.py](skills/dev-orchestration/scripts/test_group_chat.py) · [test_orchd.py](skills/dev-orchestration/scripts/test_orchd.py) · [test_evolve.py](skills/dev-orchestration/scripts/test_evolve.py) | 离线自动化测试 |

本技能仅持久保存本机白名单 `~/.config/dev-orchestration/whitelist.json`，运行态以 Orca 实时任务与会话状态为准；中断后据此恢复，无法确认当前版本的验证结果时按风险分档重新核验。
