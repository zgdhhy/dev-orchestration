## 运行手册（Orca）

主控在本轮固定工作目录（不要求 Git）运行 `python3 "$SKILL_DIR/scripts/ledger.py" <动作> <RUN_ID> [输入文件.json]`。`show RUN_ID` 无需文件，`stats` 无需参数。用本轮唯一编号，并记录 Orca Run ID。仅主控写入。记录按工作目录隔离保存在 `~/.local/state/orca-dev/` 下，无后台采集。仅写必要摘要和证据位置，不存密钥、原始日志或聊天全文。非编排的简单直出任务跳过。

### 派发前

每轮拆解时运行一次 `python3 "$SKILL_DIR/scripts/plan.py" --run "$RUN_ID" --list`，自动发现本机所有已装 Orca Agent 及最新可用模型和推理档位，并实时同步 `~/.config/dev-orchestration/whitelist.json`（新 Agent/新模型默认启用 `true`，已卸载项自动清理，保留用户手动关闭的 `false` 项）。若用户要求通过对话查看或调整白名单，改用 `plan.py --whitelist` 查看全貌，经用户确认后用 `plan.py --set-whitelist '<增量JSON>'` 安全更新。选定单批任务后用 `plan.py --run "$RUN_ID" --assign '<JSON>'` 校验拼写并生成派发参数。

每批已就绪任务执行 `ledger.py prepare`。纯文本、研究和只读任务设 `write` 为空数组，省略 `interfaces` 和 `contracts`，直接在回报中交付。共享依赖可以是术语表、统计口径、引用规范或接口。以下为软件任务示例：
```json
{"contracts":{"profile":{"version":"v1","owner":"api","input":"GET /profile","output":"200 {user_id: string}","errors":"404 未找到"}},"tasks":[
{"id":"api","role":"接口开发","goal":"实现 profile","write":["src/api"],"context":"参考 src/types，仅处理已登录用户","interfaces":["profile"],"accept":"接口测试覆盖 200 和 404"},
{"id":"ui","role":"界面开发","goal":"显示用户标识","write":["src/ui"],"context":"复用已有布局","interfaces":["profile"],"accept":"验证正常和空态"}]}
```
引用同一份契约，包含字段、类型、单位、兼容性和错误语义。跨任务接口必须明确唯一负责人，变更时先暂停受影响任务，升版并通知所有消费者。工具检查同批显式路径相交，主控另查符号链接、已运行任务和共享生成文件。冲突改为串行或使用独立工作树隔离后再集成。`prepare` 输出的任务文件路径逐一通过 `--spec-file` 传给 Orca `worker-start`（通过文件传递，无命令行长度限制）。上下文仅给必要文件、约束、依赖结果和验收方法，参谋与审查 `write` 为空。审查的 `context` 包含完整待审差异的定位方法、基线和必测清单。此工具不强制文件系统权限。

### 留存与恢复

每次派发前后、收到回报、集成、复审和等待前执行 `checkpoint`。示例：
```json
{"stage":"开发中","next":"等待 api 回报","orca_run":"实际编号","workers":[{"task":"实际 Task ID","dispatch":"实际 Dispatch ID","agent":"实际Agent","model":"实际型号","workspace":"路径","state":"running","repairs":0}]}
```
保留当前全量映射、契约版本、工作树、基线、已完成项和待解决问题。恢复时先运行 `ledger.py show "$RUN_ID"`，再按当前版本 Orca 官方 `orchestration` 指南核对 `run-current`、`worker-list` 和 `worker-show`，以 Orca 实际状态为准。无响应不等于失败，按回执 `next` 和回调处理，禁止反复轮询。未知状态先查明，禁止重复派发。服务中断、限流或额度报错时保留部分改动，核实最新尝试已结束，按 Orca 官方 `orchestration` 技能的 `references/recovery-and-cleanup.md` 处理，在本轮内改派其次可用模型继续推进。冲突先保护用户改动再由主控协调，不得自行 reset、强停或清空工作区。

### 独立测试审查

拆解阶段把每个验收条件映射到可验证行为。集成后主控先 `checkpoint` 固定 `gate`，再派发全新独立审查会话。`revision` 标识审查的确切成果：纯文本用固定消息 ID 或正文摘要，文档用版本号或文件摘要，代码任务使用实际提交号（存在未提交改动时还要包含待审文件内容摘要，覆盖新增文件）。主控在审查前后复核版本，任何成果变化都要更新 `gate` 并复审。`developers` 和 `reviewer` 使用真实唯一会话 ID，包含参与实现、集成修改和返修的所有人员。
```json
{"stage":"审查","next":"独立复核","gate":{"kind":"general","revision":"实际版本","developers":["执行会话ID"],"required":["成果审查","需求验收","关键结论复核"]}}
```
- 通用任务显式填 `kind` 为 `general`，核心项为`成果审查`和`需求验收`。`developers` 字段表示所有产出者。按需求追加具体验收项，不能用一句总评代替。低风险核对关键要求，中风险增加交叉核查，高风险独立复现关键结论并检查失败后果。只要求适用于当前任务的证据。
- 研究核实来源、时效及引文是否支持结论。写作与翻译对照原意、事实、受众和格式。分析复算指标并核实数据口径。规划核查约束、资源和可行性。创意与设计按用户要求检查表现和交付规格。其他领域由主控按目标定义可观察标准。
- 软件任务用 `kind` 为 `code`（旧记录未填时沿用），核心项为`代码审查`和`验收测试`。独立检查差异、边界、错误处理、质量和回归，按风险执行适用的构建、测试和实测。混合任务用 `general` 并追加各部分必测项，包括涉及软件时的`代码审查`及`验收测试`。不得修改成果或弱化标准。
- 主控以实际回报执行 `review`。`checks` 的键必须覆盖 `required`，状态为 `pass`、`fail` 或 `blocked`。`evidence` 记录命令或操作、预期、实际、退出码或证据位置。以下为未完成示例：
```json
{"revision":"实际版本","reviewer":"审查会话ID","checks":{"成果审查":{"status":"pass","evidence":"列出实际检查范围和结论"},"需求验收":{"status":"blocked","evidence":"缺少原始材料"}},"findings":[]}
```
- `findings` 每项含 `severity` 和 `detail`，写明文件位置、复现步骤、影响、建议及责任任务。`P0` 严重数据或安全风险，`P1` 核心行为错误或违反验收，均阻断。`P2` 非关键改进，`P3` 建议，随报告披露。任何必测失败均不通过。缺项、无证据、环境阻塞为未验证，不能进入通过状态。格式错误或版本不符退回补报。工具只检查结构，主控必须核实证据真实性。
- 修复时保留原失败用例，复跑该用例、相关回归和新版必测项，沿用两轮上限。环境阻塞不消耗返修轮次。通过后交给用户人工验收，列出实际证据、风险和验收步骤。

### 记录结果（可选事后留档）

独立审查结束后，可对有可靠归因的执行任务执行一次 `result` 以便日后复盘（不影响后续模型选择）。示例：
```json
{"revision":"实际版本","task":"逻辑任务ID","agent":"实际Agent","model":"实际型号","domain":"code","level":"high","outcome":"pass","seconds":null,"repairs":1}
```
`pass` 指通过独立审查，`fail` 指确认由实现导致的最终失败。耗时为含返修实际工作秒数，未知填 `null`。按逻辑任务去重，跨模型接力无法归因、未验证、环境故障、取消、未完成均只记 `checkpoint`。需要查看历史复盘统计时可运行 `ledger.py stats`。
