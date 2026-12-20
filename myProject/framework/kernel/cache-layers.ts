import { createHash } from "node:crypto";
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
export type CacheBreakReason =
	| "fresh" // 首轮冷启动，无前缀可命中
	| "prefix-rebuild" // system 或工具集变化，前缀重建
	| "virtual-prune" // 虚拟裁剪使前缀前移
	| "summary-fold" // 摘要折叠，主动断一次前缀
	| "new-session"; // 新会话 / 回滚后重建

function shortHash(value: unknown): string {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

/** 工具声明按名排序，避免宿主 locale 抖动重排序列化顺序造成缓存 churn */
function sortedToolFingerprint(tools: readonly AgentTool[]): unknown[] {
	return [...tools]
		.map((t) => ({ name: t.name, description: t.description ?? "", parameters: t.parameters ?? null }))
		.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** 计算冻结前缀指纹：system 文本 + 排序后的工具声明 */
export function prefixFingerprint(system: string, tools: readonly AgentTool[]): string {
	return shortHash({ system, tools: sortedToolFingerprint(tools) });
}

/** 跟踪跨轮前缀是否稳定；system/工具集变化时判定一次 prefix-rebuild */
export class PrefixTracker {
	private lastFingerprint: string | null = null;

	/**
	 * 比对当前前缀与上一轮。
	 * @returns 本轮断裂原因：首轮 fresh；指纹变化 prefix-rebuild；否则沿用 caller 给出的原因
	 */
	resolveBreakReason(system: string, tools: readonly AgentTool[], inherited: CacheBreakReason): CacheBreakReason {
		const fp = prefixFingerprint(system, tools);
		if (this.lastFingerprint === null) {
			this.lastFingerprint = fp;
			return "fresh";
		}
		if (this.lastFingerprint !== fp) {
			this.lastFingerprint = fp;
			return "prefix-rebuild";
		}
		return inherited;
	}

	/** 新会话 / 回滚：清掉指纹，下一轮按 fresh 记账 */
	reset(): void {
		this.lastFingerprint = null;
	}

	get fingerprint(): string | null {
		return this.lastFingerprint;
	}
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
export class CacheLedger {
	private cacheRead = 0;
	private cacheWrite = 0;
	private missInput = 0;
	private turns = 0;
	private lastReason: CacheBreakReason = "fresh";
	private lastPruned = 0;

	record(rec: TurnCacheRecord): void {
		this.turns += 1;
		this.cacheRead += rec.cacheRead;
		this.cacheWrite += rec.cacheWrite;
		// inputTokens 为总输入；未命中部分 ≈ 总输入 - 命中缓存部分（下限兜底为 0）
		this.missInput += Math.max(0, rec.inputTokens - rec.cacheRead);
		this.lastReason = rec.breakReason;
		this.lastPruned = rec.prunedMessages;
	}

	/** 本轮断裂原因（供 stats 落库） */
	get lastBreakReason(): CacheBreakReason {
		return this.lastReason;
	}

	get lastPrunedMessages(): number {
		return this.lastPruned;
	}

	/** 缓存命中率 0~1；无样本时为 0 */
	get hitRatio(): number {
		const denom = this.cacheRead + this.missInput;
		return denom > 0 ? this.cacheRead / denom : 0;
	}

	summary() {
		return {
			turns: this.turns,
			cacheRead: this.cacheRead,
			cacheWrite: this.cacheWrite,
			missInput: this.missInput,
			hitRatio: Number(this.hitRatio.toFixed(4)),
			lastBreakReason: this.lastReason,
		};
	}
}

/** 本轮草稿区：临时推理 / 计划 / 备注，本轮结束即丢弃，不写持久日志 */
export class VolatileScratch {
	reasoning: string | null = null;
	planState: Record<string, unknown> | null = null;
	notes: string[] = [];

	reset(): void {
		this.reasoning = null;
		this.planState = null;
		this.notes = [];
	}
}

/** 从消息序列里切出 system 前缀消息（通常为首条），其余为历史日志 */
export function splitSystem(messages: AgentMessage[]): { system: AgentMessage[]; log: AgentMessage[] } {
	const system: AgentMessage[] = [];
	const log: AgentMessage[] = [];
	for (const m of messages) {
		if (m.role === "system") system.push(m);
		else log.push(m);
	}
	return { system, log };
}
