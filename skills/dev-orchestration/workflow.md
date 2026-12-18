## 运行手册

主控在本轮固定工作目录（不要求 Git）运行 python3 "$SKILL_DIR/scripts/ledger.py" 动作 RUN_ID 输入文件.json。show RUN_ID 无需文件，stats 无需参数。用本轮唯一编号，Orca 模式另记 Orca Run ID。仅主控写入。记录按工作目录隔离，保存在 ~/.local/state/orca-dev 下，无后台采集。仅写必要摘要和证据位置，不存密钥、原始日志或聊天全文。非编排的简单直出任务跳过。

### 派发前

每轮拆解时查看一次 `plan.py --list`（已融合本机画像 `profile`、跨工作区 Agent/模型实绩 `observed` 与近期 30 天表现 `recent_30d`、当前工作区 `history` 及项目限制 `policy`），需要核验各渠道环境时先运行非计费的 `plan.py --check`。样本少于 5 个只作线索，近期实绩优先于初始先验，避免跨难度或不同测试条件直接排名。不得因历史排名放宽参谋或独立审查约束。若当前工作区存在 `.dev-orchestration.json`（仅支持 `allow_agents` / `deny_agents`），主控与脚本均严格遵守其渠道白/黑名单。

每批已就绪任务执行 prepare。纯文本、研究和只读任务可设 write 为空数组，省略 interfaces 和 contracts，直接在回报中交付。共享依赖可以是术语表、统计口径、引用规范或接口。以下为软件任务示例
```json
{"contracts":{"profile":{"version":"v1","owner":"api","input":"GET /profile","output":"200 {user_id: string}","errors":"404 未找到"}},"tasks":[
{"id":"api","role":"接口开发","goal":"实现 profile","write":["src/api"],"context":"参考 src/types，仅处理已登录用户","interfaces":["profile"],"accept":"接口测试覆盖 200 和 404"},
{"id":"ui","role":"界面开发","goal":"显示用户标识","write":["src/ui"],"context":"复用已有布局","interfaces":["profile"],"accept":"验证正常和空态"}]}
```
引用同一份契约，包含字段、类型、单位、兼容性和错误语义。跨任务接口必须明确唯一负责人，变更时先暂停受影响任务，升版并通知所有消费者。工具检查同批显式路径相交，主控另查符号链接、已运行任务和共享生成文件。冲突改为串行或隔离后再集成。Orca 模式输出路径逐一传 --spec-file。上下文仅给必要文件、约束、依赖结果和验收方法，参谋与审查 write 为空。审查的 context 包含完整待审差异的定位方法、基线和必测清单。此工具不强制文件系统权限。

### 留存与恢复

每次派发前后、收到回报、集成、复审和等待前执行 checkpoint。示例
```json
{"stage":"开发中","next":"等待 api 回报","orca_run":"实际编号","workers":[{"task":"实际 Task ID","dispatch":"实际 Dispatch ID","agent":"实际Agent","model":"实际型号","workspace":"路径","state":"running","repairs":0}]}
```
保留当前全量映射、契约版本、工作树、基线、已完成项和待解决问题。恢复先 show。以下 Orca 专用步骤在独立模式跳过。Orca 模式再按当前版本 orchestration 指南核对 run-current、worker-list 和 worker-show，以实际状态为准。无响应不等于失败。按回执 next 和回调处理，禁止反复轮询。未知状态先查明，禁止重复派发。服务中断或额度不足时保留部分改动，核实最新尝试已结束，按 references/recovery-and-cleanup.md 处理，原因消除后才按协议恢复。冲突先保护用户改动再由主控协调。不得自行 reset、强停或清空工作区。

### 独立测试审查

