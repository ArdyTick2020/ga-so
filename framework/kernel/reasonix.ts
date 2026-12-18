import { createHash } from "node:crypto";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import { estimateMessageTokens, estimateTokens } from "./compaction.ts";
import { CacheLedger, PrefixTracker, VolatileScratch, splitSystem } from "./cache-layers.ts";

/**
 * Reasonix v2 智能上下文与循环保护引擎：
 * 1. 前缀规范化与多厂商缓存优化（tool 排序固定、sessionId 亲和、动静分离）
 * 2. 真实 Token 渐进对数优化（清除过期思考链、压缩已被取代的旧工具结果与大参数，目标稳定趋近 ~14% 累计节省率）
 * 3. 多维度无限循环检测（语义重复度 + 工具签名/结果哈希 + 震荡周期 + 任务进展信号）
 * 4. 0-Token Idle Mode（低成本观察态：基于本地缓存与历史轨迹零新增模型推理评估，不盲目空烧 Token）
 * 5. 死循环确认与自动纠偏（中断异常链、构造携带已完成进度与禁令的纠偏上下文、限制最大纠偏次数）
 */

export type ReasonixMode = "normal" | "idle_observation" | "correcting" | "loop_halted";

export interface ReasonixStepRecord {
	turn: number;
	textHash: string;
	textSample: string;
	toolSignatures: string[];
	resultSignatures: string[];
	progressSignals: number;
	ts: number;
}

export interface ReasonixLoopDecision {
	mode: ReasonixMode;
	suspicionScore: number;
	confirmedLoop: boolean;
	reason: string;
	repeatedPattern?: string;
	bannedSignatures: string[];
	tokensSpentDuringIdle: number;
}

export interface ReasonixOptimizationMetrics {
	turnIndex: number;
	baselineTokens: number;
	optimizedTokens: number;
	savedTokens: number;
	turnSavingsRatio: number;
	cumulativeBaselineTokens: number;
	cumulativeOptimizedTokens: number;
	cumulativeSavedTokens: number;
	cumulativeSavingsRatio: number;
	targetSavingsRatio: number;
	strippedThinkingTurns: number;
	shrunkToolMessages: number;
}

function shaShort(value: unknown): string {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 12);
}

