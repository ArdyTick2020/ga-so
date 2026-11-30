import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
/**
 * 缓存三层（移植自 Reasonix v1 TS 蓝本，见 vendor/reasonix/reference）：
 *
 *  - ImmutablePrefix  冻结前缀：system + 工具声明，会话内字节恒定，变更即一次缓存重建
 *  - AppendOnlyLog    追加日志：真实历史只在尾部追加；裁剪/折叠只作用于「发给模型的视图」，不改写历史
 *  - VolatileScratch  草稿区：本轮临时推理/计划，不落持久日志、不进前缀链
 *
 * 本模块只做状态与指纹/记账，不直接读写 agent.state.messages；视图裁剪在 compaction.ts 完成。
 */
/** 本轮缓存断裂原因（用于 stats 记账与命中率归因） */
export type CacheBreakReason = "fresh" | "prefix-rebuild" | "virtual-prune" | "summary-fold" | "new-session";
/** 计算冻结前缀指纹：system 文本 + 排序后的工具声明 */
export declare function prefixFingerprint(system: string, tools: readonly AgentTool[]): string;
/** 跟踪跨轮前缀是否稳定；system/工具集变化时判定一次 prefix-rebuild */
export declare class PrefixTracker {
    private lastFingerprint;
    /**
     * 比对当前前缀与上一轮。
     * @returns 本轮断裂原因：首轮 fresh；指纹变化 prefix-rebuild；否则沿用 caller 给出的原因
     */
    resolveBreakReason(system: string, tools: readonly AgentTool[], inherited: CacheBreakReason): CacheBreakReason;
    /** 新会话 / 回滚：清掉指纹，下一轮按 fresh 记账 */
    reset(): void;
    get fingerprint(): string | null;
}
/** 一轮请求的用量与裁剪记录 */
export interface TurnCacheRecord {
    inputTokens: number;
    cacheRead: number;
    cacheWrite: number;
    breakReason: CacheBreakReason;
    /** 本轮虚拟裁剪/折叠被挡在请求外的历史消息条数 */
    prunedMessages: number;
}
/** 累计缓存命中记账：命中率 = cacheRead / (cacheRead + 未命中输入) */
export declare class CacheLedger {
    private cacheRead;
    private cacheWrite;
    private missInput;
    private turns;
    private lastReason;
    private lastPruned;
    record(rec: TurnCacheRecord): void;
    /** 本轮断裂原因（供 stats 落库） */
    get lastBreakReason(): CacheBreakReason;
    get lastPrunedMessages(): number;
    /** 缓存命中率 0~1；无样本时为 0 */
    get hitRatio(): number;
    summary(): {
        turns: number;
        cacheRead: number;
        cacheWrite: number;
        missInput: number;
        hitRatio: number;
        lastBreakReason: CacheBreakReason;
    };
}
/** 本轮草稿区：临时推理 / 计划 / 备注，本轮结束即丢弃，不写持久日志 */
export declare class VolatileScratch {
    reasoning: string | null;
    planState: Record<string, unknown> | null;
    notes: string[];
    reset(): void;
}
/** 从消息序列里切出 system 前缀消息（通常为首条），其余为历史日志 */
export declare function splitSystem(messages: AgentMessage[]): {
    system: AgentMessage[];
    log: AgentMessage[];
};
