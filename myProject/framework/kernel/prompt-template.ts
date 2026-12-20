import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import { estimateTokens } from "./compaction.ts";
import { isContinuationInstruction, type ContinuationAnalysis, type TaskCheckpointStore } from "./task-checkpoint.ts";

export interface PromptPlaceholderSpec {
	key: string;
	token: string;
	required: boolean;
	description: string;
}

export const PROMPT_PLACEHOLDERS: PromptPlaceholderSpec[] = [
	{
		key: "user_input",
		token: "{{user_input}}",
		required: true,
		description: "用户本轮输入的原始问题文本（保留原意，不做改写）",
	},
	{
		key: "task_recovery",
		token: "{{task_recovery}}",
		required: false,
		description: "任务中断或需要续接时注入的原目标、已完成步骤、中断点与待办列表",
	},
	{
		key: "retrieved_history",
		token: "{{retrieved_history}}",
		required: false,
		description: "系统按相关性与近期未完成优先级动态检索出的历史任务上下文",
	},
	{
		key: "external_dependencies",
		token: "{{external_dependencies}}",
		required: false,
		description: "本轮用户在输入框显式附加的文件、目录、代码片段与图片路径（与历史检索隔离）",
	},
];

export const DEFAULT_PROMPT_TEMPLATE = [
	"### [任务恢复与续接上下文]",
	"{{task_recovery}}",
	"",
	"### [相关历史任务检索]",
	"{{retrieved_history}}",
	"",
	"### [用户本轮显式附带依赖]",
	"{{external_dependencies}}",
	"",
	"### [当前用户请求]",
	"{{user_input}}",
].join("\n");

export interface PromptTemplateConfig {
	template: string;
	updatedAt: string;
	isDefault: boolean;
}

export interface ExternalFileAttachment {
	path: string;
	name?: string;
	kind?: "file" | "folder";
}

export interface ExternalSelectionAttachment {
	path: string;
	name?: string;
	from: number;
	to: number;
	code: string;
}

export interface ExternalDependenciesInput {
	refs?: ExternalFileAttachment[];
	selections?: ExternalSelectionAttachment[];
	imagePaths?: string[];
	nonVisionImageNotice?: boolean;
}

interface TaskEpisode {
	userSeq: number;
	startIdx: number;
	endIdx: number;
	goalText: string;
	messages: AgentMessage[];
	files: Set<string>;
	completed: boolean;
	interrupted: boolean;
	tokens: number;
}

const CJK_BIGRAM_RE = /[\u3400-\u9fff]{2,}/g;
const WORD_RE = /[a-z0-9_.-]{2,}/gi;

function extractFeatures(text: string): Set<string> {
	const features = new Set<string>();
	const lower = text.toLowerCase();
	for (const match of lower.matchAll(WORD_RE)) {
		features.add(match[0]);
	}
	for (const match of lower.matchAll(CJK_BIGRAM_RE)) {
		const seg = match[0];
		if (seg.length === 2) {
			features.add(seg);
		} else {
			for (let i = 0; i < seg.length - 1; i++) {
				features.add(seg.slice(i, i + 2));
			}
		}
	}
	return features;
}

function extractFilesFromMessages(msgs: AgentMessage[]): Set<string> {
	const files = new Set<string>();
	for (const m of msgs) {
		if (m.role === "assistant") {
			for (const b of (m.content ?? []) as any[]) {
				if (b.type === "toolCall" && typeof b.arguments?.path === "string") {
					files.add(b.arguments.path.replace(/\\/g, "/"));
				}
			}
		} else if (m.role === "user") {
			const txt = contentText(m.content as any);
			for (const match of txt.matchAll(/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+/g)) {
				files.add(match[0]);
			}
		}
	}
	return files;
}

function segmentEpisodes(messages: AgentMessage[]): TaskEpisode[] {
	const nonSystem = messages.filter((m) => m.role !== "system");
	const episodes: TaskEpisode[] = [];
	let currentStart = -1;
	let seq = -1;

	for (let i = 0; i < nonSystem.length; i++) {
		if (nonSystem[i].role === "user") {
			if (currentStart >= 0) {
				episodes.push(buildEpisode(seq, currentStart, i, nonSystem.slice(currentStart, i)));
			}
			currentStart = i;
			seq += 1;
		}
	}
	if (currentStart >= 0) {
		episodes.push(buildEpisode(seq, currentStart, nonSystem.length, nonSystem.slice(currentStart)));
	}
	return episodes;
}

