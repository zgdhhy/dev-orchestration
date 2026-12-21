## 运行手册（Orca）

固定工作目录，使用 Orca 当前 Run。除本机白名单，技能不写入任何长期数据。目录、任务说明、依赖、审查条件和报告仅在本轮内存或对话上下文中使用。不要另建任务文件、日志或数据库。

### 派发前

每轮从当前工作区运行 `python3 "$SKILL_DIR/scripts/plan.py" --list`。首次派发与改派、返修、审查均须用 `--assign '<JSON>'` 生成参数。每次调用实时查询，整批共用一次目录并重新读取授权。不可用时检查工作区与登录状态，无已授权候选则暂停。禁止退回未知默认型号。

每次预演或派发都按角色选定具体型号。以下为参数格式示例，实际使用目录中的 ID。每项保留六个字段，`difficulty` 是主控的简短描述，`effort` 可用模型支持的档位或 null（默认）。无档位时填 null。

```bash
python3 "$SKILL_DIR/scripts/plan.py" --assign '[{"role":"接口开发","domain":"code","difficulty":"跨模块联调","agent":"实际Agent","model":"实际型号","effort":null}]'
```

预演到参数和任务说明校验为止。目录不可用时说明限制，假设示例须明确标明。实际派发时将每项返回的 `args` 作为独立参数交给 Orca，禁止自行拼接绕过授权。按官方指南使用 `orchestration worker-start --environment local --worktree current --spec-file -`，隔离工作树时使用对应工作树。校验失败不得启动。

**按需检查依赖**：存在前置任务时，主控维护当前版本已验收任务 ID，放在批次顶层 `completed`，每个任务用 `depends_on` 列出直接依赖，无依赖可省略。只提交已就绪任务。同批任务不能互为前置。下例中接口契约已完成，前后端可并行。完成记录由主控据回执核实，脚本只检查所声明的 ID。上游变更时撤销过期完成记录及受影响的下游记录，返修使用新 ID 并标明对应原任务。无就绪任务且无在途工作时检查缺失依赖和环路，重拆或先解决阻塞。

**授权维护**：`--whitelist` 只读查看实时目录。仅在用户明确授权后使用 `--set-whitelist '<增量JSON>'`。只修改指定的 Agent 和字段，未指定的型号开关持续保留。以下为格式示例，须换成用户确认的范围。
- 精确授权示例 `{"agent-a":{"enabled":true,"models":{"model-x":true}}}`。首次启用须打开 Agent 开关并指定型号。仅打开开关会恢复已有授权，不授权未知型号。
- 渠道授权示例 `{"agent-b":{"enabled":true,"prefixes":["provider/"],"models":{"provider/excluded":false}}}`。非空前缀列表限定可用渠道，匹配的新型号自动纳入，单项禁用优先。修改前缀时传入确认后的完整列表，传 `[]` 恢复精确授权，先核对原有型号开关。
- 禁用 Agent 用 `{"agent-a":{"enabled":false}}`，不清除其型号设置。允许全部关闭。更新后对照返回结果复核。

每批（含参谋、审查、补证和返修）将以下结构的 JSON 经标准输入传给 `python3 "$SKILL_DIR/scripts/tasks.py" prepare`。纯文本、研究和只读任务设 `write` 为空数组，省略 `interfaces` 和 `contracts`，直接在回报中交付。共享依赖可以是术语表、统计口径、引用规范或接口。以下为软件任务示例：
```json
{"completed":["contract_v1"],"contracts":{"profile":{"version":"v1","owner":"api","input":"GET /profile","output":"200 {user_id: string}","errors":"404 未找到"}},"tasks":[
{"id":"api","depends_on":["contract_v1"],"role":"接口开发","goal":"实现 profile","write":["src/api"],"context":"参考 src/types，仅处理已登录用户","interfaces":["profile"],"accept":"接口测试覆盖 200 和 404"},
{"id":"ui","depends_on":["contract_v1"],"role":"界面开发","goal":"显示用户标识","write":["src/ui"],"context":"复用已有布局","interfaces":["profile"],"accept":"验证正常和空态"}]}
```
引用同一份契约，包含字段、类型、单位、兼容性和错误语义。跨任务接口必须明确唯一负责人，变更时先暂停受影响任务，升版并通知所有消费者。工具检查同批显式路径相交，主控另查符号链接、已运行任务和共享生成文件。冲突改为串行或使用独立工作树隔离后再集成。

`prepare` 成功后返回任务 ID 到说明文本的映射。也可用 `prepare --task api` 输入同一整批 JSON，校验全部任务后只输出 api 的说明。先核对退出码和非空输出，再将对应说明原文经标准输入交给 `worker-start --spec-file -`。每个执行者只接收自己的任务和引用的契约。参谋与审查的 `write` 为空。审查上下文包含差异定位、基线和必测项。工具不强制文件系统权限。

### 中断恢复

仅在当前会话维护任务映射、契约版本、基线与待解决项。恢复时按 Orca 官方指南核对 `run-current`、`worker-list` 和 `worker-show`，以 Orca 实际状态为准。无响应不等于失败，按回执 `next` 和回调处理，禁止反复轮询。未知状态先查明，禁止重复派发。服务中断、限流或额度报错时保留部分改动，核实最新尝试已结束，按 Orca 官方 `orchestration` 技能的 `references/recovery-and-cleanup.md` 处理，在本轮内改派其次可用模型继续推进。冲突先保护用户改动再由主控协调，不得自行 reset、强停或清空工作区。

