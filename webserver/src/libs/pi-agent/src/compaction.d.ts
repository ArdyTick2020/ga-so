import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { type Model } from "@earendil-works/pi-ai";
import { type CacheBreakReason } from "./cache-layers.ts";
/** 流式调用的内联签名（与 provider.streamSimple 对齐，避免依赖未导出的 StreamFn 类型） */
type StreamFn = (...args: any[]) => any;
/**
 * 上下文压缩 / 防注意力漂移裁剪：
 *
 * 1) 多语言精准 token 估算：CJK 字符按 ~1.45 token/字计，避免中文会话高估可用窗口导致爆窗；
 * 2) 严格保持轮次与 toolCall/toolResult 配对完整：绝不把当前活跃 user 提问裁掉，绝不留下孤立 toolResult；
 * 3) 双锚点锁定目标：[初始任务目标] + [当前聚焦目标] + [已检视与变更文件账本]，长程多轮压缩不偏离主题；
 * 4) 增量滚动摘要缓存：每当 head 增长时增量合入旧摘要并持续注入视图前缀，修复单次 summaryFolded 后丢失摘要的缺陷。
 */
export interface CompactionOptions {
    /** 软阈值：达到窗口该比例触发虚拟裁剪/增量摘要，默认 0.70 */
    thresholdRatio?: number;
    /** 激进阈值：默认 0.76 */
    aggressiveRatio?: number;
    /** 强制摘要阈值：默认 0.78 */
    forceSummaryRatio?: number;
    /** 裁剪时最少希望保留的近期消息条数 */
    retainRecent?: number;
    /** 头部至少要有这么多条才值得裁剪 */
    minHeadToCompact?: number;
    /** 单条工具结果字符上限，超出保留头尾收缩 */
    maxToolResultChars?: number;
}
export interface ViewBreakInfo {
    breakReason: CacheBreakReason;
    prunedMessages: number;
    ratio: number;
}
interface CompactionDeps {
    getModel?: () => Model<any>;
    model?: Model<any>;
    streamFn: StreamFn;
    getContextWindow?: () => number;
    contextWindow?: number;
    cwd?: string;
    onView?: (info: ViewBreakInfo) => void;
    /** 每次裁剪后回调当前保留尾部的活跃文件集合，便于 ReadCache 同步切片去重状态 */
    onKeepTailFiles?: (keptFiles: Set<string>) => void;
}
export interface CompactionController {
    (messages: AgentMessage[], signal?: AbortSignal): Promise<AgentMessage[]>;
    reset?: () => void;
}
/** 估算文本 token：中文/全角约 1.45 token/字，英文与符号约 0.3 token/字 */
export declare function estimateTextTokens(text: string): number;
/** 估算单条消息 token */
export declare function estimateMessageTokens(m: AgentMessage): number;
/** 估算整组非 system 消息 token */
export declare function estimateTokens(messages: AgentMessage[]): number;
/**
 * 生成挂到 Agent.transformContext 上的上下文钩子。
 * 每轮请求前估算 token：保目标锚点、保活跃轮、增量更新滚动摘要并持续注入前缀。
 */
export declare function createCompactionTransform(deps: CompactionDeps, opts?: CompactionOptions): CompactionController;
export {};
