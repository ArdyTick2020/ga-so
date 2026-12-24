/**
 * control.ts — 执行控制域：cancellation / timeout / retry / idempotency。
 *
 * 贯穿原则（propmt-5 §5.13/5.14/5.15）：
 *  - 区分「等待超时」≠「执行取消」≠「底层已停止」：本域只承诺信号已发出与
 *    状态已记录；底层是否真停取决于执行方是否响应 signal，如实标注。
 *  - 取消是请求不是完成：cancel.state 经历 requested → cancelling → cancelled
 *    （确认）/ cancel-failed（执行方明确拒停或超时未确认）。
 *  - 重试不碰非幂等副作用：executeWithRetry 强制先过 idempotency 门。
 */

import {
	TaskError,
	TERMINAL_STATUSES,
	normalizeRetryPolicy,
	type RetryAttemptRecord,
	type RetryPolicy,
	type TaskRecord,
	type ToolOutcome,
	type ToolParams,
} from "../abc.ts";
import { sha256Hex, type TaskStore } from "./store.ts";
import { emitLog, transitionTask } from "./state.ts";
import { optInt, optString, optStringArray, reqId, reqRecord, reqString, redactText, stableStringify } from "./util.ts";
import { fingerprintOf, ok } from "../abc.ts";

/* ---------------- Cancellation ---------------- */

/**
 * 请求取消（内部通道，delegate/status 亦复用）：置位持久标记 + abort signal +
 * 向子任务递归传播。终态任务返回 conflict（已终结不可取消）。
 */
export function requestCancel(
	store: TaskStore,
	taskId: string,
	opts: { reason?: string; actor: string; where: string },
): { task: TaskRecord; propagated: string[] } {
	const propagated: string[] = [];
	const { result, persisted } = store.transact(() => {
		const t = store.requireTask(taskId, opts.where);
		if (TERMINAL_STATUSES.includes(t.status)) {
			throw new TaskError("conflict", `${opts.where}: 任务已终结（${t.status}），取消请求无意义`);
		}
		const now = store.clock.now();
		t.cancel = { state: "requested", reason: opts.reason, requestedAt: now };
		t.updatedAt = now;
		emitLog(store, { taskId, type: "task.cancel_requested", level: "warn", message: `已请求取消任务${opts.reason ? `：${opts.reason}` : ""}` });
		// 子任务递归：命中者一并置位（执行中者在各自 signal 上感知）。
		const visit = (id: string) => {
			for (const child of store.childrenOf(id)) {
				if (TERMINAL_STATUSES.includes(child.status)) continue;
				child.cancel = { state: "requested", reason: opts.reason ? `父任务取消传播: ${opts.reason}` : "父任务取消传播", requestedAt: now };
				child.updatedAt = now;
				propagated.push(child.taskId);
				emitLog(store, { taskId: child.taskId, type: "task.cancel_requested", level: "warn", message: "父任务取消已传播至本子任务" });
				visit(child.taskId);
			}
		};
		visit(taskId);
		return t;
	});
	void persisted;
	// signal 触发在事务落盘后进行（abort 对运行时注册表生效）。
	store.abortTask(taskId, new Error(opts.reason ?? "cancelled"));
	for (const childId of propagated) store.abortTask(childId, new Error(opts.reason ?? "cancelled by parent"));
	return { task: result, propagated };
}