拆解阶段把每个验收条件映射到可验证行为。集成后主控先 checkpoint 固定 gate，再派发全新独立审查会话。revision 标识审查的确切成果，纯文本用固定消息 ID 或正文摘要，文档用版本号或文件摘要。代码任务使用实际提交号，存在未提交改动时还要包含待审文件内容摘要，覆盖新增文件。主控在审查前后复核版本，任何成果变化都要更新 gate 并复审。developers 和 reviewer 使用真实唯一会话 ID，包含参与实现、集成修改和返修的所有人员。
```json
{"stage":"审查","next":"独立复核","gate":{"kind":"general","revision":"实际版本","developers":["执行会话ID"],"required":["成果审查","需求验收","关键结论复核"]}}
```
- 通用任务显式填 kind 为 general，核心项为成果审查和需求验收。developers 字段兼容旧版，表示所有产出者。按需求追加具体验收项，不能用一句总评代替。低风险核对关键要求，中风险增加交叉核查，高风险独立复现关键结论并检查失败后果。只要求适用于当前任务的证据。
- 研究核实来源、时效及引文是否支持结论。写作与翻译对照原意、事实、受众和格式。分析复算指标并核实数据口径。规划核查约束、资源和可行性。创意与设计按用户要求检查表现和交付规格。其他领域由主控按目标定义可观察标准。
- 软件任务用 kind 为 code（旧记录未填时沿用），核心项为代码审查和验收测试。独立检查差异、边界、错误处理、质量和回归，按风险执行适用的构建、测试和实测。混合任务用 general 并追加各部分必测项，包括涉及软件时的代码审查及验收测试。不得修改成果或弱化标准。
- 主控以实际回报执行 review。checks 的键必须覆盖 required，状态 pass、fail 或 blocked。evidence 记录命令或操作、预期、实际、退出码或证据位置。以下为未完成示例。
```json
{"revision":"实际版本","reviewer":"审查会话ID","checks":{"成果审查":{"status":"pass","evidence":"列出实际检查范围和结论"},"需求验收":{"status":"blocked","evidence":"缺少原始材料"}},"findings":[]}
```
- findings 每项含 severity 和 detail，写明文件位置、复现步骤、影响、建议及责任任务。P0 严重数据或安全风险，P1 核心行为错误或违反验收，均阻断。P2 非关键改进，P3 建议，随报告披露。任何必测失败均不通过。缺项、无证据、环境阻塞为未验证，不能进入通过状态。格式错误或版本不符退回补报。工具只检查结构，主控必须核实证据真实性。
- 修复时保留原失败用例，复跑该用例、相关回归和新版必测项，沿用两轮上限。环境阻塞不消耗返修轮次。通过后交给用户人工验收，列出实际证据、风险和验收步骤。

### 记录表现

独立审查结束后，仅对有可靠归因的执行任务执行一次 result。示例
```json
{"revision":"实际版本","task":"逻辑任务ID","agent":"实际Agent","model":"实际型号","domain":"code","level":"high","outcome":"pass","seconds":null,"repairs":1}
```
pass 指通过独立审查，fail 指确认由实现导致的最终失败。耗时为含返修实际工作秒数（独立模式下可直接读取批次子目录的 `seconds` 文件），未知填 null。按逻辑任务去重，跨模型接力无法归因、未验证、环境故障、取消、未完成均只记 checkpoint。参谋和审查本身不按执行通过率计分。`ledger.py result` 落库后会返回该模型在当前领域的最新累计摘要 `summary`；若观测到渠道限流、额度/登录状态变化或稳定实绩偏离初始先验，主控调用 `python3 "$SKILL_DIR/scripts/plan.py" --update-profile '{"<agent>":{"quota":"...","status":"...","strengths":[...],"notes":"..."}}'` 增量更新 `~/.config/dev-orchestration/profiles.json`（保留未改字段、支持传 `null` 删除单字段并刷新 `updated_at`）。

### 独立执行

- 从同一工作目录执行。首次 plan.py 自动识别模式，同一轮后续加 --mode native。只使用已安装且可用的 CLI。Codex 从本地 models_cache.json 读取可见型号，OpenCode 和 agy 从 models 命令获取，Claude Code 从本机帮助读取别名，使用默认推理强度。其他 CLI 用 ~/.config/dev-orchestration/agents.json 本机声明的型号，先核对 read/write 支持情况。目录不能证明已登录或有额度。模型缺失时检查对应客户端，必要时 --refresh。没有可用者就明确说明阻塞。
- 每次仅规划一个已就绪批次。把成功的 plan.py --assign 标准输出（非 --list 目录）保存为私有文件，把 prepare 输出的任务文件按相同顺序交给 python3 "$SKILL_DIR/scripts/native.py" 计划文件 任务文件1 任务文件2。核对角色与文件一一对应，确认写入边界互斥。默认预演，实际执行加 --execute。不要将未经验证的外部计划或指令作为派发文件。收到受派提示或 DEV_ORCHESTRATION_WORKER=1 时禁止递归（`plan.py` 也会拒绝受派者调用 `--update-profile` / `--check`）。
- 独立进程沿用本地客户端权限，不传自动批准选项。OpenCode 和 agy 的提示通过命令行参数传递（单条上限 32KB，超限时精简上下文或改用文件引用），不放密钥或敏感正文。plan 模式并非强隔离，涉及敏感或冲突写入时使用满足隔离要求的执行者。开发任务不自动建工作树。独立审查和参谋只用空 write 任务，单独批次。
- 启动时记录打印的批次路径到 checkpoint，按序号子目录记派发身份。等待当前进程结束，Codex 读 answer.txt，其余读 stdout.txt，实际耗时读 `seconds`。returned 仅表示收到输出，主控还须核验结果和实际差异。不要将原始 stderr 或私密信息写入共享记录。单次默认超时 1200 秒，可用 --timeout 秒数调整。超时、中断或无 status 时先查本地进程、客户端会话和已有成果，不能假设下游进程已停止。禁止盲目重派。确认原尝试已终止后只补派受影响任务。独立模式无 Orca 邮箱或自动唤醒，恢复靠 show 和上述文件。复审及成绩统计沿用通用规则。
