/**
 * framework 统一出口：四层公开接口与实现。
 * Access → Orchestration → Kernel → Foundation
 * 外部（含后续工具）统一从此入口按抽象调用框架能力。
 */

// Foundation —— 基础层
export type { AiLogLevel } from "./foundation/ai-logger.ts";
export { AiExecutionLogger, redactText, sanitizeLogValue } from "./foundation/ai-logger.ts";
export { ReadCache } from "./foundation/cache.ts";
export type { CustomModelEntry } from "./foundation/custom-models.ts";
export {
	CUSTOM_PROVIDER_PREFIX,
	buildCustomProvider,
	customProviderId,
	ensureCustomConfigIds,
	generateCustomConfigId,
	isDuplicateCustomModelConfig,
	loadCustomModels,
	saveCustomModels,
	syncCustomProviders
} from "./foundation/custom-models.ts";
export type { Truncated } from "./foundation/fs-utils.ts";
export { MAX_BYTES, MAX_LINES, assertExists, isBinary, resolvePath, truncate } from "./foundation/fs-utils.ts";
export { SessionStore } from "./foundation/persistence.ts";
export type { RetryOptions } from "./foundation/retry.ts";
export { isRetryableError, withRetry } from "./foundation/retry.ts";
export type { UsageRecord } from "./foundation/stats.ts";
export { StatsLogger } from "./foundation/stats.ts";
export { TrustStore } from "./foundation/trust.ts";

// Kernel —— 内核层
export type { CacheBreakReason, TurnCacheRecord } from "./kernel/cache-layers.ts";
export { CacheLedger, PrefixTracker, VolatileScratch, prefixFingerprint, splitSystem } from "./kernel/cache-layers.ts";
export type { CompactionController, CompactionOptions, ViewBreakInfo } from "./kernel/compaction.ts";
export { createCompactionTransform, estimateMessageTokens, estimateTextTokens, estimateTokens } from "./kernel/compaction.ts";
export type { McpServerConfig } from "./kernel/mcp.ts";
export { McpClient, connectMcpServers } from "./kernel/mcp.ts";
export type { Mode } from "./kernel/modes.ts";
export { MODES, filterToolsByMode } from "./kernel/modes.ts";
export type {
	ExternalDependenciesInput,
	ExternalFileAttachment,
	ExternalSelectionAttachment,
	PromptPlaceholderSpec,
	PromptTemplateConfig
} from "./kernel/prompt-template.ts";
export { DEFAULT_PROMPT_TEMPLATE, PROMPT_PLACEHOLDERS, PromptTemplateManager } from "./kernel/prompt-template.ts";
export type { ReasonixLoopDecision, ReasonixMode, ReasonixOptimizationMetrics, ReasonixStepRecord } from "./kernel/reasonix.ts";
export { ReasonixEngine, sortAgentTools, targetLogarithmicSavingsRatio } from "./kernel/reasonix.ts";
export { assertCommandInside, assertInside, guardToolsSandbox, isInside } from "./kernel/sandbox.ts";
export type { ContinuationAnalysis, TaskCheckpoint, TaskStatus, TaskStepRecord } from "./kernel/task-checkpoint.ts";
export { TaskCheckpointStore, isContinuationInstruction } from "./kernel/task-checkpoint.ts";
export type { ToolRunnerOptions } from "./kernel/tool-runner.ts";
export { wrapTool } from "./kernel/tool-runner.ts";
export type { BashDetails, BashParams } from "./kernel/tools/bash.ts";
export { createBashTool } from "./kernel/tools/bash.ts";
export type { EditParams } from "./kernel/tools/edit.ts";
export { createEditTool } from "./kernel/tools/edit.ts";
export type { GrepParams } from "./kernel/tools/grep.ts";
export { createGrepTool } from "./kernel/tools/grep.ts";
export { createCodingTools } from "./kernel/tools/index.ts";
export type { LsParams } from "./kernel/tools/ls.ts";
export { createLsTool } from "./kernel/tools/ls.ts";
export type { ReadParams, ReadToolOptions } from "./kernel/tools/read.ts";
export { createReadTool } from "./kernel/tools/read.ts";
export type { WriteParams } from "./kernel/tools/write.ts";
export { createWriteTool } from "./kernel/tools/write.ts";

// Orchestration —— 编排层
export type { ActivePromptRequestContext, MiniPiOptions, MiniPiRuntime } from "./orchestration/agent-factory.ts";
export { buildAgent } from "./orchestration/agent-factory.ts";

// Access —— 接入层
export type { AgentLifecycle, AgentLifecycleDeps } from "./access/agent-lifecycle.ts";
export { createAgentLifecycle } from "./access/agent-lifecycle.ts";
export type { AgentApiServer, AgentApiServerOptions } from "./access/api-server.ts";
export { createAgentApiServer } from "./access/api-server.ts";
