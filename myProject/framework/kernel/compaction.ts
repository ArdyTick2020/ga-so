/**
 * Kernel 层规范：上下文压缩契约（propmt-6 职责审计后保留，spec §5）。
 * token 估算、裁剪选择、滚动摘要与压缩变换实现位于 other/kernel/compaction.ts。
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { CacheBreakReason } from "./cache-layers.ts";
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

export interface CompactionController {
	(messages: AgentMessage[], signal?: AbortSignal): Promise<AgentMessage[]>;
	reset?: () => void;
}
