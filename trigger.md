## 共享技能调用方式

- 仅在用户当次点名 dev-orchestration 或明确要求多智能体编排、四角色编排时加载 dev-orchestration，不按复杂度自行启用或推荐。
- 收到 Task / Dispatch、DEV_ORCHESTRATION_WORKER=1 或作为受派执行者时只完成本任务，禁止递归组队。
