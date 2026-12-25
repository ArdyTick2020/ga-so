/**
 * abc.ts — Task 工具群的共享契约（固定文件名，不得改名；工具群级）。
 *
 * 二十个子工具（todo/ask/log/progress/status/dependency/recovery/delegate/
 * definition/schedule/branch/retry/timeout/cancellation/idempotency/
 * checkpoint/context/artifact/approval/observability）共享：
 *  - 统一任务记录与状态机（本文件声明，实现分布于 src/*）；
 *  - 统一错误分类 TaskError（kind + 可重试/是否需用户介入/可否恢复/副作用标记，
 *    满足 propmt-5 §8「错误须能指导 Agent 下一步动作」）；
 *  - 统一存储文档形态（schemaVersion、原子写入模式沿用既有 SessionStore 约定，
 *    见 RESEARCH.md 阶段一）。
 *
 * Agent 不得直接 import 本文件；唯一入口为 bin.ts（见 §3.2）。本文件的类型
 * 经由 bin.ts 的工厂签名间接构成工具参数面。
 */

import { createHash, randomBytes } from "node:crypto";

/* ---------------- 错误 ---------------- */

export type TaskErrorKind =
	| "invalid-params"
	| "not-found"
	| "conflict"
	| "invalid-transition"
	| "cycle"
	| "blocked"
	| "expired"
	| "already-decided"
	| "fingerprint-mismatch"
	| "unsupported"
	| "store-corrupt"
	| "timeout"
	| "cancelled"
	| "quota"
	| "permission";

/**
 * 统一错误：kind 为稳定分类；retryable/needsUser/recoverable/sideEffect
 * 四个布尔/枚举字段直接回答「能否重试、是否需用户、可否恢复、是否已产生副作用」。
 * sideEffect: none=未产生副作用；possible=可能已产生（结果未知）；committed=副作用已承诺。
 */
export class TaskError extends Error {
	readonly kind: TaskErrorKind;
	readonly retryable: boolean;
	readonly needsUser: boolean;
	readonly recoverable: boolean;
	readonly sideEffect: "none" | "possible" | "committed";
	constructor(
		kind: TaskErrorKind,
		message: string,
		opts: { retryable?: boolean; needsUser?: boolean; recoverable?: boolean; sideEffect?: TaskError["sideEffect"] } = {},
	) {
		super(message);
		this.name = "TaskError";
		this.kind = kind;
		this.retryable = opts.retryable ?? false;
		this.needsUser = opts.needsUser ?? false;
		this.recoverable = opts.recoverable ?? (kind === "timeout" || kind === "blocked");
		this.sideEffect = opts.sideEffect ?? "none";
	}
}

/* ---------------- 标识与时间 ---------------- */

export interface Clock {
	now(): number;
}
export interface IdGen {
	newId(prefix: string): string;
}