function buildEpisode(userSeq: number, startIdx: number, endIdx: number, msgs: AgentMessage[]): TaskEpisode {
	const userText = contentText((msgs[0] as any)?.content ?? "").trim();
	const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant") as any;
	const interrupted = Boolean(
		!lastAssistant ||
			lastAssistant.stopReason === "error" ||
			lastAssistant.stopReason === "aborted" ||
			lastAssistant.stopReason === "toolUse" ||
			msgs[msgs.length - 1]?.role === "toolResult",
	);
	const completed = Boolean(lastAssistant && lastAssistant.stopReason === "stop");
	return {
		userSeq,
		startIdx,
		endIdx,
		goalText: userText,
		messages: msgs,
		files: extractFilesFromMessages(msgs),
		completed,
		interrupted,
		tokens: estimateTokens(msgs),
	};
}

function summarizeEpisode(ep: TaskEpisode): string {
	const parts: string[] = [`[历史轮次 #${ep.userSeq + 1}${ep.interrupted ? " · 未完结/曾中断" : ep.completed ? " · 已完结" : ""}]`];
	parts.push(`提问：${ep.goalText.slice(0, 320)}`);
	const actions: string[] = [];
	let finalReply = "";
	for (const m of ep.messages.slice(1)) {
		if (m.role === "assistant") {
			for (const b of (m.content ?? []) as any[]) {
				if (b.type === "toolCall") {
					const target = typeof b.arguments?.path === "string" ? `(${b.arguments.path})` : "";
					actions.push(`${b.name}${target}`);
				} else if (b.type === "text" && b.text?.trim()) {
					finalReply = b.text.trim();
				}
			}
			if ((m as any).errorMessage) {
				parts.push(`中断错误：${String((m as any).errorMessage).slice(0, 200)}`);
			}
		}
	}
	if (actions.length) {
		parts.push(`工具轨迹：${[...new Set(actions)].slice(0, 10).join(" -> ")}`);
	}
	if (finalReply) {
		parts.push(`阶段结论：${finalReply.slice(0, 400)}`);
	}
	return parts.join("\n");
}

/**
 * 动态 Prompt 模板管理器与上下文相关性检索器：
 * - 单一配置真源：<dataDir>/prompt-template.json
 * - 请求发送前在内存中瞬态组装完整 Prompt，绝不回写 session.jsonl 或 UI 对话记录
 */
export class PromptTemplateManager {
	private readonly file: string;
	private config: PromptTemplateConfig;

	constructor(dataDir: string) {
		fs.mkdirSync(dataDir, { recursive: true });
		this.file = path.join(dataDir, "prompt-template.json");
		this.config = this.load();
	}

	private load(): PromptTemplateConfig {
		try {
			if (fs.existsSync(this.file)) {
				const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
				if (parsed && typeof parsed.template === "string" && parsed.template.trim()) {
					return {
						template: parsed.template,
						updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
						isDefault: parsed.template.trim() === DEFAULT_PROMPT_TEMPLATE.trim(),
					};
				}
			}
		} catch {
			// 模板文件损坏时安全回落默认模板
		}
		return {
			template: DEFAULT_PROMPT_TEMPLATE,
			updatedAt: new Date().toISOString(),
			isDefault: true,
		};
	}

	getState() {
		return {
			template: this.config.template,
			defaultTemplate: DEFAULT_PROMPT_TEMPLATE,
			updatedAt: this.config.updatedAt,
			isDefault: this.config.template.trim() === DEFAULT_PROMPT_TEMPLATE.trim(),
			placeholders: PROMPT_PLACEHOLDERS,
			warnings: this.validate(this.config.template).warnings,
		};
	}

	validate(template: string): { valid: boolean; warnings: string[]; sanitized: string } {
		const warnings: string[] = [];
		const trimmed = typeof template === "string" ? template.trim() : "";
		if (!trimmed) {
			return {
				valid: false,
				warnings: ["模板不能为空，已自动回退到默认模板"],
				sanitized: DEFAULT_PROMPT_TEMPLATE,
			};
		}
		if (trimmed.length > 16000) {
			return {
				valid: false,
				warnings: ["模板过长（超过 16000 字符）"],
				sanitized: trimmed.slice(0, 16000),
			};
		}
		let sanitized = trimmed;
		if (!sanitized.includes("{{user_input}}")) {
			warnings.push("模板缺少 {{user_input}} 占位符，请求组装时将自动在末尾追加用户原问题以确保可用性");
		}
		return { valid: true, warnings, sanitized };
	}

