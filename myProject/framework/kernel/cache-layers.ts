/**
 * Kernel 层规范：缓存分层契约（propmt-6 职责审计后保留，spec §5）。
 * 前缀指纹、前缀追踪器、缓存记账与系统段拆分实现位于 other/kernel/cache-layers.ts。
 */
export type CacheBreakReason =
	| "fresh" // 首轮冷启动，无前缀可命中
	| "prefix-rebuild" // system 或工具集变化，前缀重建
	| "virtual-prune" // 虚拟裁剪使前缀前移
	| "summary-fold" // 摘要折叠，主动断一次前缀
	| "new-session"; // 新会话 / 回滚后重建

export interface TurnCacheRecord {
	inputTokens: number;
	cacheRead: number;
	cacheWrite: number;
	breakReason: CacheBreakReason;
	/** 本轮虚拟裁剪/折叠被挡在请求外的历史消息条数 */
	prunedMessages: number;
}