export const systemClock: Clock = { now: () => Date.now() };
export const defaultIdGen: IdGen = {
	newId(prefix: string): string {
		return `${prefix}-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
	},
};

/** 任意 JSON 值指纹（幂等/审批参数绑定）：键序无关的规范化序列化后 sha256 */
export function fingerprintOf(value: unknown): string {
	const canonical = (v: unknown): unknown => {
		if (Array.isArray(v)) return v.map(canonical);
		if (v && typeof v === "object") {
			const out: Record<string, unknown> = {};
			for (const k of Object.keys(v as Record<string, unknown>).sort()) {
				out[k] = canonical((v as Record<string, unknown>)[k]);
			}
			return out;
		}
		return v;
	};
	return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

/* ---------------- 任务与状态机 ---------------- */

export type TaskStatus =
	| "pending"
	| "ready"
	| "running"
	| "waiting"
	| "blocked"
	| "suspended"
	| "completed"
	| "failed"
	| "cancelled";

/** 合法状态转换表（终态无出边；failed 的恢复出边仅经 Recovery 内部通道，见 persist.ts） */
export const LEGAL_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
	pending: ["ready", "blocked", "cancelled"],
	ready: ["running", "blocked", "pending", "cancelled"],
	running: ["waiting", "blocked", "suspended", "completed", "failed", "cancelled"],
	waiting: ["running", "suspended", "cancelled"],
	blocked: ["pending", "ready", "failed", "cancelled"],
	suspended: ["pending", "ready", "cancelled"],
	completed: [],
	failed: [],
	cancelled: [],
};

export const TERMINAL_STATUSES: TaskStatus[] = ["completed", "failed", "cancelled"];

export interface StatusHistoryEntry {
	from: TaskStatus | null;
	to: TaskStatus;
	at: number;
	reason?: string;
	actor: string;
}

/** 任务定义（Definition 工具所有；版本随更新递增，执行期修改受限） */
export interface TaskDefinition {
	title: string;
	goal: string;
	description?: string;
	inputs?: Record<string, { type?: string; required?: boolean; description?: string }>;
	outputs?: string;
	scope?: string;
	prohibitions?: string[];
	preconditions?: string[];
	completionCriteria?: string[];
	acceptanceCriteria?: string[];
	resourceLimits?: {
		maxTodos?: number;
		timeoutMs?: number;
		maxRecoveries?: number;
		maxDelegationDepth?: number;
	};
	version: number;
	createdAt: number;
	updatedAt: number;
}

export interface CancelState {
	state: "requested" | "cancelling" | "cancelled" | "cancel-failed";
	reason?: string;
	requestedAt: number;
	confirmedAt?: number;
}

export interface ClaimState {
	claimedBy: string;
	claimedAt: number;
	leaseExpiresAt: number;
}

/** 任务主记录（定义 + 状态 + 控制面字段合一；上下文独立字段防聊天历史混入） */
export interface TaskRecord {
	taskId: string;
	parentTaskId?: string;
	definition: TaskDefinition;
	status: TaskStatus;
	statusVersion: number;
	statusHistory: StatusHistoryEntry[];
	priority: number;
	timeoutMs?: number;
	deadlineAt?: number;
	cancel?: CancelState;
	claim?: ClaimState;
	recoveryCount: number;
	progressOverride?: { value: number | null; note?: string; updatedAt: number; source: "manual" } | null;
	context: Record<string, unknown>;
	contextVersion: number;
	depth: number;
	createdAt: number;
	updatedAt: number;
}

/* ---------------- Todo ---------------- */

export type TodoStatus = "pending" | "in_progress" | "completed" | "blocked" | "cancelled";

export interface TodoHistoryEntry {
	at: number;
	kind: "created" | "updated" | "status" | "reordered" | "removed";
	detail?: string;
}

export interface TodoItem {
	todoId: string;
	taskId: string;
	subTaskId?: string;
	title: string;
	status: TodoStatus;
	priority: number;
	weight: number;
	sortOrder: number;
	history: TodoHistoryEntry[];
	createdAt: number;
	updatedAt: number;
	version: number;
}

/* ---------------- Dependency ---------------- */

export interface DependencyEdge {
	taskId: string;
	dependsOnTaskId: string;
	createdAt: number;
}

/* ---------------- Log ---------------- */

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
	seq: number;
	taskId?: string;
	subTaskId?: string;
	level: LogLevel;
	type: string;
	message: string;
	at: number;
	durationMs?: number;
	toolCallId?: string;
	batchId?: string;
	data?: Record<string, unknown>;
}

/* ---------------- Checkpoint ---------------- */

export interface CheckpointPayload {
	status: TaskStatus;
	context: Record<string, unknown>;
	todos: Array<{ todoId: string; status: TodoStatus }>;
	progressOverride: TaskRecord["progressOverride"];
	completedSteps: string[];
	pendingSteps: string[];
}

export interface CheckpointRecord {
	checkpointId: string;
	taskId: string;
	parentCheckpointId?: string;
	schemaVersion: number;
	label?: string;
	createdAt: number;
	payload: CheckpointPayload;
	integrity: string;
}

/* ---------------- Artifact ---------------- */

export interface ArtifactRecord {
	artifactId: string;
	taskId: string;
	stepId?: string;
	name: string;
	kind: "intermediate" | "final";
	mime: string;
	/** 相对工作区的路径（注册时校验仍在工作区内；内容读取复用 read 工具语义之外仅取元信息） */
	path: string;
	sizeBytes: number;
	sha256: string;
	version: number;
	description?: string;
	createdAt: number;
	updatedAt: number;
}

/* ---------------- Ask / Approval ---------------- */

export interface AskQuestion {
	id: string;
	text: string;
	description?: string;
	kind: "single" | "multi" | "text";
	options?: Array<{ id: string; label: string }>;
	required: boolean;
	defaultValue?: string | string[];
}

export interface AskAnswer {
	questionId: string;
	values: string[];
	answeredAt: number;
}

export interface AskRecord {
	askId: string;
	taskId?: string;
	questions: AskQuestion[];
	status: "pending" | "answered" | "cancelled" | "timed_out";
	answers?: AskAnswer[];
	createdAt: number;
	expiresAt?: number;
	answeredAt?: number;
	cancelReason?: string;
}

export interface ApprovalRecord {
	approvalId: string;
	taskId?: string;
	operation: string;
	/** 操作关键参数的规范化指纹（绑定审批与操作，防批后篡改） */
	paramsFingerprint: string;
	paramsSummary?: string;
	status: "pending" | "approved" | "rejected" | "revoked" | "expired" | "consumed";
	reason?: string;
	createdAt: number;
	expiresAt?: number;
	decidedAt?: number;
	/** 裁决来源（仅宿主可信通道写入，如 "user-ui"；Agent 不可填） */
	decidedBy?: string;
	consumedAt?: number;
	consumedWithFingerprint?: string;
}

/* ---------------- Idempotency / Retry ---------------- */

export type IdempotencyStatus = "in_progress" | "completed" | "failed" | "unknown";

export interface IdempotencyRecord {
	key: string;
	operationId: string;
	fingerprint: string;
	status: IdempotencyStatus;
	resultRef?: string;
	createdAt: number;
	updatedAt: number;
	expiresAt?: number;
	attempts: number;
}

export interface RetryPolicy {
	maxAttempts: number;
	initialDelayMs: number;
	backoffCoefficient: number;
	maxDelayMs: number;
	jitter?: "none" | "full" | "equal";
	nonRetryableKinds?: string[];
	deadlineMs?: number;
}

/** 校验并补全重试策略（Temporal/p-retry 字段映射；非法值明确拒绝） */
export function normalizeRetryPolicy(input: Partial<RetryPolicy>, where = "retry policy"): RetryPolicy {
	const p: RetryPolicy = {
		maxAttempts: input.maxAttempts ?? 3,
		initialDelayMs: input.initialDelayMs ?? 200,
		backoffCoefficient: input.backoffCoefficient ?? 2,
		maxDelayMs: input.maxDelayMs ?? 30_000,
		jitter: input.jitter ?? "none",
		nonRetryableKinds: input.nonRetryableKinds ?? [],
		deadlineMs: input.deadlineMs,
	};
	if (!Number.isInteger(p.maxAttempts) || p.maxAttempts < 1 || p.maxAttempts > 20) {
		throw new TaskError("invalid-params", `${where}: maxAttempts 必须为 1..20 的整数（额外重试次数口径见工具说明）`);
	}
	if (!(p.initialDelayMs >= 0) || p.initialDelayMs > 300_000) throw new TaskError("invalid-params", `${where}: initialDelayMs 越界`);
	if (!(p.backoffCoefficient >= 1) || p.backoffCoefficient > 10) throw new TaskError("invalid-params", `${where}: backoffCoefficient 必须 >= 1`);
	if (!(p.maxDelayMs >= 0)) throw new TaskError("invalid-params", `${where}: maxDelayMs 非法`);
	if (p.maxDelayMs < p.initialDelayMs) p.maxDelayMs = p.initialDelayMs;
	return p;
}

export interface RetryAttemptRecord {
	recordId: string;
	taskId?: string;
	operation: string;
	attempt: number;
	errorKind?: string;
	delayMs: number;
	decision: "retry" | "exhausted" | "non-retryable" | "cancelled" | "deadline";
	at: number;
}

/* ---------------- 存储文档 ---------------- */

export interface TaskStoreDoc {
	schemaVersion: 1;
	tasks: TaskRecord[];
	todos: TodoItem[];
	dependencies: DependencyEdge[];
	logs: LogEntry[];
	checkpoints: CheckpointRecord[];
	artifacts: ArtifactRecord[];
	asks: AskRecord[];
	approvals: ApprovalRecord[];
	idempotency: IdempotencyRecord[];
	retryAttempts: RetryAttemptRecord[];
}

/* ---------------- 工具参数公共形态 ---------------- */

/** 子工具统一的参数信封：action 判别 + 其余字段由各工具校验 */
export type ToolParams = Record<string, unknown> & { action: string };

export interface ToolOutcome {
	text: string;
	details: Record<string, unknown>;
}

export function ok(text: string, details: Record<string, unknown> = {}): ToolOutcome {
	return { text, details };
}
