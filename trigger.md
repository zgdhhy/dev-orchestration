## Shared Skill Invocation

- Load `dev-orchestration` only when the user explicitly names `dev-orchestration` or requests multi-agent / four-role orchestration; never enable or recommend it automatically based on task complexity.
- When receiving a Task / Dispatch, running with `DEV_ORCHESTRATION_WORKER=1`, or acting as a dispatched worker, complete only the assigned task and never spawn sub-teams recursively.
