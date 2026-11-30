import * as path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { contentText, normalizeContext, type Model } from "@earendil-works/pi-ai";
import { splitSystem, type CacheBreakReason } from "./cache-layers.ts";

/** 流式调用的内联签名（与 provider.streamSimple 对齐，避免依赖未导出的 StreamFn 类型） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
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

const HISTORY_FOLD_THRESHOLD = 0.7;
const HISTORY_FOLD_AGGRESSIVE_THRESHOLD = 0.76;
const FORCE_SUMMARY_THRESHOLD = 0.78;
const DEFAULT_MAX_TOOL_RESULT_CHARS = 5000;

const SUMMARY_SYSTEM = [
	"你是编码助手的记忆压缩器。请把给定的历史对话（或新增历史增量）压缩成结构化工作记忆，严格保留以下四项：",
	"1) 【核心目标与约束】：用户最初提出的目标、当前问题焦点、明确禁止项或偏好；",
	"2) 【已确认事实与结论】：已经排查出的根因、技术方案与已确认结论；",
	"3) 【文件与行号台账】：读取/检索/修改过的文件路径、关键符号名、精确行号与命令结果；",
	"4) 【当前待办】：尚未完成的下一步操作。",
	"严禁编造或偏离用户原始需求，禁止展开寒暄。用中文分条精炼输出。",
].join("\n");

const SUMMARY_MARKER = "[上下文压缩]";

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

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/g;

/** 估算文本 token：中文/全角约 1.45 token/字，英文与符号约 0.3 token/字 */
export function estimateTextTokens(text: string): number {
	if (!text) return 0;
	const cjkMatches = text.match(CJK_RE);
	const cjkCount = cjkMatches ? cjkMatches.length : 0;
	const otherCount = Math.max(0, text.length - cjkCount);
	return Math.ceil(cjkCount * 1.45 + otherCount * 0.3);
}

/** 估算单条消息 token */
export function estimateMessageTokens(m: AgentMessage): number {
	if (m.role === "system") return 0;
	if (typeof m.content === "string") {
		return estimateTextTokens(m.content) + 8;
	}
	let tokens = 8;
	for (const block of (m.content ?? []) as any[]) {
		if (block.type === "text" || block.type === "thinking") {
			tokens += estimateTextTokens(block.text ?? block.thinking ?? "");
		} else if (block.type === "toolCall") {
			tokens += estimateTextTokens(block.name ?? "") + estimateTextTokens(JSON.stringify(block.arguments ?? {})) + 12;
		} else if (block.type === "toolResult") {
			tokens += estimateTextTokens(contentText(block.content ?? []));
		}
	}
	return tokens;
}

/** 估算整组非 system 消息 token */
export function estimateTokens(messages: AgentMessage[]): number {
	let total = 0;
	for (const m of messages) {
		total += estimateMessageTokens(m);
	}
	return total;
}