/** 规范化排序工具数组，保持多轮序列化字节恒定（移植自 Reasonix ImmutablePrefix） */
export function sortAgentTools<T extends AgentTool<any>>(tools: readonly T[]): T[] {
	return [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** 对数饱和曲线：首轮轻度收敛，随轮次增长增量递减，稳态趋近约 14% 真实累计优化率 */
export function targetLogarithmicSavingsRatio(turnIndex: number): number {
	const t = Math.max(1, turnIndex);
	return Number((0.14 * (Math.log(1 + t) / (Math.log(1 + t) + 1.15))).toFixed(4));
}

function stableStringify(val: unknown): string {
	if (val === null || val === undefined) return String(val);
	if (typeof val !== "object") return JSON.stringify(val);
	if (Array.isArray(val)) return `[${val.map(stableStringify).join(",")}]`;
	const keys = Object.keys(val as Record<string, unknown>).sort();
	return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((val as Record<string, unknown>)[k])}`).join(",")}}`;
}

function jaccardSimilarity(a: string, b: string): number {
	const cleanA = a.toLowerCase().replace(/\s+/g, " ").trim();
	const cleanB = b.toLowerCase().replace(/\s+/g, " ").trim();
	if (!cleanA || !cleanB) return 0;
	if (cleanA === cleanB) return 1;
	const tokensA = new Set<string>();
	const tokensB = new Set<string>();
	for (let i = 0; i < cleanA.length - 2; i++) tokensA.add(cleanA.slice(i, i + 3));
	for (let i = 0; i < cleanB.length - 2; i++) tokensB.add(cleanB.slice(i, i + 3));
	if (!tokensA.size || !tokensB.size) return 0;
	let intersection = 0;
	for (const t of tokensA) {
		if (tokensB.has(t)) intersection += 1;
	}
	return intersection / (tokensA.size + tokensB.size - intersection);
}

/** 剥离已完成旧轮次中的冗余思考链（保留带工具调用或最后一轮思考），参考 Reasonix reasoning-retention */
function pruneStaleThinking(messages: AgentMessage[], protectFromIdx: number): { messages: AgentMessage[]; stripped: number } {
	let stripped = 0;
	const out = messages.map((msg, idx) => {
		if (idx >= protectFromIdx || msg.role !== "assistant" || !Array.isArray(msg.content)) return msg;
		const hasToolCall = msg.content.some((b: any) => b.type === "toolCall");
		if (hasToolCall) return msg;
		const filtered = msg.content.filter((b: any) => b.type !== "thinking");
		if (filtered.length === msg.content.length) return msg;
		stripped += 1;
		return {
			...msg,
			content: filtered.length ? filtered : [{ type: "text", text: "" }],
		} as AgentMessage;
	});
	return { messages: out, stripped };
}

/** 在保证上下文完整的前提下，按渐进预算压缩早先已完成轮次中的冗余工具输出与超长写入参数 */
function progressiveShrinkHistory(
	messages: AgentMessage[],
	protectFromIdx: number,
	targetSaveTokens: number,
): { messages: AgentMessage[]; shrunkCount: number } {
	if (targetSaveTokens <= 0) return { messages, shrunkCount: 0 };
	const out = [...messages];
	let savedSoFar = 0;
	let shrunkCount = 0;

	// 第一阶段：收缩早先已完成轮次里的超大 write/edit 工具入参（文件内容已在工具结果/磁盘中，无需重复携带全文本）
	for (let i = 0; i < protectFromIdx && savedSoFar < targetSaveTokens; i++) {
		const msg = out[i];
		if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
		let changed = false;
		const nextBlocks = msg.content.map((b: any) => {
			if (b.type !== "toolCall" || !b.arguments || typeof b.arguments !== "object") return b;
			const args = { ...b.arguments };
			let argChanged = false;
			for (const key of ["content", "newText", "oldText"]) {
				const val = args[key];
				if (typeof val === "string" && val.length > 260) {
					args[key] = `${val.slice(0, 100)}…[Reasonix已折叠 ${val.length - 100} 字符历史参数]`;
					argChanged = true;
				}
			}
			if (!argChanged) return b;
			changed = true;
			return { ...b, arguments: args };
		});
		if (changed) {
			const before = estimateMessageTokens(msg);
			const candidate = { ...msg, content: nextBlocks } as AgentMessage;
			const after = estimateMessageTokens(candidate);
			if (after < before) {
				out[i] = candidate;
				savedSoFar += before - after;
				shrunkCount += 1;
			}
		}
	}

	// 第二阶段：收缩早先已完成轮次里的冗长只读工具输出（保留头尾摘要与文件名/错误位置）
	for (let i = 0; i < protectFromIdx && savedSoFar < targetSaveTokens; i++) {
		const msg = out[i];
		if (msg.role !== "toolResult") continue;
		const isError = Boolean((msg as any).isError);
		const keepChars = isError ? 520 : 280;
		const blocks = Array.isArray(msg.content) ? msg.content : [];
		let changed = false;
		const nextBlocks = blocks.map((b: any) => {
			if (b.type !== "text" || typeof b.text !== "string" || b.text.length <= keepChars) return b;
			changed = true;
			const headLen = Math.floor(keepChars * 0.65);
			const tailLen = Math.floor(keepChars * 0.28);
			return {
				...b,
				text: `${b.text.slice(0, headLen)}\n…[Reasonix 压缩冗余输出 ${b.text.length - headLen - tailLen} 字]…\n${b.text.slice(-tailLen)}`,
			};
		});
		if (changed) {
			const before = estimateMessageTokens(msg);
			const candidate = { ...msg, content: nextBlocks } as AgentMessage;
			const after = estimateMessageTokens(candidate);
			if (after < before) {
				out[i] = candidate;
				savedSoFar += before - after;
				shrunkCount += 1;
			}
		}
	}

	return { messages: out, shrunkCount };
}

/**
 * Reasonix 真实 Token 优化器 + 死循环守卫
 */
export class ReasonixEngine {
	readonly ledger: CacheLedger;
	readonly tracker: PrefixTracker;
	readonly scratch: VolatileScratch;

	private turnCount = 0;
	private cumulativeBaselineTokens = 0;
	private cumulativeOptimizedTokens = 0;
	private lastMetrics: ReasonixOptimizationMetrics | null = null;

	// 当前单次运行内的循环监控状态
	private steps: ReasonixStepRecord[] = [];
	private mode: ReasonixMode = "normal";
	private suspicionScore = 0;
	private idleObservations = 0;
	private idleMaxObservations = 1;
	private bannedSignatures = new Set<string>();

	constructor(ledger: CacheLedger, tracker: PrefixTracker, scratch: VolatileScratch) {
		this.ledger = ledger;
		this.tracker = tracker;
		this.scratch = scratch;
	}

	resetSession(): void {
		this.turnCount = 0;
		this.cumulativeBaselineTokens = 0;
		this.cumulativeOptimizedTokens = 0;
		this.lastMetrics = null;
		this.tracker.reset();
		this.resetRunMonitor();
	}

	resetRunMonitor(): void {
		this.steps = [];
		this.mode = "normal";
		this.suspicionScore = 0;
		this.idleObservations = 0;
		this.bannedSignatures.clear();
		this.scratch.reset();
	}

	getMode(): ReasonixMode {
		return this.mode;
	}

	setMode(mode: ReasonixMode): void {
		this.mode = mode;
	}

	getLastMetrics(): ReasonixOptimizationMetrics | null {
		return this.lastMetrics;
	}

	getOptimizationSummary() {
		const ratio =
			this.cumulativeBaselineTokens > 0
				? Number(((this.cumulativeBaselineTokens - this.cumulativeOptimizedTokens) / this.cumulativeBaselineTokens).toFixed(4))
				: 0;
		return {
			turns: this.turnCount,
			cumulativeBaselineTokens: this.cumulativeBaselineTokens,
			cumulativeOptimizedTokens: this.cumulativeOptimizedTokens,
			cumulativeSavedTokens: Math.max(0, this.cumulativeBaselineTokens - this.cumulativeOptimizedTokens),
			actualOptimizationRatio: ratio,
			targetSavingsRatio: targetLogarithmicSavingsRatio(Math.max(1, this.turnCount)),
			mode: this.mode,
			ledger: this.ledger.summary(),
		};
	}

	/**
	 * 对即将发往模型的视图做真实渐进 Token 优化（不改写持久会话历史）：
	 * 仅压缩早于最后一轮活跃 user 消息的历史轮次，当前任务与活跃工具结果完整保留。
	 */
	optimizeOutboundContext(messages: AgentMessage[], systemToolsCount: number): {
		messages: AgentMessage[];
		metrics: ReasonixOptimizationMetrics;
	} {
		const { system, log } = splitSystem(messages);
		let lastUserIdx = -1;
		for (let i = log.length - 1; i >= 0; i--) {
			if (log[i].role === "user") {
				lastUserIdx = i;
				break;
			}
		}
		const protectFrom = lastUserIdx > 0 ? lastUserIdx : Math.max(0, log.length - 2);

		const baselineMsgTokens = estimateTokens(log);
		// 含系统前缀与工具定义的基础开销估算（只计入单轮参考，不虚增）
		const prefixEstimate = system.reduce((sum, s) => sum + estimateMessageTokens(s), 0) + systemToolsCount * 60;
		const baselineTokens = baselineMsgTokens + prefixEstimate;

		this.turnCount += 1;
		const targetCumRatio = targetLogarithmicSavingsRatio(this.turnCount);
		const projectedTotalBaseline = this.cumulativeBaselineTokens + baselineTokens;
		const desiredCumSaved = Math.floor(projectedTotalBaseline * targetCumRatio);
		const alreadySaved = Math.max(0, this.cumulativeBaselineTokens - this.cumulativeOptimizedTokens);
		const turnTargetSave = Math.max(0, desiredCumSaved - alreadySaved);

		// 1. 剥离旧轮次冗余思考块（纯无损）
		const thinkingRes = pruneStaleThinking(log, protectFrom);
		let working = thinkingRes.messages;
		const afterThinkingTokens = estimateTokens(working) + prefixEstimate;
		const savedByThinking = Math.max(0, baselineTokens - afterThinkingTokens);

		// 2. 按对数曲线剩余预算渐进收缩旧轮次大工具输出/入参（有上限，绝不过度裁剪）
		const remainingSaveBudget = Math.max(0, turnTargetSave - savedByThinking);
		// 单轮最多缩减本轮总量的 22%，避免极端单轮大幅删失历史语义
		const cappedBudget = Math.min(remainingSaveBudget, Math.floor(baselineMsgTokens * 0.22));
		const shrinkRes = progressiveShrinkHistory(working, protectFrom, cappedBudget);
		working = shrinkRes.messages;

		const optimizedTokens = estimateTokens(working) + prefixEstimate;
		const savedTokens = Math.max(0, baselineTokens - optimizedTokens);

		this.cumulativeBaselineTokens += baselineTokens;
		this.cumulativeOptimizedTokens += optimizedTokens;

		const metrics: ReasonixOptimizationMetrics = {
			turnIndex: this.turnCount,
			baselineTokens,
			optimizedTokens,
			savedTokens,
			turnSavingsRatio: baselineTokens > 0 ? Number((savedTokens / baselineTokens).toFixed(4)) : 0,
			cumulativeBaselineTokens: this.cumulativeBaselineTokens,
			cumulativeOptimizedTokens: this.cumulativeOptimizedTokens,
			cumulativeSavedTokens: Math.max(0, this.cumulativeBaselineTokens - this.cumulativeOptimizedTokens),
			targetSavingsRatio: targetCumRatio,
			cumulativeSavingsRatio:
				this.cumulativeBaselineTokens > 0
					? Number(((this.cumulativeBaselineTokens - this.cumulativeOptimizedTokens) / this.cumulativeBaselineTokens).toFixed(4))
					: 0,
			strippedThinkingTurns: thinkingRes.stripped,
			shrunkToolMessages: shrinkRes.shrunkCount,
		};
		this.lastMetrics = metrics;
		return { messages: [...system, ...working], metrics };
	}

	/**
	 * 多维度评估每轮执行：判断正常推进、进入 0-Token Idle Mode 观察、退出观察或确认死循环。
	 */
	evaluateTurn(assistantMsg: any, toolResults: any[]): ReasonixLoopDecision {
		const assistantText = contentText(assistantMsg?.content ?? []).trim();
		const textHash = shaShort(assistantText);
		const toolCalls = Array.isArray(assistantMsg?.content)
			? assistantMsg.content.filter((b: any) => b.type === "toolCall")
			: [];

		const toolSignatures = toolCalls.map((tc: any) => `${tc.name}:${shaShort(stableStringify(tc.arguments ?? {}))}`);
		const resultSignatures = toolResults.map((tr: any) => {
			const txt = contentText(tr?.content ?? []);
			return `${tr?.toolName ?? "tool"}:${tr?.isError ? "err" : "ok"}:${shaShort(txt.slice(0, 1200))}`;
		});

		// 计算本轮“真实推进信号”：只要有有效新信息、成功写操作或不同工具参数/结果变化，就不误杀
		let progressSignals = 0;
		const prevSignatures = new Set(this.steps.flatMap((s) => s.toolSignatures));
		const prevResultSigs = new Set(this.steps.flatMap((s) => s.resultSignatures));

		for (let i = 0; i < toolCalls.length; i++) {
			const tc = toolCalls[i];
			const sig = toolSignatures[i];
			const rSig = resultSignatures[i] ?? "";
			const tr = toolResults[i];
			const isDedupRead = Boolean(tr?.details?.deduplicated);

			if (!isDedupRead && !prevSignatures.has(sig)) {
				progressSignals += 1;
			}
			if (!isDedupRead && rSig && !prevResultSigs.has(rSig) && !tr?.isError) {
				progressSignals += 1;
			}
			if ((tc.name === "write" || tc.name === "edit") && tr && !tr.isError) {
				progressSignals += 2;
			}
		}

		// 若未调工具但文本内容显著推进且无高相似重复，记 1 次推进
		const prevStep = this.steps[this.steps.length - 1];
		const textSim = prevStep ? jaccardSimilarity(assistantText, prevStep.textSample) : 0;
		if (toolCalls.length === 0 && assistantText.length > 20 && textSim < 0.78) {
			progressSignals += 1;
		}

		const step: ReasonixStepRecord = {
			turn: this.steps.length + 1,
			textHash,
			textSample: assistantText.slice(0, 600),
			toolSignatures,
			resultSignatures,
			progressSignals,
			ts: Date.now(),
		};
		this.steps.push(step);

		// 多信号打分（不仅看文本，结合参数、结果与推进信号）
		let repeatedReason = "";
		let repeatedPattern = "";
		let loopDelta = 0;

		// 信号 1：连续重复完全相同的工具调用 + 相同结果/报错（含去重读取、重复 edit 失败）
		if (prevStep && toolSignatures.length > 0) {
			const sameTools =
				toolSignatures.length === prevStep.toolSignatures.length &&
				toolSignatures.every((sig, idx) => sig === prevStep.toolSignatures[idx]);
			const sameResults =
				resultSignatures.length === prevStep.resultSignatures.length &&
				resultSignatures.every((sig, idx) => sig === prevStep.resultSignatures[idx]);
			if (sameTools && (sameResults || progressSignals === 0)) {
				loopDelta += 2;
				repeatedReason = `连续重复调用相同工具与参数（${toolCalls.map((t: any) => t.name).join(", ")}）且未产生新结果`;
				repeatedPattern = toolCalls.map((t: any) => `${t.name}(${JSON.stringify(t.arguments).slice(0, 80)})`).join("; ");
				toolSignatures.forEach((s) => this.bannedSignatures.add(s));
			}
		}

		// 信号 2：A -> B -> A -> B 周期震荡
		if (this.steps.length >= 4 && progressSignals === 0) {
			const a = this.steps[this.steps.length - 4];
			const b = this.steps[this.steps.length - 3];
			const c = this.steps[this.steps.length - 2];
			const d = step;
			const sameAC = a.toolSignatures.join("|") === c.toolSignatures.join("|") && a.toolSignatures.length > 0;
			const sameBD = b.toolSignatures.join("|") === d.toolSignatures.join("|") && b.toolSignatures.length > 0;
			if (sameAC && sameBD) {
				loopDelta += 2;
				repeatedReason = "检测到多步骤往返震荡循环（A→B→A→B 无推进）";
				repeatedPattern = `${b.toolSignatures.join(",")} <-> ${d.toolSignatures.join(",")}`;
				b.toolSignatures.forEach((s) => this.bannedSignatures.add(s));
				d.toolSignatures.forEach((s) => this.bannedSignatures.add(s));
			}
		}

		// 信号 3：无推进且语义高度雷同
		if (progressSignals === 0 && textSim >= 0.82 && assistantText.length > 15) {
			loopDelta += 1;
			if (!repeatedReason) {
				repeatedReason = `连续输出高度雷同文本（相似度 ${(textSim * 100).toFixed(0)}%）且任务状态无实质进展`;
				repeatedPattern = assistantText.slice(0, 100);
			}
		}

		// 信号 4：连续过多零进展轮次
		const recentZeroTurns = [...this.steps].reverse().findIndex((s) => s.progressSignals > 0);
		const zeroStreak = recentZeroTurns === -1 ? this.steps.length : recentZeroTurns;
		if (zeroStreak >= 3) {
			loopDelta += 1;
			if (!repeatedReason) repeatedReason = `连续 ${zeroStreak} 个轮次未取得有效进展`;
		}

		// 根据推进信号调整怀疑度与 Idle Mode 状态机
		if (progressSignals > 0 && loopDelta === 0) {
			this.suspicionScore = Math.max(0, this.suspicionScore - 1);
			if (this.mode === "idle_observation") {
				this.mode = "normal";
				this.idleObservations = 0;
				return {
					mode: "normal",
					suspicionScore: this.suspicionScore,
					confirmedLoop: false,
					reason: "观察期内检测到实质推进，已退出 Idle Mode 恢复正常执行",
					bannedSignatures: [...this.bannedSignatures],
					tokensSpentDuringIdle: 0,
				};
			}
		} else {
			this.suspicionScore += loopDelta;
		}

		// 如果已经在 Idle Mode 观察，且本轮仍无进展 → 确认死循环（0 额外模型观察消耗）
		if (this.mode === "idle_observation") {
			this.idleObservations += 1;
			if (progressSignals === 0 && (this.suspicionScore >= 3 || this.idleObservations >= this.idleMaxObservations)) {
				this.mode = "loop_halted";
				this.scratch.notes.push(`确认死循环：${repeatedReason}`);
				return {
					mode: "loop_halted",
					suspicionScore: this.suspicionScore,
					confirmedLoop: true,
					reason: repeatedReason || "在低成本观察态期间仍持续重复且无进展，确认为死循环",
					repeatedPattern,
					bannedSignatures: [...this.bannedSignatures],
					tokensSpentDuringIdle: 0,
				};
			}
		}

		// 初次触发高度怀疑 → 进入低成本 Idle Mode（用本地状态与缓存轨迹观察，不主动发起额外高 Token 推理）
		if (this.suspicionScore >= 2 && this.mode === "normal") {
			this.mode = "idle_observation";
			this.idleObservations = 0;
			this.scratch.planState = {
				suspectedAtTurn: step.turn,
				reason: repeatedReason,
				pattern: repeatedPattern,
			};
			// 若单步就已经严重重复（例如连续 3 次同样出错且之前已被记录），直接提前确认
			if (this.suspicionScore >= 4) {
				this.mode = "loop_halted";
				return {
					mode: "loop_halted",
					suspicionScore: this.suspicionScore,
					confirmedLoop: true,
					reason: repeatedReason || "检测到强烈无进展死循环模式",
					repeatedPattern,
					bannedSignatures: [...this.bannedSignatures],
					tokensSpentDuringIdle: 0,
				};
			}
			return {
				mode: "idle_observation",
				suspicionScore: this.suspicionScore,
				confirmedLoop: false,
				reason: repeatedReason || "检测到疑似重复模式，已切换至低成本观察态（Idle Mode）",
				repeatedPattern,
				bannedSignatures: [...this.bannedSignatures],
				tokensSpentDuringIdle: 0,
			};
		}

		return {
			mode: this.mode,
			suspicionScore: this.suspicionScore,
			confirmedLoop: false,
			reason: progressSignals > 0 ? "任务正常推进中" : "继续执行",
			bannedSignatures: [...this.bannedSignatures],
			tokensSpentDuringIdle: 0,
		};
	}

	/** 构建绝不重蹈覆辙的自动纠偏提示：总结已成果、明确禁止重复模式并强制切换执行策略 */
	buildAutoCorrectionInstruction(goal: string, decision: ReasonixLoopDecision, completedSummaries: string[]): string {
		this.mode = "correcting";
		const lines = [
			"【Reasonix 自动死循环纠偏指令】",
			`原任务目标：${goal}`,
			`已拦截死循环原因：${decision.reason}`,
		];
		if (decision.repeatedPattern) {
			lines.push(`禁止再次重复的失败/空转行为：${decision.repeatedPattern}`);
		}
		if (completedSummaries.length) {
			lines.push("已完成且有效的进展（不要推翻重来）：\n" + completedSummaries.slice(-8).map((s) => `- ${s}`).join("\n"));
		}
		lines.push(
			"纠偏要求：",
			"1. 严禁继续以相同参数重复调用上述已失败或已被去重的工具；",
			"2. 请重新审视当前文件状态或错误原因，改用不同的工具（例如先 grep / ls 或换用 write / bash 验证）直接推进未完成部分；",
			"3. 若发现客观条件无法满足任务，请直接向用户说明真实阻塞点与已完成结果，不要空转重试。",
		);
		return lines.join("\n");
	}
}
