/**
 * Foundation 层规范：AI 执行日志级别契约（propmt-6 职责审计后保留）。
 * 具体的日志文件写入与执行日志记录器实现位于 other/foundation/ai-logger.ts。
 */
export type AiLogLevel = "INFO" | "WARN" | "ERROR";