### 独立审计

拆解阶段把每个验收条件映射到可验证行为。并行审计时，将每项专项检查列入 `required`，由独立审计负责人复核各项报告并提交完整结论。保留所有阻断问题和缺证项，分歧由审计者依据复现结果解决。参与方案产出、测试编写或返修的会话均计入产出者。阶段检查不能代替最终审查。集成后主控在当前会话中先固定 `gate`，再派发全新独立审查会话。`revision` 标识审查的确切成果：纯文本用固定消息 ID 或正文摘要，文档用版本号或文件摘要，代码任务使用实际提交号（存在未提交改动时还要包含待审文件内容摘要，覆盖新增文件）。主控在审查前后复核版本，任何成果变化都要更新 `gate` 并复审。`developers` 和 `reviewer` 使用真实唯一会话 ID，包含参与实现、集成修改和返修的所有人员。
```json
{"kind":"general","revision":"实际版本","developers":["执行会话ID"],"required":["成果审查","需求验收","关键结论复核"]}
```
- 通用任务显式填 `kind` 为 `general`，核心项为`成果审查`和`需求验收`。`developers` 字段表示所有产出者。按需求追加具体验收项，不能用一句总评代替。低风险核对关键要求，中风险增加交叉核查，高风险独立复现关键结论并检查失败后果。只要求适用于当前任务的证据。
- 研究核实来源、时效及引文是否支持结论。写作与翻译对照原意、事实、受众和格式。分析复算指标并核实数据口径。规划核查约束、资源和可行性。创意与设计按用户要求检查表现和交付规格。其他领域由主控按目标定义可观察标准。
- 软件任务用 `kind` 为 `code`，核心项为`代码审查`和`验收测试`。独立检查差异、边界、错误处理、权限与数据安全、模块集成、质量和回归，涉及界面时核实操作流程，按风险执行适用的构建、测试和实测。混合任务用 `general` 并追加各部分必测项，包括涉及软件时的`代码审查`及`验收测试`。不得修改成果或弱化标准。
- 主控将上述条件和审查者实际回报组合成 `{"gate":条件对象,"report":回报对象}`，通过标准输入交给 `python3 "$SKILL_DIR/scripts/tasks.py" review`。仅当输出的 `verdict` 为“通过”且当前版本未变时交付。命令失败或中断后无法确认本轮审查时，核实在途任务，必要时重新独立审查，禁止推定通过。`checks` 的键必须覆盖 `required`，状态为 `pass`、`fail` 或 `blocked`。`evidence` 记录命令或操作、预期、实际、退出码或证据位置。以下为未完成示例：
```json
{"revision":"实际版本","reviewer":"审查会话ID","checks":{"成果审查":{"status":"pass","evidence":"列出实际检查范围和结论"},"需求验收":{"status":"blocked","evidence":"缺少原始材料"}},"findings":[]}
```
- `findings` 每项含 `severity` 和 `detail`，写明文件位置、复现步骤、影响、建议及责任任务。`P0` 严重数据或安全风险，`P1` 核心行为错误或违反验收，均阻断。`P2` 非关键改进，`P3` 建议，随报告披露。任何必测失败均不通过。缺项、无证据、环境阻塞为未验证，不能进入通过状态。格式错误或版本不符退回补报。工具只检查结构，主控必须核实证据真实性。
- 修复时保留原失败用例，复跑该用例、相关回归和新版必测项，沿用两轮上限。环境阻塞不消耗返修轮次。通过后交给用户人工验收，列出实际证据、风险和验收步骤。

### 跨平台编排对话清理

使用 `python3 "$SKILL_DIR/scripts/sessions.py"` 扫描并清理 Codex、OpenCode、Claude Code 与 Antigravity 中由 Orca 编排产生的子会话。Orca 内部托管的 Antigravity 会话仅供盘点。

扫描先筛选派发消息，再用 Orca `worker-list` 核对唯一派发 ID、任务 ID 和双方独立提供的工作区路径。只统计 `sessions` 中已核实的记录。将 `unverified` 候选及原因单列，目录不可用、历史记录缺失、路径缺失或不一致、重复匹配时禁止清理。运行中或未确认退出的会话也禁止清理。实际清理前重新扫描，以最新核验和支持动作列表为准。

- **按需扫描（方案 A）**：`python3 "$SKILL_DIR/scripts/sessions.py" scan [--agents codex,opencode,claude,antigravity] [--cwd 路径] [--older-than-hours 小时]`。先向用户展示扫描清单（按平台统计数量、任务摘要、时间与支持动作），等用户确认保留/归档/删除范围。
- **本轮收尾扫描（方案 B）**：独立审计通过、准备交付用户验收时，可运行 `python3 "$SKILL_DIR/scripts/sessions.py" scan --dispatches ctx_xxx,ctx_yyy` 检查本轮是否产生外部子会话；若有，在验收汇报末尾询问用户是否归档或删除。
- **确认后清理**：默认预演不修改数据，经用户明确确认后加 `--execute` 执行：
  - Codex 优先归档：`python3 "$SKILL_DIR/scripts/sessions.py" clean --action archive --targets codex:<id> --execute`（或 `--dispatches ...`）；需要彻底删除时用 `--action delete`。
  - OpenCode / Claude 删除：`python3 "$SKILL_DIR/scripts/sessions.py" clean --action delete --targets opencode:<id> --execute`。
  - 脚本会二次核验每个目标确为非活跃编排子会话，拒绝误操作普通对话或活跃 worker。
