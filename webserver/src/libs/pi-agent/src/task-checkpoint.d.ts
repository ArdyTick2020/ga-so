import type { AgentMessage } from "@earendil-works/pi-agent-core";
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
export declare function isContinuationInstruction(text: string): boolean;
/**
 * 任务检查点与中断恢复管理器：
 * - 持久化当前任务目标、已完成步骤、修改文件、中断点与待办步骤
 * - 重启进程后若发现遗留 running 检查点，自动转标为 interrupted(server_restarted)
 */
export declare class TaskCheckpointStore {
    private readonly file;
    private current;
    constructor(dataDir: string);
    private loadFromDisk;
    private save;
    getSnapshot(): TaskCheckpoint | null;
    startTask(goal: string, userMessageSeq: number, reuseExisting?: boolean): TaskCheckpoint;
    recordToolStep(toolName: string, args: Record<string, unknown>, ok: boolean, errorText?: string): void;
    setPendingSteps(steps: string[]): void;
    incrementAutoCorrection(): number;
    markInterrupted(reason: string, point?: string, status?: "interrupted" | "loop_aborted"): void;
    markCompleted(): void;
    clear(): void;
    /**
     * 评估用户“继续”指令应该关联到哪一个任务，并在置信度不足时拒绝盲目关联无关旧任务。
     */
    analyzeContinuation(userInput: string, messages: AgentMessage[], forceContinue?: boolean): ContinuationAnalysis;
    /** 格式化检查点为供 Prompt 模板填充的结构化恢复说明 */
    formatRecoveryBlock(checkpoint: TaskCheckpoint, reasonNote?: string): string;
}
