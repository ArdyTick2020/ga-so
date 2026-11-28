import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { contentText, normalizeContext, type Model } from "@earendil-works/pi-ai";
import { splitSystem, type CacheBreakReason } from "./cache-layers.ts";

/** 流式调用的内联签名（与 provider.streamSimple 对齐，避免依赖未导出的 StreamFn 类型） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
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

/** 阈值常量（对齐 Reasonix context-manager） */
const HISTORY_FOLD_THRESHOLD = 0.75;
const HISTORY_FOLD_AGGRESSIVE_THRESHOLD = 0.78;
const FORCE_SUMMARY_THRESHOLD = 0.8;
const DEFAULT_MAX_TOOL_RESULT_CHARS = 6000;

const SUMMARY_SYSTEM = [
	"你是对话摘要助手。把给定的历史对话压缩成一段精炼摘要，保留：",
	"1) 已经确定的结论与决策；2) 涉及的文件路径、命令与关键代码；",
	"3) 待办事项与未完成的问题；4) 工具调用的关键结果。",
	"不要丢失文件名和路径，不要展开无关寒暄。用中文，条目化输出。",
].join("\n");

const SUMMARY_MARKER = "[上下文压缩]";

/** 裁剪/折叠视图回调：把本轮断裂原因与裁剪条数交给上层记账（CacheLedger） */
export interface ViewBreakInfo {
	breakReason: CacheBreakReason;
	prunedMessages: number;
	ratio: number;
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

/** 粗略 token 估算：文本按 4 字符 ≈ 1 token，工具参数/结果一并计入 */
export function estimateTokens(messages: AgentMessage[]): number {
	let chars = 0;
	for (const m of messages) {
		if (m.role === "system") continue;
		if (typeof m.content === "string") {
			chars += m.content.length;
			continue;
		}
		for (const block of (m.content ?? []) as any[]) {
			if (block.type === "text" || block.type === "thinking") chars += block.text?.length ?? 0;
			else if (block.type === "toolCall") chars += block.name.length + JSON.stringify(block.arguments ?? {}).length;
			else if (block.type === "toolResult") chars += contentText(block.content ?? []).length;
		}
	}
	return Math.ceil(chars / 4);
}

function formatHeadMessage(m: AgentMessage, idx: number): string {
	const role = m.role;
	if (m.role === "user") return `#${idx} [用户]\n${contentText(m.content as any)}`;
	if (m.role === "assistant") {
		const parts: string[] = [];
		for (const b of (m.content ?? []) as any[]) {
			if (b.type === "text") parts.push(b.text);
			else if (b.type === "toolCall") parts.push(`调用 ${b.name}(${JSON.stringify(b.arguments)})`);
		}
		return `#${idx} [助手]\n${parts.join("\n")}`;
	}
	if (m.role === "toolResult") {
		return `#${idx} [工具结果 ${(m as any).toolName ?? ""}${(m as any).isError ? " 失败" : ""}]\n${contentText(m.content as any)}`;
	}
	return `#${idx} [${role}]`;
}

/** 收缩超长工具结果文本（移植 Reasonix shrink.ts 思路，字符级兜底） */
function shrinkToolResults(messages: AgentMessage[], maxChars: number): AgentMessage[] {
	return messages.map((msg) => {
		if (msg.role !== "toolResult") return msg;
		const blocks = (msg.content ?? []) as any[];
		let changed = false;
		const nextBlocks = blocks.map((block) => {
			if (block.type !== "text" || typeof block.text !== "string" || block.text.length <= maxChars) return block;
			changed = true;
			const cut = block.text.slice(0, maxChars);
			return { ...block, text: `${cut}\n…[结果过长已收缩：${block.text.length} 字符]` };
		});
		return changed ? { ...msg, content: nextBlocks } : msg;
	});
}

/**
 * 生成挂到 Agent.transformContext 上的上下文钩子。
 * 每轮请求前估算 token：软阈值虚拟裁剪，硬阈值追加摘要；真实日志不改写。
 */
export function createCompactionTransform(deps: CompactionDeps, opts: CompactionOptions = {}) {
	const thresholdRatio = opts.thresholdRatio ?? HISTORY_FOLD_THRESHOLD;
	const aggressiveRatio = opts.aggressiveRatio ?? HISTORY_FOLD_AGGRESSIVE_THRESHOLD;
	const forceSummaryRatio = opts.forceSummaryRatio ?? FORCE_SUMMARY_THRESHOLD;
	const retainRecent = opts.retainRecent ?? 6;
	const minHead = opts.minHeadToCompact ?? 2;
	const maxToolResultChars = opts.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS;

	const resolveModel = () => (deps.getModel ? deps.getModel() : (deps.model as Model<any>));
	const resolveWindow = () => (deps.getContextWindow ? deps.getContextWindow() : deps.contextWindow ?? 65536);

	let summaryFolded = false; // 单次运行内只摘要一轮，避免反复调模型

	async function buildSummary(head: AgentMessage[], signal?: AbortSignal): Promise<string | null> {
		const transcript = head.map(formatHeadMessage).join("\n\n");
		const prompt = `请摘要以下历史对话（共 ${head.length} 条），保留文件路径、命令、结论与待办：\n\n${transcript}`;
		try {
			const ctx = normalizeContext({
				systemPrompt: SUMMARY_SYSTEM,
				messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }],
			});
			const stream = await deps.streamFn(resolveModel(), ctx, { signal });
			const reply = await stream.result();
			return contentText(reply.content ?? []).trim() || null;
		} catch (err) {
			console.error("[compaction] 摘要失败，回落虚拟裁剪:", (err as Error).message);
			return null;
		}
	}

	return async function transformContext(messages: AgentMessage[], signal?: AbortSignal): Promise<AgentMessage[]> {
		const { system, log } = splitSystem(messages);
		const window = resolveWindow();
		const estimate = estimateTokens(messages);
		const ratio = window > 0 ? estimate / window : 0;

		// 上下文充足，或历史不足以裁剪：原样返回
		if (ratio < thresholdRatio || log.length <= retainRecent + minHead) {
			deps.onView?.({ breakReason: "fresh", prunedMessages: 0, ratio });
			return messages;
		}

		// 尾部条数锚定 retainRecent；激进档位仅作归因，不进一步删减条数，避免破坏上下文连续性
		const tailBudget = retainRecent;
		const tail = log.slice(-tailBudget);
		const pruned = log.length - tail.length;
		const shrunkTail = shrinkToolResults(tail, maxToolResultChars);

		// 硬阈值：生成摘要并作为视图前缀追加（不替换历史 head）
		if (ratio >= forceSummaryRatio && !summaryFolded) {
			const head = log.slice(0, log.length - tail.length);
			const summary = await buildSummary(head, signal);
			if (summary) {
				summaryFolded = true;
				const summaryMsg: AgentMessage = {
					role: "user",
					content: [{ type: "text", text: `${SUMMARY_MARKER} 以下是此前对话摘要：\n${summary}` }],
					timestamp: Date.now(),
				};
				deps.onView?.({ breakReason: "summary-fold", prunedMessages: pruned, ratio });
				return [...system, summaryMsg, ...shrunkTail];
			}
		}

		// 软/激进档：虚拟裁剪视图，真实日志不动
		deps.onView?.({ breakReason: "virtual-prune", prunedMessages: pruned, ratio });
		return [...system, ...shrunkTail];
	};
}
