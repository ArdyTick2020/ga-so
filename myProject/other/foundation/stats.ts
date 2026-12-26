import * as fs from "node:fs";
import * as path from "node:path";
import type { CacheBreakReason } from "../../framework/kernel/cache-layers.ts";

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
export class StatsLogger {
	private readonly file: string;

	constructor(dir: string) {
		fs.mkdirSync(dir, { recursive: true });
		this.file = path.join(dir, "usage.jsonl");
	}

	record(rec: UsageRecord): void {
		fs.appendFileSync(this.file, JSON.stringify(rec) + "\n", "utf8");
	}

	read(): UsageRecord[] {
		if (!fs.existsSync(this.file)) return [];
		return fs
			.readFileSync(this.file, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l) as UsageRecord);
	}

	summary() {
		const rows = this.read();
		const total = rows.reduce(
			(acc, r) => ({
				input: acc.input + (r.inputTokens || 0),
				output: acc.output + (r.outputTokens || 0),
				tools: acc.tools + r.tools.length,
				turns: acc.turns + 1,
				errors: acc.errors + (r.error ? 1 : 0),
				durationMs: acc.durationMs + r.durationMs,
				cacheRead: acc.cacheRead + (r.cacheRead || 0),
				cacheWrite: acc.cacheWrite + (r.cacheWrite || 0),
				pruned: acc.pruned + (r.prunedMessages || 0),
			}),
			{ input: 0, output: 0, tools: 0, turns: 0, errors: 0, durationMs: 0, cacheRead: 0, cacheWrite: 0, pruned: 0 },
		);
		// 命中率 = 缓存命中 /（命中 + 未命中输入）；无样本为 0
		const missInput = Math.max(0, total.input - total.cacheRead);
		const hitDenom = total.cacheRead + missInput;
		const hitRatio = hitDenom > 0 ? Number((total.cacheRead / hitDenom).toFixed(4)) : 0;
		const lastReason = [...rows].reverse().find((r) => r.breakReason)?.breakReason ?? "fresh";
		return { ...total, cacheHitRatio: hitRatio, lastBreakReason: lastReason, file: this.file };
	}
}
