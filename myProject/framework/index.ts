/**
 * mini-pi Framework 层 —— 抽象规范公共导出（propmt-6 职责审计后重写）。
 *
 * 本文件只导出与具体实现解耦的接口 / 类型 / 配置规范；
 * 具体实现（Provider、模型调用、MCP 连接、压缩算法、缓存、持久化、
 * HTTP 服务、工具执行、沙箱拦截、组装根等）位于项目根 other/ 镜像目录，
 * 映射清单见 FRAMEWORK-RESPONSIBILITY-AUDIT.md §11.2。
 */
// Foundation —— 基础规范
export type { AiLogLevel } from "./foundation/ai-logger.ts";
export type { RetryOptions } from "./foundation/retry.ts";
// Kernel —— 核心机制规范
export type { Mode } from "./kernel/modes.ts";
export type { McpServerConfig } from "./kernel/mcp.ts";
export type { CacheBreakReason, TurnCacheRecord } from "./kernel/cache-layers.ts";
export type { CompactionController, CompactionOptions, ViewBreakInfo } from "./kernel/compaction.ts";
export {
	PROMPT_PLACEHOLDERS,
	type PromptPlaceholderSpec,
	type PromptTemplateConfig,
	type ExternalFileAttachment,
	type ExternalSelectionAttachment,
	type ExternalDependenciesInput,
} from "./kernel/prompt-template.ts";
export type { ReasonixLoopDecision, ReasonixMode, ReasonixOptimizationMetrics, ReasonixStepRecord } from "./kernel/reasonix.ts";
export type { ContinuationAnalysis, TaskCheckpoint, TaskStatus, TaskStepRecord } from "./kernel/task-checkpoint.ts";
