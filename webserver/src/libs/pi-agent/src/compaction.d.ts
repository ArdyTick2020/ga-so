import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { type Model } from "@earendil-works/pi-ai";
import { type CacheBreakReason } from "./cache-layers.ts";
/** 流式调用的内联签名（与 provider.streamSimple 对齐，避免依赖未导出的 StreamFn 类型） */
type StreamFn = (...args: any[]) => any;
/**
 * 上下文压缩 / 裁剪（移植自 Reasonix v1 蓝本，见 vendor/reasonix/reference）：
 *
 *  - 软阈值：虚拟裁剪——只裁剪「发给模型的视图」，真实历史日志保持 append-only 全量，不删不改序；
 *  - 硬阈值：在虚拟裁剪基础上生成摘要，摘要作为视图前缀追加，不替换历史 head；
 *  - 同模型 thinking 块整条保留（裁剪按消息整条切，不剥离块内 reasoning）；
 *  - 工具结果超长时按字符收缩，避免单条爆窗。
 *
 * 框架约束：transformContext 的返回值只影响本次请求视图，不回写 agent.state.messages，
 * 因此 /api/rewind、序列化、持久化读到的仍是完整追加日志。
 */
export interface CompactionOptions {
    /** 软阈值：达到窗口该比例触发虚拟裁剪，默认 0.75 */
    thresholdRatio?: number;
    /** 激进阈值：超过则尾部预算收紧，默认 0.78 */
    aggressiveRatio?: number;
    /** 强制摘要阈值：超过则生成摘要，默认 0.80 */
    forceSummaryRatio?: number;
    /** 裁剪时保留最近多少条消息 */
    retainRecent?: number;
    /** 头部至少要有这么多条才值得裁剪 */
    minHeadToCompact?: number;
    /** 单条工具结果字符上限，超出收缩 */
    maxToolResultChars?: number;
}
/** 裁剪/折叠视图回调：把本轮断裂原因与裁剪条数交给上层记账（CacheLedger） */
export interface ViewBreakInfo {
    breakReason: CacheBreakReason;
    prunedMessages: number;
    ratio: number;
    /** 本次压缩耗时（含摘要模型调用） */
    durationMs: number;
}
/** deps 同时兼容迟绑定 getter（factory 运行时切模型）与静态值（测试直接注入） */
interface CompactionDeps {
    getModel?: () => Model<any>;
    model?: Model<any>;
    streamFn: StreamFn;
    getContextWindow?: () => number;
    contextWindow?: number;
    onView?: (info: ViewBreakInfo) => void;
}
/** 单段文本的 token 估算；纯按 char/4 会严重低估中文，导致压缩阈值永远触发不了 */
export declare function estimateTextTokens(text: string): number;
/** 粗略 token 估算：工具参数/结果一并计入 */
export declare function estimateTokens(messages: AgentMessage[]): number;
/**
 * 归一化消息序列，保证任何视图都能被 OpenAI 兼容接口接受：
 * - 丢弃没有对应 toolCall 的孤儿工具结果；
 * - 为没有结果的 toolCall 补一条失败占位结果；
 * - 丢弃既无文本也无 toolCall 的空助手消息。
 * 裁剪、中断、删消息都可能切断调用链，这是最后一道防线。
 */
export declare function sanitizeMessages(messages: AgentMessage[]): AgentMessage[];
/**
 * 生成挂到 Agent.transformContext 上的上下文钩子。
 * 每轮请求前估算 token：软阈值虚拟裁剪，硬阈值追加摘要；真实日志不改写。
 */
export declare function createCompactionTransform(deps: CompactionDeps, opts?: CompactionOptions): (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
export {};
