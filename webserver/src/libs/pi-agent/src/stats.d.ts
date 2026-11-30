import type { CacheBreakReason } from "./cache-layers.ts";
export interface UsageRecord {
    ts: string;
    model: string;
    provider: string;
    mode: string;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    durationMs: number;
    tools: string[];
    error?: string;
    /** 命中前缀缓存的输入 token（平台回传，无则为 0） */
    cacheRead?: number;
    /** 写入缓存的输入 token */
    cacheWrite?: number;
    /** 本轮缓存断裂原因 */
    breakReason?: CacheBreakReason;
    /** 本轮虚拟裁剪/折叠挡在请求外的历史消息条数 */
    prunedMessages?: number;
}
/**
 * 本地用量统计（只落地本地 jsonl，不上报云端）。
 * 记录每轮对话的 token、耗时、调用工具、缓存命中与错误，可汇总查看。
 */
export declare class StatsLogger {
    private readonly file;
    constructor(dir: string);
    record(rec: UsageRecord): void;
    read(): UsageRecord[];
    summary(): {
        cacheHitRatio: number;
        lastBreakReason: CacheBreakReason;
        file: string;
        input: number;
        output: number;
        tools: number;
        turns: number;
        errors: number;
        durationMs: number;
        cacheRead: number;
        cacheWrite: number;
        pruned: number;
    };
}
