/**
 * Kernel 层规范：任务检查点契约（propmt-6 职责审计后保留，spec §5）。
 * 续作指令识别、检查点持久化与中断恢复管理器实现位于 other/kernel/task-checkpoint.ts。
 */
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
