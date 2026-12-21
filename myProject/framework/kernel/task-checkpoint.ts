import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";

export type TaskStatus = "idle" | "running" | "interrupted" | "completed" | "loop_aborted";

export interface TaskStepRecord {
	tool: string;
	target?: string;
	summary: string;
	ok: boolean;
	ts: number;
}

export interface TaskCheckpoint {
	taskId: string;
	goal: string;
	status: TaskStatus;
	userMessageSeq: number;
	startedAt: number;
	updatedAt: number;
	interruptedAt?: number;
	interruptReason?: string;
	interruptionPoint?: string;
	completedSteps: TaskStepRecord[];
	pendingSteps: string[];
	touchedFiles: string[];
	autoCorrectionAttempts: number;
	lastError?: string;
}

export interface ContinuationAnalysis {
	isContinuation: boolean;
	confidence: "high" | "medium" | "low";
	reason: string;
	checkpoint?: TaskCheckpoint;
	targetUserSeq?: number;
	shouldClarify: boolean;
}

const CONTINUATION_EXACT_RE =
	/^(继续|接着|接着做|继续做|继续执行|往下|往下做|继续完成|恢复|接着刚才|刚才那个|continue|go on|keep going|resume|proceed|carry on)([!！。.\s]*)$/i;
const CONTINUATION_PHRASE_RE =
	/^(请)?(继续|接着|恢复|帮我继续|继续完成|继续刚才|continue|resume|keep going|go ahead)/i;

export function isContinuationInstruction(text: string): boolean {
	const clean = text.trim();
	if (!clean) return false;
	if (CONTINUATION_EXACT_RE.test(clean)) return true;
	return clean.length <= 36 && CONTINUATION_PHRASE_RE.test(clean);
}

function summarizeArgs(name: string, args: Record<string, unknown>): string {
	if (typeof args.path === "string" && args.path.trim()) return args.path.trim();
	if (name === "bash" && typeof args.command === "string") return args.command.slice(0, 80);
	if (name === "grep" && typeof args.pattern === "string") return args.pattern.slice(0, 60);
	return "";
}

/**
 * 任务检查点与中断恢复管理器：
 * - 持久化当前任务目标、已完成步骤、修改文件、中断点与待办步骤
 * - 重启进程后若发现遗留 running 检查点，自动转标为 interrupted(server_restarted)
 */
export class TaskCheckpointStore {
	private readonly file: string;
	private current: TaskCheckpoint | null = null;

	constructor(dataDir: string) {
		fs.mkdirSync(dataDir, { recursive: true });
		this.file = path.join(dataDir, "task-checkpoint.json");
		this.current = this.loadFromDisk();
		if (this.current && this.current.status === "running") {
			this.current.status = "interrupted";
			this.current.interruptedAt = Date.now();
			this.current.interruptReason = "服务在任务执行期间重启或意外退出";
			this.current.interruptionPoint = this.current.interruptionPoint || "process_terminated";
			this.save();
		}
	}

	private loadFromDisk(): TaskCheckpoint | null {
		try {
			if (!fs.existsSync(this.file)) return null;
			const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
			if (!parsed || typeof parsed.goal !== "string") return null;
			return parsed as TaskCheckpoint;
		} catch {
			return null;
		}
	}

	private save(): void {
		try {
			if (!this.current) {
				if (fs.existsSync(this.file)) fs.rmSync(this.file, { force: true });
				return;
			}
			const tmp = `${this.file}.tmp`;
			fs.writeFileSync(tmp, JSON.stringify(this.current, null, 2) + "\n", "utf8");
			fs.renameSync(tmp, this.file);
		} catch {
			// 检查点落盘异常不阻断执行
		}
	}

	getSnapshot(): TaskCheckpoint | null {
		return this.current ? { ...this.current, completedSteps: [...this.current.completedSteps], pendingSteps: [...this.current.pendingSteps], touchedFiles: [...this.current.touchedFiles] } : null;
	}

	startTask(goal: string, userMessageSeq: number, reuseExisting = false): TaskCheckpoint {
		const now = Date.now();
		if (reuseExisting && this.current && (this.current.status === "interrupted" || this.current.status === "loop_aborted")) {
			this.current.status = "running";
			this.current.updatedAt = now;
			this.current.interruptedAt = undefined;
			this.current.interruptReason = undefined;
			this.save();
			return this.getSnapshot()!;
		}
		this.current = {
			taskId: `task-${now}-${Math.random().toString(36).slice(2, 6)}`,
			goal: goal.trim().slice(0, 600),
			status: "running",
			userMessageSeq,
			startedAt: now,
			updatedAt: now,
			completedSteps: [],
			pendingSteps: [],
			touchedFiles: [],
			autoCorrectionAttempts: 0,
		};
		this.save();
		return this.getSnapshot()!;
	}