/** 执行方确认已停止（宿主/执行循环调用；Agent 面 confirmCancelled 工具亦走此路） */
export function confirmCancelledInternal(store: TaskStore, taskId: string, where: string) {
	const { result, persisted } = store.transact(() => {
		const t = store.requireTask(taskId, where);
		if (!t.cancel) throw new TaskError("conflict", `${where}: 任务 ${taskId} 没有进行中的取消请求`);
		if (t.cancel.state === "cancelled") return t;
		const now = store.clock.now();
		t.cancel.state = "cancelled";
		t.cancel.confirmedAt = now;
		t.updatedAt = now;
		if (!TERMINAL_STATUSES.includes(t.status)) {
			// 确认停止后收敛状态到 cancelled（合法出边校验放行 cancelled 目标的集合内状态）。
			try {
				transitionTask(store, taskId, "cancelled", { actor: "cancellation", reason: "取消已确认", skipParentGuard: true, where });
			} catch {
				/* 状态已在终态等情形忽略，cancel 标记仍保留 */
			}
		}
		emitLog(store, { taskId, type: "task.cancelled", message: "任务取消已确认（执行方报告已停止；已产生的副作用不自动撤销）" });
		store.releaseController(taskId);
		return store.requireTask(taskId, where);
	});
	return { result, persisted };
}

export async function runCancellation(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "cancellation";
	if (action === "request") {
		const taskId = reqId(params, "taskId", where);
		const reason = optString(params, "reason");
		const { task, propagated } = requestCancel(store, taskId, { reason, actor: "agent", where });
		await store.transact(() => task).persisted;
		return ok(
			`已请求取消任务 ${taskId}（状态=${task.cancel!.state}；信号已发出，待执行方确认停止；传播至 ${propagated.length} 个子任务）`,
			{ taskId, cancel: task.cancel, propagatedTaskIds: propagated, note: "取消请求不等于底层已停止；执行方须 confirm 或在 signal 上响应" },
		);
	}
	if (action === "status") {
		const taskId = reqId(params, "taskId", where);
		const t = store.requireTask(taskId, where);
		return ok(
			t.cancel ? `任务 ${taskId} 取消状态: ${t.cancel.state}` : `任务 ${taskId} 无取消请求`,
			{ taskId, cancel: t.cancel ?? null, taskStatus: t.status },
		);
	}
	if (action === "confirm") {
		const taskId = reqId(params, "taskId", where);
		const { result, persisted } = confirmCancelledInternal(store, taskId, where);
		await persisted;
		return ok(`任务 ${taskId} 取消已确认（状态 ${result.status}）`, { taskId, cancel: result.cancel, status: result.status });
	}
	if (action === "failConfirm") {
		const taskId = reqId(params, "taskId", where);
		const reason = optString(params, "reason") ?? "执行方无法停止";
		const { persisted } = store.transact(() => {
			const t = store.requireTask(taskId, where);
			if (!t.cancel || t.cancel.state === "cancelled") throw new TaskError("conflict", `${where}: 任务无进行中的取消请求可标记失败`);
			t.cancel.state = "cancel-failed";
			t.updatedAt = store.clock.now();
			emitLog(store, { taskId, type: "task.cancel_failed", level: "error", message: `取消确认失败: ${reason}（底层操作可能仍在执行）` });
			return t;
		});
		await persisted;
		return ok(`任务 ${taskId} 取消标记为 cancel-failed（底层可能仍在继续，须人工介入）`, { taskId });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 request/status/confirm/failConfirm）`);
}

/* ---------------- Timeout ---------------- */

export async function runTimeout(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "timeout";
	if (action === "set") {
		const taskId = reqId(params, "taskId", where);
		const timeoutMs = optInt(params, "timeoutMs", -1, -1, 86_400_000, where);
		if (timeoutMs < 0) throw new TaskError("invalid-params", `${where}: timeoutMs 必填且为非负整数`);
		const { result, persisted } = store.transact(() => {
			const t = store.requireTask(taskId, where);
			if (TERMINAL_STATUSES.includes(t.status)) throw new TaskError("conflict", `${where}: 任务已终结（${t.status}），不可设置超时`);
			const now = store.clock.now();
			t.timeoutMs = timeoutMs;
			t.deadlineAt = now + timeoutMs;
			t.updatedAt = now;
			emitLog(store, { taskId, type: "task.timeout_set", message: `设置任务超时 ${timeoutMs}ms（截止 ${new Date(t.deadlineAt).toISOString()}）` });
			return t;
		});
		await persisted;
		store.armDeadlineTimer(taskId, result.deadlineAt!);
		return ok(`任务 ${taskId} 已设置执行超时 ${timeoutMs}ms`, { taskId, deadlineAt: result.deadlineAt, timeoutMs });
	}
	if (action === "clear") {
		const taskId = reqId(params, "taskId", where);
		const { persisted } = store.transact(() => {
			const t = store.requireTask(taskId, where);
			delete t.timeoutMs;
			delete t.deadlineAt;
			t.updatedAt = store.clock.now();
			emitLog(store, { taskId, type: "task.timeout_set", message: "已清除任务超时（存量定时器在到期时自校验失效）" });
			return t;
		});
		await persisted;
		return ok(`任务 ${taskId} 超时已清除`, { taskId });
	}
	if (action === "status") {
		const taskId = reqId(params, "taskId", where);
		const t = store.requireTask(taskId, where);
		const now = store.clock.now();
		const remainingMs = t.deadlineAt !== undefined ? t.deadlineAt - now : null;
		return ok(
			t.deadlineAt !== undefined
				? `任务 ${taskId} 截止 ${new Date(t.deadlineAt).toISOString()}（剩余 ${remainingMs}ms）`
				: `任务 ${taskId} 无截止时间`,
			{
				taskId,
				timeoutMs: t.timeoutMs ?? null,
				deadlineAt: t.deadlineAt ?? null,
				remainingMs,
				expired: remainingMs !== null && remainingMs <= 0,
				note: "到期后由定时器判失败并发出 abort 信号；底层不响应 signal 时仍可能继续执行（工具输出会如实标注）",
			},
		);
	}
	if (action === "remainingForChild") {
		const parentTaskId = reqId(params, "parentTaskId", where);
		const childTimeoutMs = optInt(params, "childTimeoutMs", -1, -1, 86_400_000, where);
		const parent = store.requireTask(parentTaskId, where);
		const now = store.clock.now();
		const parentRemaining = parent.deadlineAt !== undefined ? Math.max(0, parent.deadlineAt - now) : null;
		const effective = childTimeoutMs >= 0 && parentRemaining !== null ? Math.min(childTimeoutMs, parentRemaining) : (childTimeoutMs >= 0 ? childTimeoutMs : parentRemaining);
		return ok(
			parentRemaining !== null ? `父任务剩余 ${parentRemaining}ms；子任务有效超时 ${effective}ms` : "父任务无截止时间",
			{ parentTaskId, parentRemainingMs: parentRemaining, effectiveChildTimeoutMs: effective },
		);
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 set/clear/status/remainingForChild）`);
}