function cleanUserPromptText(raw: string): string {
	return raw
		.replace(/\n\n用户附带了图片（路径：[^\n）]+）[^\n]*/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

function extractUserText(m: AgentMessage): string {
	return cleanUserPromptText(contentText(m.content as any));
}

function formatHeadMessage(m: AgentMessage, idx: number): string {
	if (m.role === "user") return `#${idx} [用户]\n${contentText(m.content as any).slice(0, 1200)}`;
	if (m.role === "assistant") {
		const parts: string[] = [];
		for (const b of (m.content ?? []) as any[]) {
			if (b.type === "text" && b.text) parts.push(String(b.text).slice(0, 1200));
			else if (b.type === "toolCall") parts.push(`调用 ${b.name}(${JSON.stringify(b.arguments)})`);
		}
		return `#${idx} [助手]\n${parts.join("\n")}`;
	}
	if (m.role === "toolResult") {
		const raw = contentText(m.content as any);
		const clipped = raw.length > 1000 ? `${raw.slice(0, 650)}\n…[略 ${raw.length - 900} 字]…\n${raw.slice(-250)}` : raw;
		return `#${idx} [工具结果 ${(m as any).toolName ?? ""}${(m as any).isError ? " 失败" : ""}]\n${clipped}`;
	}
	return `#${idx} [${m.role}]`;
}

/** 从被裁剪的头部消息中提取确定性的文件动作台账，避免模型遗忘已读/已改路径 */
function buildFileLedger(head: AgentMessage[]): string[] {
	const readSet = new Set<string>();
	const writeSet = new Set<string>();
	for (const m of head) {
		if (m.role !== "assistant") continue;
		for (const b of (m.content ?? []) as any[]) {
			if (b.type !== "toolCall") continue;
			const args = (b.arguments ?? {}) as Record<string, unknown>;
			const filePath = typeof args.path === "string" ? args.path : "";
			if (!filePath) continue;
			if (b.name === "read") {
				const range = args.offset || args.limit ? `:${args.offset ?? 1}-${Number(args.offset ?? 1) + Number(args.limit ?? 0)}` : "";
				readSet.add(`${filePath}${range}`);
			} else if (b.name === "write" || b.name === "edit") {
				writeSet.add(`${b.name}:${filePath}`);
			}
		}
	}
	const lines: string[] = [];
	if (readSet.size) lines.push(`- 已读取过的路径（切勿盲目重复全文读取）：${[...readSet].slice(-12).join("、")}`);
	if (writeSet.size) lines.push(`- 已操作过的改动：${[...writeSet].slice(-10).join("、")}`);
	return lines;
}

/** 收集保留尾部内仍然完整存在 `read` 输出的文件路径集合 */
function collectKeptReadFiles(tail: AgentMessage[], cwd?: string): Set<string> {
	const kept = new Set<string>();
	for (const m of tail) {
		if (m.role !== "assistant") continue;
		for (const b of (m.content ?? []) as any[]) {
			if (b.type === "toolCall" && b.name === "read" && typeof b.arguments?.path === "string") {
				const raw = b.arguments.path;
				kept.add(cwd ? path.resolve(cwd, raw) : raw);
			}
		}
	}
	return kept;
}

/** 收缩超长工具结果文本：同时保留头部与尾部关键信息（报错栈/末尾代码），最新两条宽松保留 */
function shrinkToolResults(messages: AgentMessage[], maxChars: number): AgentMessage[] {
	let toolResultSeenFromEnd = 0;
	const out = [...messages];
	for (let i = out.length - 1; i >= 0; i -= 1) {
		const msg = out[i];
		if (msg.role !== "toolResult") continue;
		toolResultSeenFromEnd += 1;
		const budget = toolResultSeenFromEnd <= 2 ? maxChars : Math.min(maxChars, 2200);
		const blocks = (msg.content ?? []) as any[];
		let changed = false;
		const nextBlocks = blocks.map((block) => {
			if (block.type !== "text" || typeof block.text !== "string" || block.text.length <= budget) return block;
			changed = true;
			const headLen = Math.floor(budget * 0.65);
			const tailLen = Math.floor(budget * 0.28);
			const headPart = block.text.slice(0, headLen);
			const tailPart = block.text.slice(-tailLen);
			return {
				...block,
				text: `${headPart}\n…[已省略中间 ${block.text.length - headLen - tailLen} 字符，原总长 ${block.text.length}]…\n${tailPart}`,
			};
		});
		if (changed) out[i] = { ...msg, content: nextBlocks };
	}
	return out;
}

/**
 * 选出既满足 token 预算、又不截断当前 user 目标与 toolCall/toolResult 配对的尾部消息列表。
 */
function selectSafeTail(
	log: AgentMessage[],
	retainRecent: number,
	tailTokenBudget: number,
	window: number,
): { head: AgentMessage[]; tail: AgentMessage[] } {
	// 找到最后一轮 user 消息位置（即当前正在响应的用户提问）
	let lastUserIdx = -1;
	for (let i = log.length - 1; i >= 0; i -= 1) {
		if (log[i].role === "user") {
			lastUserIdx = i;
			break;
		}
	}

	// 找到所有安全切割起点（优先 user 边界）
	const turnStarts: number[] = [];
	for (let i = 0; i < log.length; i += 1) {
		if (log[i].role === "user") turnStarts.push(i);
	}

	// 1. 先尝试以完整 user turn 边界向回纳，尽量满足 retainRecent 条且不超过 token 预算
	let chosenStart = -1;
	if (turnStarts.length > 0) {
		const defaultCutoff = Math.max(0, log.length - retainRecent);
		for (let t = turnStarts.length - 1; t >= 0; t -= 1) {
			const idx = turnStarts[t];
			const candidate = log.slice(idx);
			const tokens = estimateTokens(candidate);
			const smallWindowFallback = window <= 2000 && idx >= defaultCutoff;
			if (tokens <= tailTokenBudget || chosenStart === -1 || smallWindowFallback) {
				chosenStart = idx;
				if (idx <= defaultCutoff && t > 0) {
					const prevIdx = turnStarts[t - 1];
					if (estimateTokens(log.slice(prevIdx)) > tailTokenBudget) break;
				}
			} else {
				break;
			}
		}
	}

	// 若未找到合适切点（例如没有任何 user 消息），兜底按非 toolResult 边界切
	if (chosenStart < 0) {
		chosenStart = Math.max(0, log.length - retainRecent);
		while (chosenStart > 0 && log[chosenStart].role === "toolResult") {
			chosenStart -= 1;
		}
		return { head: log.slice(0, chosenStart), tail: log.slice(chosenStart) };
	}

	// 2. 如果最后一轮（lastUserIdx..end）本身就已经远超 tailTokenBudget（例如单轮调用了十几个大工具）
	// 绝对不能把 lastUserMsg 丢掉！保留 lastUserMsg + 尾部能放下的最近完整 (assistant + toolResults) 步骤。
	if (chosenStart === lastUserIdx && lastUserIdx >= 0 && window > 2000) {
		const activeUser = log[lastUserIdx];
		const userTokens = estimateMessageTokens(activeUser);
		const afterUser = log.slice(lastUserIdx + 1);
		if (afterUser.length > retainRecent && userTokens + estimateTokens(afterUser) > tailTokenBudget) {
			const stepStarts: number[] = [];
			for (let i = 0; i < afterUser.length; i += 1) {
				if (afterUser[i].role !== "toolResult") stepStarts.push(i);
			}
			let keepStepStart = afterUser.length;
			let budgetLeft = Math.max(256, tailTokenBudget - userTokens);
			for (let s = stepStarts.length - 1; s >= 0; s -= 1) {
				const slice = afterUser.slice(stepStarts[s], keepStepStart);
				const tks = estimateTokens(slice);
				if (tks <= budgetLeft || keepStepStart === afterUser.length) {
					keepStepStart = stepStarts[s];
					budgetLeft -= tks;
				} else {
					break;
				}
			}
			if (keepStepStart > 0) {
				const omittedCount = keepStepStart;
				const head = [...log.slice(0, lastUserIdx), ...afterUser.slice(0, keepStepStart)];
				const midNote: AgentMessage = {
					role: "assistant",
					content: [{ type: "text", text: `[已折叠本轮前 ${omittedCount} 条中间工具调用，主目标不变]` }],
					timestamp: Date.now(),
				} as any;
				const tail = [activeUser, midNote, ...afterUser.slice(keepStepStart)];
				return { head, tail };
			}
		}
	}

	return {
		head: log.slice(0, chosenStart),
		tail: log.slice(chosenStart),
	};
}

/**
 * 生成挂到 Agent.transformContext 上的上下文钩子。
 * 每轮请求前估算 token：保目标锚点、保活跃轮、增量更新滚动摘要并持续注入前缀。
 */
export function createCompactionTransform(deps: CompactionDeps, opts: CompactionOptions = {}): CompactionController {
	const thresholdRatio = opts.thresholdRatio ?? HISTORY_FOLD_THRESHOLD;
	const forceSummaryRatio = opts.forceSummaryRatio ?? FORCE_SUMMARY_THRESHOLD;
	const retainRecent = opts.retainRecent ?? 6;
	const minHead = opts.minHeadToCompact ?? 2;
	const maxToolResultChars = opts.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS;

	const resolveModel = () => (deps.getModel ? deps.getModel() : (deps.model as Model<any>));
	const resolveWindow = () => (deps.getContextWindow ? deps.getContextWindow() : deps.contextWindow ?? 65536);

	// 滚动摘要状态：支持多轮递增合并，并在会话清空/撤回时自动重置
	let rollingSummary = "";
	let summarizedCount = 0;
	let firstLogTs = 0;

	async function updateRollingSummary(head: AgentMessage[], signal?: AbortSignal): Promise<string> {
		// 仅把尚未被摘要过的新增头部喂给模型，与已有 rollingSummary 增量融合
		const delta = head.slice(summarizedCount);
		if (!delta.length && rollingSummary) return rollingSummary;

		const transcript = delta.map((m, idx) => formatHeadMessage(m, summarizedCount + idx)).join("\n\n");
		const prompt = rollingSummary
			? `已有历史工作记忆：\n${rollingSummary}\n\n请把以下新增历史消息（第 ${summarizedCount}-${head.length - 1} 条）增量并入上述记忆，保留核心问题目标、文件路径行号与未完成待办：\n\n${transcript}`
			: `请摘要以下历史对话（共 ${head.length} 条），提炼核心目标、路径行号、结论与待办：\n\n${transcript}`;

		try {
			const ctx = normalizeContext({
				systemPrompt: SUMMARY_SYSTEM,
				messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }],
			});
			const stream = await deps.streamFn(resolveModel(), ctx, { signal });
			const reply = await stream.result();
			const next = contentText(reply.content ?? []).trim();
			if (next) {
				rollingSummary = next;
				summarizedCount = head.length;
			}
		} catch (err) {
			console.error("[compaction] 增量摘要失败，保留已有摘要与结构化锚点:", (err as Error).message);
		}
		return rollingSummary;
	}

	const transform = async function transformContext(messages: AgentMessage[], signal?: AbortSignal): Promise<AgentMessage[]> {
		const { system, log } = splitSystem(messages);
		const curFirstTs = Number((log[0] as any)?.timestamp ?? 0);
		if (log.length < summarizedCount || (firstLogTs && curFirstTs && curFirstTs !== firstLogTs)) {
			rollingSummary = "";
			summarizedCount = 0;
		}
		if (log.length > 0 && !firstLogTs) firstLogTs = curFirstTs;

		const window = resolveWindow();
		// 小窗口测试场景不叠加固定系统开销，真实模型预留约 1200 token 给 system+tools
		const systemOverhead = window > 4000 ? 1200 : 0;
		const estimate = estimateTokens(messages) + systemOverhead;
		const ratio = window > 0 ? estimate / window : 0;

		if (ratio < thresholdRatio || log.length <= retainRecent + minHead) {
			deps.onKeepTailFiles?.(collectKeptReadFiles(log, deps.cwd));
			deps.onView?.({ breakReason: "fresh", prunedMessages: 0, ratio });
			return messages;
		}

		const tailBudget = Math.max(256, Math.floor(window * 0.55));
		const { head, tail } = selectSafeTail(log, retainRecent, tailBudget, window);
		if (!head.length) {
			const shrunkOnly = shrinkToolResults(tail, maxToolResultChars);
			deps.onKeepTailFiles?.(collectKeptReadFiles(shrunkOnly, deps.cwd));
			deps.onView?.({ breakReason: "fresh", prunedMessages: 0, ratio });
			return [...system, ...shrunkOnly];
		}

		const pruned = head.length;
		const shrunkTail = shrinkToolResults(tail, maxToolResultChars);
		deps.onKeepTailFiles?.(collectKeptReadFiles(shrunkTail, deps.cwd));

		// 构建双目标锚点 + 文件台账，确保哪怕某次摘要失败也不会丢失任务目标
		const firstUser = head.find((m) => m.role === "user");
		const firstGoal = firstUser ? extractUserText(firstUser).slice(0, 500) : "";
		const latestUser = [...shrunkTail].reverse().find((m) => m.role === "user");
		const latestGoal = latestUser ? extractUserText(latestUser).slice(0, 400) : "";
		const ledgerLines = buildFileLedger(head);

		// 达到阈值且头部有新增未摘要内容时（尤其达到 forceSummaryRatio 或首次触发），生成/更新滚动摘要
		if (ratio >= Math.min(thresholdRatio, forceSummaryRatio) && head.length > summarizedCount) {
			await updateRollingSummary(head, signal);
		}

		const sections: string[] = [`${SUMMARY_MARKER} 以下是此前对话的记忆锚点（严禁偏离用户问题目标）：`];
		if (firstGoal) sections.push(`【初始核心目标】\n${firstGoal}`);
		if (latestGoal && latestGoal !== firstGoal) sections.push(`【当前聚焦问题】\n${latestGoal}`);
		if (ledgerLines.length) sections.push(`【已检视与修改记录】\n${ledgerLines.join("\n")}`);
		if (rollingSummary) sections.push(`【滚动历史摘要】\n${rollingSummary}`);

		const summaryMsg: AgentMessage = {
			role: "user",
			content: [{ type: "text", text: sections.join("\n\n") }],
			timestamp: Date.now(),
		};
		deps.onView?.({
			breakReason: rollingSummary ? "summary-fold" : "virtual-prune",
			prunedMessages: pruned,
			ratio,
		});
		return [...system, summaryMsg, ...shrunkTail];
	} as CompactionController;

	transform.reset = () => {
		rollingSummary = "";
		summarizedCount = 0;
		firstLogTs = 0;
	};

	return transform;
}
