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

/** CJK 字符（含全角标点）：1 字符 ≈ 1 token，其余按 4 字符 ≈ 1 token */
const CJK_CHAR = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/g;

/** 单段文本的 token 估算；纯按 char/4 会严重低估中文，导致压缩阈值永远触发不了 */
export function estimateTextTokens(text: string): number {
	if (!text) return 0;
	const cjk = (text.match(CJK_CHAR) ?? []).length;
	return Math.ceil(cjk + (text.length - cjk) / 4);
}

/** 粗略 token 估算：工具参数/结果一并计入 */
export function estimateTokens(messages: AgentMessage[]): number {
	let tokens = 0;
	for (const m of messages) {
		if (m.role === "system") continue;
		if (typeof m.content === "string") {
			tokens += estimateTextTokens(m.content);
			continue;
		}
		for (const block of (m.content ?? []) as any[]) {
			if (block.type === "text" || block.type === "thinking") tokens += estimateTextTokens(block.text ?? "");
			else if (block.type === "toolCall") tokens += estimateTextTokens(block.name) + estimateTextTokens(JSON.stringify(block.arguments ?? {}));
			else if (block.type === "toolResult") tokens += estimateTextTokens(contentText(block.content ?? []));
		}
	}
	return tokens;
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
 * 归一化消息序列，保证任何视图都能被 OpenAI 兼容接口接受：
 * - 丢弃没有对应 toolCall 的孤儿工具结果；
 * - 为没有结果的 toolCall 补一条失败占位结果；
 * - 丢弃既无文本也无 toolCall 的空助手消息。
 * 裁剪、中断、删消息都可能切断调用链，这是最后一道防线。
 */
export function sanitizeMessages(messages: AgentMessage[]): AgentMessage[] {
	const out: AgentMessage[] = [];
	let pending: Array<{ id: string; name: string }> = [];

	// 把没有回填结果的调用补成失败结果，避免请求里出现悬空 tool_calls
	const flushPending = (): void => {
		for (const call of pending) {
			out.push({
				role: "toolResult",
				toolCallId: call.id,
				toolName: call.name,
				isError: true,
				content: [{ type: "text", text: "[该工具调用未执行或已中断]" }],
				timestamp: Date.now(),
			} as unknown as AgentMessage);
		}
		pending = [];
	};

	for (const msg of messages) {
		if (msg.role === "system") {
			flushPending();
			out.push(msg);
			continue;
		}
		if (msg.role === "assistant") {
			flushPending();
			const blocks = Array.isArray(msg.content) ? (msg.content as any[]) : [];
			const calls = blocks.filter((block) => block.type === "toolCall");
			const hasText = blocks.some((block) => block.type === "text" && block.text);
			if (!calls.length && !hasText) continue;
			out.push(msg);
			if (calls.length) {
				pending = calls.map((call) => ({ id: String(call.id ?? ""), name: String(call.name ?? "tool") }));
			}
			continue;
		}
		if (msg.role === "toolResult") {
			const id = (msg as any).toolCallId;
			// 老历史可能没有 toolCallId，按顺序认领最早的待回填调用
			const idx = typeof id === "string" && id
				? pending.findIndex((call) => call.id === id)
				: (pending.length ? 0 : -1);
			if (idx < 0) continue;
			pending.splice(idx, 1);
			out.push(msg);
			continue;
		}
		flushPending();
		out.push(msg);
	}
	flushPending();
	return out;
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
	// 窗口需预留输出预算：prompt 打满 window 时 API 直接返回 length，压缩必须提前触发
	const resolveWindow = () => {
		const base = deps.getContextWindow ? deps.getContextWindow() : (deps.contextWindow ?? 65536);
		const reserve = (resolveModel() as any)?.maxTokens ?? 0;
		return Math.max(1024, base - reserve);
	};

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
		const startedAt = Date.now();
		// 先归一化：历史中断/删消息会留下半截工具链，带着它发请求必然 400
		messages = sanitizeMessages(messages);
		const { system, log } = splitSystem(messages);
		const window = resolveWindow();
		const estimate = estimateTokens(messages);
		const ratio = window > 0 ? estimate / window : 0;

		// 上下文充足，或历史不足以裁剪：原样返回
		if (ratio < thresholdRatio || log.length <= retainRecent + minHead) {
			deps.onView?.({ breakReason: "fresh", prunedMessages: 0, ratio, durationMs: Date.now() - startedAt });
			return messages;
		}

		// 尾部锚定 retainRecent，再按 token 预算向前扩充；起点必须跳过 toolResult，
		// 否则裁掉 assistant(tool_calls) 却留下工具结果，OpenAI 兼容接口会直接 400。
		const viewBudget = Math.floor(window * 0.55);
		let tailStart = Math.max(0, log.length - retainRecent);
		let used = estimateTokens(log.slice(tailStart));
		while (tailStart > 0 && used + estimateTokens([log[tailStart - 1]]) <= viewBudget) {
			tailStart -= 1;
			used += estimateTokens([log[tailStart]]);
		}
		// 保留区本身超预算时继续收缩，但至少留 2 条
		while (log.length - tailStart > 2 && used > viewBudget) {
			used -= estimateTokens([log[tailStart]]);
			tailStart += 1;
		}
		while (tailStart < log.length && log[tailStart].role === "toolResult") tailStart += 1;
		if (tailStart >= log.length) {
			// 保留区全是工具结果，切不出安全视图：原样返回，不发非法序列
			deps.onView?.({ breakReason: "fresh", prunedMessages: 0, ratio, durationMs: Date.now() - startedAt });
			return messages;
		}
		const tail = shrinkToolResults(log.slice(tailStart), maxToolResultChars);
		const pruned = tailStart;

		// 硬阈值：生成摘要并作为视图前缀追加（不替换历史 head）
		if (ratio >= forceSummaryRatio && !summaryFolded) {
			const head = log.slice(0, tailStart);
			const summary = await buildSummary(head, signal);
			if (summary) {
				summaryFolded = true;
				const summaryMsg: AgentMessage = {
					role: "user",
					content: [{ type: "text", text: `${SUMMARY_MARKER} 以下是此前对话摘要：\n${summary}` }],
					timestamp: Date.now(),
				};
				deps.onView?.({ breakReason: "summary-fold", prunedMessages: pruned, ratio, durationMs: Date.now() - startedAt });
				return [...system, summaryMsg, ...tail];
			}
		}

		// 软/激进档：虚拟裁剪视图，真实日志不动
		deps.onView?.({ breakReason: "virtual-prune", prunedMessages: pruned, ratio, durationMs: Date.now() - startedAt });
		return [...system, ...tail];
	};
}
