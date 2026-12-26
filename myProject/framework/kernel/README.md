# framework/kernel

经职责审计（`FRAMEWORK-RESPONSIBILITY-AUDIT.md`），本层只保留七份与具体执行
解耦的机制规范（接口 / 类型 / 配置契约）：

- `modes.ts` — `Mode` 交互模式契约
- `mcp.ts` — `McpServerConfig` MCP 连接配置契约
- `cache-layers.ts` — `CacheBreakReason` + `TurnCacheRecord` 缓存分层契约
- `compaction.ts` — `CompactionOptions` / `CompactionController` / `ViewBreakInfo` 压缩契约
- `prompt-template.ts` — 占位符规范、模板 / 附件 / 外部依赖输入契约（`PROMPT_PLACEHOLDERS` 等）
- `reasonix.ts` — `ReasonixMode` / `ReasonixStepRecord` / `ReasonixLoopDecision` / `ReasonixOptimizationMetrics`
- `task-checkpoint.ts` — `TaskStatus` / `TaskStepRecord` / `TaskCheckpoint` / `ContinuationAnalysis`

对应的引擎、算法、持久化、连接器与工具执行实现均已迁至 `other/kernel/`
（含 `tools/` 七工具群镜像目录、`sandbox.ts`、`tool-runner.ts`）。
