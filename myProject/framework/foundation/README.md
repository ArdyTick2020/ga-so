# framework/foundation

经职责审计（`FRAMEWORK-RESPONSIBILITY-AUDIT.md`），本层只保留两项与具体执行解耦的
规范定义：

- `retry.ts` — `RetryOptions` 重试策略配置规范（实现位于 `other/foundation/retry.ts`）
- `ai-logger.ts` — `AiLogLevel` 日志级别契约（实现位于 `other/foundation/ai-logger.ts`）

以下八类具体实现均已迁至 `other/foundation/`（镜像目录）：
AI 日志写入、结果缓存（ReadCache）、自定义模型注册、文件系统工具函数、
会话持久化、重试执行、用量统计、信任存储。