	recordToolStep(toolName: string, args: Record<string, unknown>, ok: boolean, errorText?: string): void {
		if (!this.current) return;
		const target = summarizeArgs(toolName, args);
		const summary = `${toolName}${target ? `(${target})` : ""} -> ${ok ? "成功" : `失败${errorText ? `: ${errorText.slice(0, 120)}` : ""}`}`;
		this.current.completedSteps.push({
			tool: toolName,
			target: target || undefined,
			summary,
			ok,
			ts: Date.now(),
		});
		if (this.current.completedSteps.length > 40) {
			this.current.completedSteps = this.current.completedSteps.slice(-40);
		}
		if (ok && (toolName === "write" || toolName === "edit") && target && !this.current.touchedFiles.includes(target)) {
			this.current.touchedFiles.push(target);
		}
		this.current.interruptionPoint = ok ? `after_${toolName}${target ? `:${target}` : ""}` : `failed_${toolName}${target ? `:${target}` : ""}`;
		this.current.updatedAt = Date.now();
		this.save();
	}

	setPendingSteps(steps: string[]): void {
		if (!this.current) return;
		this.current.pendingSteps = steps.filter(Boolean).slice(0, 12);
		this.current.updatedAt = Date.now();
		this.save();
	}

	incrementAutoCorrection(): number {
		if (!this.current) return 0;
		this.current.autoCorrectionAttempts += 1;
		this.current.updatedAt = Date.now();
		this.save();
		return this.current.autoCorrectionAttempts;
	}

	markInterrupted(reason: string, point?: string, status: "interrupted" | "loop_aborted" = "interrupted"): void {
		if (!this.current) return;
		const now = Date.now();
		this.current.status = status;
		this.current.interruptedAt = now;
		this.current.updatedAt = now;
		this.current.interruptReason = reason.slice(0, 400);
		if (point) this.current.interruptionPoint = point;
		this.current.lastError = reason.slice(0, 400);
		this.save();
	}

	markCompleted(): void {
		if (!this.current) return;
		this.current.status = "completed";
		this.current.updatedAt = Date.now();
		this.current.pendingSteps = [];
		this.current.interruptReason = undefined;
		this.save();
	}

	clear(): void {
		this.current = null;
		this.save();
	}

