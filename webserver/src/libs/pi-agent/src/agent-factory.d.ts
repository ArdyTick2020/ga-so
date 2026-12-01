import { Agent } from "@earendil-works/pi-agent-core";
import { createModels } from "@earendil-works/pi-ai";
import { ReadCache } from "./cache.ts";
import { TrustStore } from "./trust.ts";
import { SessionStore } from "./persistence.ts";
import { StatsLogger } from "./stats.ts";
import { type McpServerConfig } from "./mcp.ts";
import { type Mode } from "./modes.ts";
import { CacheLedger, PrefixTracker, VolatileScratch } from "./cache-layers.ts";
import { AiExecutionLogger } from "./ai-logger.ts";
import { TaskCheckpointStore } from "./task-checkpoint.ts";
import { PromptTemplateManager, type ExternalDependenciesInput } from "./prompt-template.ts";
import { ReasonixEngine, type ReasonixLoopDecision, type ReasonixOptimizationMetrics } from "./reasonix.ts";
export interface MiniPiOptions {
    cwd: string;
    dataDir: string;
    /** demo 模式：脚本化假模型，不联网、不需要 key */
    demo?: boolean;
    modelId?: string;
    mode?: Mode;
    mcpServers?: McpServerConfig[];
    /** 信任确认回调（TUI 注入）；非交互默认放行 */
    confirm?: (msg: string) => Promise<boolean>;
    /** 沙箱根：设置后文件工具与 bash 只能操作该目录内的内容 */
    sandboxRoot?: string;
}
export interface ActivePromptRequestContext {
    requestId: string;
    rawUserInput: string;
    deps?: ExternalDependenciesInput;
    forceContinue?: boolean;
    extraRecoveryNote?: string;
    cachedAssembled?: string;
}
export interface MiniPiRuntime {
    agent: Agent;
    store: SessionStore;
    stats: StatsLogger;
    trust: TrustStore;
    cache: ReadCache;
    mode: Mode;
    mcpErrors: string[];
    /** 模型注册表：运行时按 providerId + model id 查找/切换模型 */
    models: ReturnType<typeof createModels>;
    providerId: string;
    /** 缓存命中记账账本 */
    ledger: CacheLedger;
    /** 前缀指纹跟踪：识别前缀重建导致的缓存断裂 */
    tracker: PrefixTracker;
    /** 本轮草稿区（临时推理/计划，不落持久日志） */
    scratch: VolatileScratch;
    /** AI 执行日志记录器 */
    aiLogger: AiExecutionLogger;
    /** 任务检查点与中断恢复管理器 */
    checkpointStore: TaskCheckpointStore;
    /** 动态 Prompt 模板与上下文检索器 */
    promptTemplates: PromptTemplateManager;
    /** Reasonix v2 真实 Token 优化与死循环守卫 */
    reasonix: ReasonixEngine;
    /** 为当前即将发出的一轮请求绑定瞬态模板上下文（绝不落盘） */
    setActivePromptContext: (ctx: ActivePromptRequestContext | null) => void;
    /** 获取最近一次 Reasonix 轮次判定结果 */
    getLastLoopDecision: () => ReasonixLoopDecision | null;
    /** 获取最近一次 Token 优化真实指标 */
    getLastOptimizationMetrics: () => ReasonixOptimizationMetrics | null;
    /** 重置压缩摘要与读缓存切片（在清空/撤回会话后调用） */
    resetCompaction: () => void;
}
/** 组装完整运行时：模型 + 六工具 + MCP + 缓存 + 信任闸门 + 超时 + 双层重试 + Reasonix + 模板 + 检查点 + 日志 */
export declare function buildAgent(opts: MiniPiOptions): Promise<MiniPiRuntime>;
