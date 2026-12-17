## 共享技能调用方式

- dev-orchestration、orca-cli 和 orchestration 均不进入模型的自动技能列表，模型不得自行判断或推荐启用；仅在用户当次明确要求使用时才显式加载并按其规则执行。
- 收到 Task / Dispatch、DEV_ORCHESTRATION_WORKER=1 或作为受派执行者时只完成本任务，禁止递归组队。
