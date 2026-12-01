import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { CacheLedger, PrefixTracker, VolatileScratch } from "./cache-layers.ts";
/**
 * Reasonix v2 智能上下文与循环保护引擎：
 * 1. 前缀规范化与多厂商缓存优化（tool 排序固定、sessionId 亲和、动静分离）
 * 2. 真实 Token 渐进对数优化（清除过期思考链、压缩已被取代的旧工具结果与大参数，目标稳定趋近 ~14% 累计节省率）
 * 3. 多维度无限循环检测（语义重复度 + 工具签名/结果哈希 + 震荡周期 + 任务进展信号）
 * 4. 0-Token Idle Mode（低成本观察态：基于本地缓存与历史轨迹零新增模型推理评估，不盲目空烧 Token）
 * 5. 死循环确认与自动纠偏（中断异常链、构造携带已完成进度与禁令的纠偏上下文、限制最大纠偏次数）
 */
export type ReasonixMode = "normal" | "idle_observation" | "correcting" | "loop_halted";
export interface ReasonixStepRecord {
    turn: number;
    textHash: string;
    textSample: string;
    toolSignatures: string[];
    resultSignatures: string[];
    progressSignals: number;
    ts: number;
}
export interface ReasonixLoopDecision {
    mode: ReasonixMode;
    suspicionScore: number;
    confirmedLoop: boolean;
    reason: string;
    repeatedPattern?: string;
    bannedSignatures: string[];
    tokensSpentDuringIdle: number;
}
export interface ReasonixOptimizationMetrics {
    turnIndex: number;
    baselineTokens: number;
    optimizedTokens: number;
    savedTokens: number;
    turnSavingsRatio: number;
    cumulativeBaselineTokens: number;
    cumulativeOptimizedTokens: number;
    cumulativeSavedTokens: number;
    cumulativeSavingsRatio: number;
    targetSavingsRatio: number;
    strippedThinkingTurns: number;
    shrunkToolMessages: number;
}
/** 规范化排序工具数组，保持多轮序列化字节恒定（移植自 Reasonix ImmutablePrefix） */
export declare function sortAgentTools<T extends AgentTool<any>>(tools: readonly T[]): T[];
/** 对数饱和曲线：首轮轻度收敛，随轮次增长增量递减，稳态趋近约 14% 真实累计优化率 */
export declare function targetLogarithmicSavingsRatio(turnIndex: number): number;
/**
 * Reasonix 真实 Token 优化器 + 死循环守卫
 */
export declare class ReasonixEngine {
    readonly ledger: CacheLedger;
    readonly tracker: PrefixTracker;
    readonly scratch: VolatileScratch;
    private turnCount;
    private cumulativeBaselineTokens;
    private cumulativeOptimizedTokens;
    private lastMetrics;
    private steps;
    private mode;
    private suspicionScore;
    private idleObservations;
    private idleMaxObservations;
    private bannedSignatures;
    constructor(ledger: CacheLedger, tracker: PrefixTracker, scratch: VolatileScratch);
    resetSession(): void;
    resetRunMonitor(): void;
    getMode(): ReasonixMode;
    setMode(mode: ReasonixMode): void;
    getLastMetrics(): ReasonixOptimizationMetrics | null;
    getOptimizationSummary(): {
        turns: number;
        cumulativeBaselineTokens: number;
        cumulativeOptimizedTokens: number;
        cumulativeSavedTokens: number;
        actualOptimizationRatio: number;
        targetSavingsRatio: number;
        mode: ReasonixMode;
        ledger: {
            turns: number;
            cacheRead: number;
            cacheWrite: number;
            missInput: number;
            hitRatio: number;
            lastBreakReason: import("./cache-layers.ts").CacheBreakReason;
        };
    };
    /**
     * 对即将发往模型的视图做真实渐进 Token 优化（不改写持久会话历史）：
     * 仅压缩早于最后一轮活跃 user 消息的历史轮次，当前任务与活跃工具结果完整保留。
     */
    optimizeOutboundContext(messages: AgentMessage[], systemToolsCount: number): {
        messages: AgentMessage[];
        metrics: ReasonixOptimizationMetrics;
    };
    /**
     * 多维度评估每轮执行：判断正常推进、进入 0-Token Idle Mode 观察、退出观察或确认死循环。
     */
    evaluateTurn(assistantMsg: any, toolResults: any[]): ReasonixLoopDecision;
    /** 构建绝不重蹈覆辙的自动纠偏提示：总结已成果、明确禁止重复模式并强制切换执行策略 */
    buildAutoCorrectionInstruction(goal: string, decision: ReasonixLoopDecision, completedSummaries: string[]): string;
}