/* ---------------- Retry ---------------- */

/** 计算第 attempt 次失败后的等待（attempt 从 1 计：首次失败的等待为 initialDelayMs） */
export function computeRetryDelay(policy: RetryPolicy, attempt: number, rand: () => number = Math.random): number {
	const base = Math.min(policy.initialDelayMs * policy.backoffCoefficient ** (attempt - 1), policy.maxDelayMs);
	switch (policy.jitter) {
		case "full":
			return Math.floor(rand() * base);
		case "equal":
			return Math.floor(base / 2 + rand() * (base / 2));
		default:
			return Math.floor(base);
	}
}

export interface RetryDecision {
	decision: RetryAttemptRecord["decision"];
	attempt: number;
	delayMs: number;
	reason: string;
}

/**
 * 判定并记录一次失败尝试（纯决策面，不执行任何操作）：
 * 不可重试错误类别、次数耗尽、截止时间到 → decision 记录在案。
 */
export function planRetry(
	store: TaskStore,
	args: {
		taskId?: string;
		operation: string;
		policy: RetryPolicy;
		attempt: number;
		errorKind?: string;
		startedAt: number;
		signalAborted?: boolean;
		rand?: () => number;
	},
): RetryDecision {
	const p = args.policy;
	let decision: RetryAttemptRecord["decision"];
	let reason: string;
	let delayMs = 0;
	if (args.signalAborted) {
		decision = "cancelled";
		reason = "等待期间已取消，不再重试";
	} else if (args.errorKind && p.nonRetryableKinds?.includes(args.errorKind)) {
		decision = "non-retryable";
		reason = `错误类别 ${args.errorKind} 在不可重试名单`;
	} else if (args.attempt >= p.maxAttempts) {
		decision = "exhausted";
		reason = `已达最大尝试次数 ${p.maxAttempts}（含首次执行）`;
	} else if (p.deadlineMs !== undefined && store.clock.now() - args.startedAt >= p.deadlineMs) {
		decision = "deadline";
		reason = `超过重试截止时间 ${p.deadlineMs}ms`;
	} else {
		decision = "retry";
		delayMs = computeRetryDelay(p, args.attempt, args.rand);
		reason = `退避等待 ${delayMs}ms 后重试（第 ${args.attempt + 1} 次尝试）`;
	}
	const record: RetryAttemptRecord = {
		recordId: store.idGen.newId("retry"),
		taskId: args.taskId,
		operation: args.operation,
		attempt: args.attempt,
		errorKind: args.errorKind,
		delayMs,
		decision,
		at: store.clock.now(),
	};
	store.docView.retryAttempts.push(record);
	emitLog(store, {
		taskId: args.taskId,
		level: decision === "retry" ? "warn" : "error",
		type: "retry.decision",
		message: `操作 ${args.operation} 第 ${args.attempt} 次尝试失败：${reason}`,
		data: { decision, attempt: args.attempt, delayMs },
	});
	return { decision, attempt: args.attempt, delayMs, reason };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
	// 返回 true 表示被取消（等待未走完）
	return new Promise((resolve) => {
		if (signal?.aborted) return resolve(true);
		const t = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve(false);
		}, ms);
		// 注意：此处不 unref——退避等待期间必须让事件循环保持存活，
		// 否则进程会在仅剩 unref 定时器时直接退出（已实测复现）。
		const onAbort = () => {
			clearTimeout(t);
			resolve(true);
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

/**
 * 宿主侧真执行重试（非 Agent 参数面）：fn 抛 TaskError（或任意错误）时按策略决策；
 * 强制 idempotency 门：operationId+key 冲突（同键不同指纹）直接失败不重试。
 * fn 须幂等安全（调用方保证）；本函数只负责编排与记录。
 */
export async function executeWithRetry<T>(
	store: TaskStore,
	args: {
		taskId?: string;
		operation: string;
		policy: Partial<RetryPolicy>;
		fn: (attempt: number) => Promise<T>;
		signal?: AbortSignal;
		idempotencyKey?: string;
		fingerprint?: unknown;
		rand?: () => number;
	},
): Promise<{ value: T; attempts: number }> {
	const policy = normalizeRetryPolicy(args.policy, "retry");
	const startedAt = store.clock.now();
	// 幂等门：带 key 的执行先认领（并发重复拒绝、已完成重放拒绝、失败可重认领）。
	// 注意：这是防重复执行门，不是 Exactly-Once 保证——fn 自身副作用不受此控制。
	let idemClaimed: { operationId: string; key: string } | undefined;
	if (args.idempotencyKey) {
		const claim = store.transact(() => beginIdempotency(store, { operationId: args.operation, key: args.idempotencyKey!, fingerprint: args.fingerprint ?? {} }));
		void claim.persisted;
		const rec = claim.result.record;
		if (claim.result.fresh) {
			idemClaimed = { operationId: args.operation, key: args.idempotencyKey };
		} else if (rec.status === "in_progress") {
			throw new TaskError("conflict", `idempotency: ${args.idempotencyKey} 正在执行中（并发重复执行被拒）`, { retryable: false });
		} else if (rec.status === "completed") {
			throw new TaskError("conflict", `idempotency: ${args.idempotencyKey} 已执行完成（结果引用 ${rec.resultRef ?? "无"}）；重放须由调用方按引用取回，不自动重复执行`, { retryable: false });
		}
		// status === "failed"：允许重新认领（fresh=true 由 beginIdempotency 处理）
	}
	let attempt = 0;
	for (;;) {
		attempt++;
		try {
			const value = await args.fn(attempt);
			if (idemClaimed) {
				const fin = store.transact(() =>
					finishIdempotency(store, { ...idemClaimed, status: "completed", resultRef: `sha256:${sha256Hex(stableStringify(value))}` }),
				);
				void fin.persisted;
			}
			return { value, attempts: attempt };
		} catch (error) {
			const kind = error instanceof TaskError ? error.kind : "unknown";
			const tx = store.transact(() => {
				const decision = planRetry(store, {
					taskId: args.taskId,
					operation: args.operation,
					policy,
					attempt,
					errorKind: kind,
					startedAt,
					signalAborted: args.signal?.aborted === true,
					rand: args.rand,
				});
				return decision;
			});
			await tx.persisted;
			const d = tx.result;
			if (d.decision !== "retry") {
				if (idemClaimed) {
					const fin = store.transact(() => finishIdempotency(store, { ...idemClaimed, status: "failed" }));
					void fin.persisted;
				}
				throw error;
			}
			const cancelled = await sleepAbortable(d.delayMs, args.signal);
			if (cancelled) {
				const tx2 = store.transact(() => {
					planRetry(store, {
						taskId: args.taskId,
						operation: args.operation,
						policy,
						attempt,
						errorKind: "cancelled",
						startedAt,
						signalAborted: true,
						rand: args.rand,
					});
				});
				await tx2.persisted;
				throw new TaskError("cancelled", "重试等待被取消", { recoverable: true });
			}
		}
	}
}

export async function runRetry(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "retry";
	if (action === "plan") {
		const operation = reqString(params, "operation", where);
		const policy = normalizeRetryPolicy(reqRecord(params, "policy", where) as Partial<RetryPolicy>, where);
		const attempt = optInt(params, "attempt", 1, 1, 1000, where);
		const errorKind = optString(params, "errorKind");
		const taskId = optString(params, "taskId");
		const startedAt = params.startedAt !== undefined ? optInt(params, "startedAt", store.clock.now(), 0, Number.MAX_SAFE_INTEGER, where) : store.clock.now();
		const { result, persisted } = store.transact(() =>
			planRetry(store, { taskId, operation, policy, attempt, errorKind, startedAt, rand: params.seed !== undefined ? mulberry32(Number(params.seed) >>> 0) : undefined }),
		);
		await persisted;
		return ok(
			`操作 ${operation} 第 ${attempt} 次失败 → ${result.decision}：${result.reason}`,
			{ ...result, policy, attemptsSemantics: "attempt 含首次执行；maxAttempts 为总尝试上限（额外重试 = maxAttempts-1）" },
		);
	}
	if (action === "history") {
		const taskId = reqId(params, "taskId", where);
		const all = store.docView.retryAttempts.filter((r) => r.taskId === taskId).sort((a, b) => a.at - b.at);
		return ok(`任务 ${taskId} 重试记录共 ${all.length} 条`, { items: all.slice(-100), total: all.length });
	}
	if (action === "delay") {
		const policy = normalizeRetryPolicy(reqRecord(params, "policy", where) as Partial<RetryPolicy>, where);
		const attempt = optInt(params, "attempt", 1, 1, 1000, where);
		const rand = params.seed !== undefined ? mulberry32(Number(params.seed) >>> 0) : Math.random;
		const delayMs = computeRetryDelay(policy, attempt, rand);
		return ok(`第 ${attempt} 次失败后退避等待 ${delayMs}ms`, { attempt, delayMs, policy });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 plan/history/delay）`);
}

/** 确定性伪随机（测试种子；生产路径不传 seed 时走 Math.random） */
export function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/* ---------------- Idempotency ---------------- */

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/;

function idemKey(operationId: string, key: string): string {
	return `${operationId}\u0000${key}`;
}

/**
 * 开始一次幂等操作（内部通道）：同键同指纹在途/已完成 → 返回既有记录（不重复执行）；
 * 同键异指纹 → conflict；终态 failed 可再次 begin（attempts++）；unknown →
 * 按策略：默认拒绝并标记须人工确认（sideEffect=possible）。
 */
export function beginIdempotency(
	store: TaskStore,
	args: { operationId: string; key: string; fingerprint: unknown; ttlMs?: number },
): { record: TaskStore["docView"]["idempotency"][number]; fresh: boolean } {
	if (!IDEMPOTENCY_KEY_RE.test(args.key)) {
		throw new TaskError("invalid-params", `idempotency: 幂等键不合法: ${args.key.slice(0, 40)}`);
	}
	const composite = idemKey(args.operationId, args.key);
	const fp = fingerprintOf(args.fingerprint);
	const now = store.clock.now();
	const existing = store.docView.idempotency.find((r) => r.key === composite);
	if (existing) {
		if (existing.expiresAt !== undefined && existing.expiresAt <= now && existing.status !== "in_progress") {
			// 过期回收：视为新记录。
			existing.fingerprint = fp;
			existing.status = "in_progress";
			existing.resultRef = undefined;
			existing.attempts++;
			existing.updatedAt = now;
			existing.expiresAt = args.ttlMs !== undefined ? now + args.ttlMs : undefined;
			return { record: existing, fresh: true };
		}
		if (existing.fingerprint !== fp) {
			throw new TaskError("conflict", `idempotency: 幂等键 ${args.key} 已用于不同参数（指纹不一致），拒绝执行`, {
				recoverable: false,
				sideEffect: "possible",
			});
		}
		if (existing.status === "unknown") {
			throw new TaskError("conflict", `idempotency: 幂等键 ${args.key} 处于结果未知状态（先前执行可能已产生副作用），须人工确认后处理`, {
				recoverable: false,
				sideEffect: "possible",
				needsUser: true,
			});
		}
		if (existing.status === "failed") {
			existing.status = "in_progress";
			existing.attempts++;
			existing.updatedAt = now;
			return { record: existing, fresh: true };
		}
		return { record: existing, fresh: false };
	}
	const rec: TaskStore["docView"]["idempotency"][number] = {
		key: composite,
		operationId: args.operationId,
		fingerprint: fp,
		status: "in_progress",
		createdAt: now,
		updatedAt: now,
		expiresAt: args.ttlMs !== undefined ? now + args.ttlMs : undefined,
		attempts: 1,
	};
	store.docView.idempotency.push(rec);
	return { record: rec, fresh: true };
}

export function finishIdempotency(
	store: TaskStore,
	args: { operationId: string; key: string; status: "completed" | "failed"; resultRef?: string },
): void {
	const rec = store.docView.idempotency.find((r) => r.key === idemKey(args.operationId, args.key));
	if (!rec) return;
	rec.status = args.status;
	rec.resultRef = args.resultRef;
	rec.updatedAt = store.clock.now();
}

export async function runIdempotency(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "idempotency";
	if (action === "check") {
		const operationId = reqString(params, "operationId", where);
		const key = reqString(params, "key", where);
		const rec = store.docView.idempotency.find((r) => r.key === idemKey(operationId, key));
		if (!rec) return ok(`无记录: ${operationId}/${key}（可安全首次执行）`, { exists: false });
		return ok(`幂等记录存在: 状态 ${rec.status}（尝试 ${rec.attempts} 次）`, {
			exists: true,
			status: rec.status,
			resultRef: rec.resultRef,
			attempts: rec.attempts,
			fingerprint: rec.fingerprint.slice(0, 16) + "…",
			expiresAt: rec.expiresAt,
		});
	}
	if (action === "begin") {
		const operationId = reqString(params, "operationId", where);
		const key = reqString(params, "key", where);
		const fingerprint = params.fingerprint ?? {};
		const ttlMs = params.ttlMs !== undefined ? optInt(params, "ttlMs", 0, 0, 86_400_000, where) : undefined;
		const { result, persisted } = store.transact(() => beginIdempotency(store, { operationId, key, fingerprint, ttlMs }));
		await persisted;
		return ok(
			result.fresh ? `已认领幂等键 ${key}（第 ${result.record.attempts} 次尝试）` : `幂等键 ${key} 已在执行/完成（状态 ${result.record.status}），不应重复执行`,
			{ fresh: result.fresh, status: result.record.status, resultRef: result.record.resultRef, attempts: result.record.attempts },
		);
	}
	if (action === "complete") {
		const operationId = reqString(params, "operationId", where);
		const key = reqString(params, "key", where);
		const resultRef = optString(params, "resultRef");
		const { persisted } = store.transact(() => finishIdempotency(store, { operationId, key, status: "completed", resultRef }));
		await persisted;
		return ok(`幂等键 ${key} 已标记完成`, { key });
	}
	if (action === "fail") {
		const operationId = reqString(params, "operationId", where);
		const key = reqString(params, "key", where);
		const { persisted } = store.transact(() => finishIdempotency(store, { operationId, key, status: "failed" }));
		await persisted;
		return ok(`幂等键 ${key} 已标记失败（可再次 begin 重试）`, { key });
	}
	if (action === "resolveUnknown") {
		const operationId = reqString(params, "operationId", where);
		const key = reqString(params, "key", where);
		const outcome = reqString(params, "outcome", where); // completed | failed
		if (outcome !== "completed" && outcome !== "failed") throw new TaskError("invalid-params", `${where}: outcome 仅支持 completed/failed`);
		const { persisted } = store.transact(() => {
			const rec = store.docView.idempotency.find((r) => r.key === idemKey(operationId, key));
			if (!rec) throw new TaskError("not-found", `${where}: 幂等记录不存在: ${key}`);
			if (rec.status !== "unknown") throw new TaskError("conflict", `${where}: 幂等键 ${key} 状态为 ${rec.status}，非 unknown`);
			rec.status = outcome;
			rec.updatedAt = store.clock.now();
			emitLog(store, { type: "idempotency.resolved", level: "warn", message: `幂等键 ${key} 人工裁定为 ${outcome}` });
			return rec;
		});
		await persisted;
		return ok(`幂等键 ${key} 已人工裁定为 ${outcome}`, { key, outcome });
	}
	if (action === "expire") {
		const ttlMs = optInt(params, "ttlMs", 0, 0, 86_400_000, where);
		const now = store.clock.now();
		const { result, persisted } = store.transact(() => {
			let n = 0;
			for (const r of store.docView.idempotency) {
				if (r.expiresAt !== undefined && r.expiresAt <= now && r.status !== "in_progress") {
					store.docView.idempotency.splice(store.docView.idempotency.indexOf(r), 1);
					n++;
				}
			}
			void ttlMs;
			return n;
		});
		await persisted;
		return ok(`已清理 ${result} 条过期幂等记录`, { removed: result });
	}
	if (action === "list") {
		const operationId = optString(params, "operationId");
		const all = store.docView.idempotency.filter((r) => !operationId || r.operationId === operationId);
		return ok(`幂等记录共 ${all.length} 条`, {
			items: all.slice(-100).map((r) => ({
				key: r.key.split("\u0000")[1] ?? r.key,
				operationId: r.operationId,
				status: r.status,
				attempts: r.attempts,
				resultRef: r.resultRef,
				expiresAt: r.expiresAt,
			})),
		});
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 check/begin/complete/fail/resolveUnknown/expire/list）`);
}

export function redactForLog(s: string): string {
	return redactText(s);
}