	/**
	 * 评估用户“继续”指令应该关联到哪一个任务，并在置信度不足时拒绝盲目关联无关旧任务。
	 */
	analyzeContinuation(userInput: string, messages: AgentMessage[], forceContinue = false): ContinuationAnalysis {
		const isCont = forceContinue || isContinuationInstruction(userInput);
		if (!isCont) {
			return { isContinuation: false, confidence: "low", reason: "非续接型指令", shouldClarify: false };
		}

		// 1. 优先命中存在明确中断/循环中止检查点的活跃任务
		if (this.current && (this.current.status === "interrupted" || this.current.status === "loop_aborted")) {
			return {
				isContinuation: true,
				confidence: "high",
				reason: `命中已保存的中断任务检查点（${this.current.status}）`,
				checkpoint: this.getSnapshot()!,
				targetUserSeq: this.current.userMessageSeq,
				shouldClarify: false,
			};
		}

		// 2. 无持久化中断状态时，检查历史消息最后一轮是否存在错误中断、被中止或遗留待办
		const nonSystem = messages.filter((m) => m.role !== "system");
		let lastUserIdx = -1;
		let userSeq = -1;
		for (let i = 0; i < nonSystem.length; i++) {
			if (nonSystem[i].role === "user") {
				lastUserIdx = i;
				userSeq += 1;
			}
		}

		if (lastUserIdx < 0) {
			return {
				isContinuation: true,
				confidence: "low",
				reason: "当前会话没有任何历史任务记录",
				shouldClarify: true,
			};
		}

		const lastTail = nonSystem.slice(lastUserIdx);
		const lastUserText = contentText((nonSystem[lastUserIdx] as any).content ?? []).trim();
		const lastAssistant = [...lastTail].reverse().find((m) => m.role === "assistant") as any;
		const hasErrorOrAborted =
			lastAssistant && (lastAssistant.stopReason === "error" || lastAssistant.stopReason === "aborted");
		const hasPendingToolCall =
			lastTail[lastTail.length - 1]?.role === "toolResult" ||
			(lastAssistant?.content ?? []).some((b: any) => b.type === "toolCall");
		const lastText = lastAssistant ? contentText(lastAssistant.content ?? []).trim() : "";
		const looksIncompletePlan =
			/(接下来|下一步|待办|尚未完成|请稍等|需要继续|未完成|TODO|next step)/i.test(lastText) ||
			!lastAssistant;

		if (hasErrorOrAborted || (hasPendingToolCall && lastAssistant?.stopReason === "toolUse") || !lastAssistant) {
			const derived: TaskCheckpoint = {
				taskId: `derived-${Date.now()}`,
				goal: lastUserText.slice(0, 500),
				status: "interrupted",
				userMessageSeq: userSeq,
				startedAt: Number((nonSystem[lastUserIdx] as any).timestamp ?? Date.now()),
				updatedAt: Date.now(),
				interruptedAt: Date.now(),
				interruptReason: lastAssistant?.errorMessage || "上一轮响应未正常收尾",
				interruptionPoint: hasPendingToolCall ? "after_tool_execution" : "assistant_response",
				completedSteps: [],
				pendingSteps: [],
				touchedFiles: [],
				autoCorrectionAttempts: 0,
			};
			return {
				isContinuation: true,
				confidence: "high",
				reason: "最近一轮任务存在未完成工具调用或异常终止",
				checkpoint: derived,
				targetUserSeq: userSeq,
				shouldClarify: false,
			};
		}

		if (looksIncompletePlan && !isContinuationInstruction(lastUserText)) {
			const derived: TaskCheckpoint = {
				taskId: `derived-${Date.now()}`,
				goal: lastUserText.slice(0, 500),
				status: "interrupted",
				userMessageSeq: userSeq,
				startedAt: Number((nonSystem[lastUserIdx] as any).timestamp ?? Date.now()),
				updatedAt: Date.now(),
				interruptReason: "上一轮回复包含未完结的后续步骤",
				interruptionPoint: "assistant_plan_pause",
				completedSteps: [],
				pendingSteps: [],
				touchedFiles: [],
				autoCorrectionAttempts: 0,
			};
			return {
				isContinuation: true,
				confidence: "medium",
				reason: "最近一轮回复似乎处于分段/暂停状态",
				checkpoint: derived,
				targetUserSeq: userSeq,
				shouldClarify: false,
			};
		}

		// 如果最近一轮已经圆满完成，绝对不能把“继续”强行嫁接到更早之前的已完成旧任务
		return {
			isContinuation: true,
			confidence: "low",
			reason: "当前没有明确未完成或已中断的任务，无法高置信度判断“继续”指代哪项历史任务",
			shouldClarify: true,
		};
	}

	/** 格式化检查点为供 Prompt 模板填充的结构化恢复说明 */
	formatRecoveryBlock(checkpoint: TaskCheckpoint, reasonNote?: string): string {
		const lines: string[] = [
			`- 任务 ID：${checkpoint.taskId}`,
			`- 原始任务目标：${checkpoint.goal}`,
			`- 当前状态：${checkpoint.status}${checkpoint.interruptReason ? `（原因：${checkpoint.interruptReason}）` : ""}`,
		];
		if (checkpoint.interruptionPoint) {
			lines.push(`- 精确中断点：${checkpoint.interruptionPoint}`);
		}
		if (checkpoint.touchedFiles.length) {
			lines.push(`- 已修改/生成文件：${checkpoint.touchedFiles.join("、")}`);
		}
		if (checkpoint.completedSteps.length) {
			const recentSteps = checkpoint.completedSteps.slice(-10).map((s, idx) => `  ${idx + 1}. ${s.summary}`);
			lines.push("- 已完成步骤（切勿无故重复执行）：\n" + recentSteps.join("\n"));
		}
		if (checkpoint.pendingSteps.length) {
			lines.push("- 待完成步骤：\n" + checkpoint.pendingSteps.map((s) => `  - ${s}`).join("\n"));
		}
		if (reasonNote) {
			lines.push(`- 恢复要求：${reasonNote}`);
		} else {
			lines.push("- 恢复要求：请直接从上述中断点与未完成部分衔接执行，避免重复已成功步骤，也不要遗漏未完成环节。");
		}
		return lines.join("\n");
	}
}