	save(template: string) {
		const check = this.validate(template);
		if (!check.valid && !template.trim()) {
			throw new Error("Prompt 模板不能为空");
		}
		this.config = {
			template: check.sanitized,
			updatedAt: new Date().toISOString(),
			isDefault: check.sanitized.trim() === DEFAULT_PROMPT_TEMPLATE.trim(),
		};
		const tmp = `${this.file}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2) + "\n", "utf8");
		fs.renameSync(tmp, this.file);
		return this.getState();
	}

	reset() {
		this.config = {
			template: DEFAULT_PROMPT_TEMPLATE,
			updatedAt: new Date().toISOString(),
			isDefault: true,
		};
		if (fs.existsSync(this.file)) {
			fs.rmSync(this.file, { force: true });
		}
		return this.getState();
	}

	formatExternalDependencies(deps?: ExternalDependenciesInput): string {
		if (!deps) return "（本轮未附带外部文件或代码片段）";
		const blocks: string[] = [];
		if (deps.refs?.length) {
			blocks.push(
				"附带工作区文件/目录（与历史自动检索隔离，按需使用 read 读取）：\n" +
					deps.refs.map((r) => `- ${r.path}${r.kind === "folder" ? "/" : ""}`).join("\n"),
			);
		}
		if (deps.selections?.length) {
			blocks.push(
				"附带用户框选代码片段：\n" +
					deps.selections
						.map((s) => {
							const ext = (s.name ?? s.path).split(".").pop() ?? "";
							return `\`\`\`${ext}\n// ${s.path}:${s.from}-${s.to}\n${s.code}\n\`\`\``;
						})
						.join("\n\n"),
			);
		}
		if (deps.imagePaths?.length) {
			blocks.push("附带图片路径：\n" + deps.imagePaths.map((p) => `- ${p}`).join("\n"));
		}
		if (deps.nonVisionImageNotice) {
			blocks.push("（注：当前模型未启用识图能力，图片以路径文本方式提供）");
		}
		return blocks.length ? blocks.join("\n\n") : "（本轮未附带外部文件或代码片段）";
	}

	/**
	 * 基于相关性 + 近期未完成度检索真正相关的历史片段，避免“开头+结尾”机械截取漏掉近期中断任务或误关联旧任务。
	 */
	retrieveRelevantHistory(
		userInput: string,
		historyMessages: AgentMessage[],
		deps: ExternalDependenciesInput | undefined,
		continuation: ContinuationAnalysis,
	): string {
		const episodes = segmentEpisodes(historyMessages);
		// 排除当前正在提交/刚刚追加的最后一轮自身，仅检索过往历史轮次
		if (episodes.length === 0) {
			return "（暂无历史对话上下文）";
		}

		// 如果“继续”指令置信度不足且存在多个候选任务，明确告知模型先向用户确认目标
		if (continuation.isContinuation && continuation.shouldClarify) {
			const recentTitles = episodes
				.slice(-4)
				.map((ep) => `- 轮次 #${ep.userSeq + 1}: ${ep.goalText.slice(0, 80)}${ep.completed ? "（已完结）" : ""}`)
				.join("\n");
			return [
				"（注意：当前未检测到高置信度的未完成或中断任务。请勿擅自将“继续”绑定到已完结的历史任务，请先简短列出最近任务并请用户确认需要继续哪一项。）",
				recentTitles ? `最近对话概览：\n${recentTitles}` : "",
			]
				.filter(Boolean)
				.join("\n");
		}

		const queryFeatures = extractFeatures(userInput);
		const depFiles = new Set<string>([
			...(deps?.refs?.map((r) => r.path) ?? []),
			...(deps?.selections?.map((s) => s.path) ?? []),
		]);

		const totalEpisodes = episodes.length;
		const scored = episodes.map((ep, idx) => {
			let score = 0;
			const epFeatures = extractFeatures(ep.goalText);

			// 1. 续接匹配优先级最高
			if (continuation.targetUserSeq !== undefined && ep.userSeq === continuation.targetUserSeq) {
				score += 100;
			}
			// 2. 近期未完结/中断任务高加权
			const recencyWeight = (idx + 1) / totalEpisodes;
			if (ep.interrupted) score += 25 * recencyWeight;
			// 最近 2 轮适度加权，防止最新上下文丢失
			if (idx >= totalEpisodes - 2) score += 12 * recencyWeight;

			// 3. 文件路径重合度
			for (const f of depFiles) {
				if (ep.files.has(f)) score += 30;
			}
			// 4. 关键词与二元组语义重合度
			let overlap = 0;
			for (const tok of queryFeatures) {
				if (epFeatures.has(tok)) overlap += 1;
			}
			if (queryFeatures.size > 0) {
				score += (overlap / Math.max(1, Math.min(queryFeatures.size, 8))) * 35;
			}

			// 5. 抑制与当前输入无文件重合且已完结的远期旧任务
			if (ep.completed && overlap === 0 && idx < totalEpisodes - 2 && !continuation.isContinuation) {
				score -= 10;
			}
			// 如果用户在输入中明确表达新指令且与旧完成任务几乎零重合，不强行拉入旧已完成任务
			if (ep.completed && overlap === 0 && continuation.isContinuation && continuation.targetUserSeq !== ep.userSeq) {
				score -= 20;
			}

			return { ep, score, overlap };
		});

		scored.sort((a, b) => b.score - a.score || b.ep.userSeq - a.ep.userSeq);

		// 选取最相关的前若干轮（控制总 token 预算），并排除低分无关旧任务
		const minScore = continuation.isContinuation ? 15 : 8;
		const chosen: TaskEpisode[] = [];
		let tokenBudget = 2200;
		for (const item of scored) {
			if (item.score < minScore && chosen.length > 0) continue;
			if (item.score <= 0 && !isContinuationInstruction(userInput)) continue;
			const cost = Math.min(item.ep.tokens, 550);
			if (chosen.length >= 4 || (chosen.length > 0 && tokenBudget - cost < 0)) break;
			chosen.push(item.ep);
			tokenBudget -= cost;
		}

		if (!chosen.length) {
			return "（未检出与本轮请求强相关的历史任务记录）";
		}

		// 按时间顺序输出已选中的相关轮次
		chosen.sort((a, b) => a.userSeq - b.userSeq);
		return chosen.map(summarizeEpisode).join("\n\n");
	}

	/**
	 * 依据当前模板在请求发送前动态组装内部 Prompt（纯内存态，不入库）。
	 */
	assembleRequestPrompt(params: {
		rawUserInput: string;
		historyMessages: AgentMessage[];
		deps?: ExternalDependenciesInput;
		checkpointStore: TaskCheckpointStore;
		forceContinue?: boolean;
		extraRecoveryNote?: string;
	}): { assembledPrompt: string; continuation: ContinuationAnalysis } {
		const continuation = params.checkpointStore.analyzeContinuation(
			params.rawUserInput,
			params.historyMessages,
			params.forceContinue,
		);

		let recoveryText = "（当前为正常交互，无中断恢复任务）";
		if (continuation.checkpoint) {
			recoveryText = params.checkpointStore.formatRecoveryBlock(
				continuation.checkpoint,
				params.extraRecoveryNote,
			);
		} else if (continuation.isContinuation && continuation.shouldClarify) {
			recoveryText = `注意：用户输入了疑似续接指令（“${params.rawUserInput}”），但系统检测到 ${continuation.reason}。严禁擅自将此指令关联到不相关的历史任务；请礼貌向用户确认要继续的具体目标。`;
		} else if (params.extraRecoveryNote) {
			recoveryText = params.extraRecoveryNote;
		}

		const historyText = this.retrieveRelevantHistory(
			params.rawUserInput,
			params.historyMessages,
			params.deps,
			continuation,
		);
		const depsText = this.formatExternalDependencies(params.deps);

		const tpl = this.config.template?.trim() ? this.config.template : DEFAULT_PROMPT_TEMPLATE;
		let assembled = tpl
			.replaceAll("{{task_recovery}}", recoveryText)
			.replaceAll("{{retrieved_history}}", historyText)
			.replaceAll("{{external_dependencies}}", depsText)
			.replaceAll("{{user_input}}", params.rawUserInput);

		if (!tpl.includes("{{user_input}}")) {
			assembled = `${assembled}\n\n### [当前用户请求]\n${params.rawUserInput}`;
		}

		return { assembledPrompt: assembled, continuation };
	}
}
