/**
 * observe.ts — 可观测域：log（原始事件）/ progress（完成度）/ observability（统计）。
 *
 * 三者分工（propmt-5 §5.3/5.4/5.20）：
 *  - Log 记录事实（append-only 事件流），不是任务状态的事实来源；
 *  - Progress 表示完成程度（由 Todo 权重/子任务/手动覆盖计算），
 *    与 Status（生命周期）独立，100% 不自动等于成功；
 *  - Observability 对事实做聚合（成功率/耗时/分类计数），
 *    无真实数据的指标明确标 unavailable，绝不虚构。
 */

import {
	TaskError,
	TERMINAL_STATUSES,
	type LogLevel,
	type TaskRecord,
	type ToolOutcome,
	type ToolParams,
} from "../abc.ts";
import type { TaskStore } from "./store.ts";
import { emitLog } from "./state.ts";
import { optInt, optString, paginate, redactSecrets, redactText, reqId } from "./util.ts";
import { ok } from "../abc.ts";

/* ---------------- Log ---------------- */

const LOG_LEVELS: LogLevel[] = ["debug", "info", "warn", "error"];

export async function runLog(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "log";
	if (action === "append") {
		const taskId = optString(params, "taskId");
		const subTaskId = optString(params, "subTaskId");
		const levelRaw = optString(params, "level") ?? "info";
		if (!LOG_LEVELS.includes(levelRaw as LogLevel)) throw new TaskError("invalid-params", `${where}: 非法 level ${levelRaw}`);
		const type = optString(params, "type");
		if (!type) throw new TaskError("invalid-params", `${where}: append 需要 type`);
		const message = optString(params, "message");
		if (!message) throw new TaskError("invalid-params", `${where}: append 需要 message`);
		const durationMs = params.durationMs !== undefined ? optInt(params, "durationMs", 0, 0, 86_400_000, where) : undefined;
		const dataRaw = params.data && typeof params.data === "object" && !Array.isArray(params.data) ? (params.data as Record<string, unknown>) : undefined;
		const cleaned = dataRaw ? redactSecrets(dataRaw) : undefined;
		const { persisted } = store.transact(() => {
			if (taskId) store.requireTask(taskId, where);
			emitLog(store, {
				taskId,
				subTaskId,
				level: levelRaw as LogLevel,
				type,
				message: redactText(message).slice(0, 2000),
				durationMs,
				toolCallId: optString(params, "toolCallId"),
				batchId: optString(params, "batchId"),
				data: cleaned?.value,
			});
		});
		await persisted;
		return ok(`已记录日志 (${type})`, { redactions: cleaned?.redactions ?? 0 });
	}
	if (action === "query") {
		const taskId = optString(params, "taskId");
		const subTaskId = optString(params, "subTaskId");
		const level = optString(params, "level");
		const type = optString(params, "type");
		const from = params.from !== undefined ? optInt(params, "from", 0, 0, Number.MAX_SAFE_INTEGER, where) : undefined;
		const to = params.to !== undefined ? optInt(params, "to", 0, 0, Number.MAX_SAFE_INTEGER, where) : undefined;
		const offset = optInt(params, "offset", 0, 0, 10_000_000, where);
		const limit = optInt(params, "limit", 50, 1, 500, where);
		let all = store.docView.logs;
		if (taskId) all = all.filter((l) => l.taskId === taskId || l.subTaskId === taskId);
		if (subTaskId) all = all.filter((l) => l.subTaskId === subTaskId);
		if (level) all = all.filter((l) => l.level === level);
		if (type) all = all.filter((l) => l.type === type);
		if (from !== undefined) all = all.filter((l) => l.at >= from);
		if (to !== undefined) all = all.filter((l) => l.at <= to);
		const page = paginate(all, offset, limit);
		const counts: Record<string, number> = {};
		for (const l of page.items) counts[l.level] = (counts[l.level] ?? 0) + 1;
		return ok(`匹配日志共 ${page.total} 条（显示 ${page.items.length}）`, {
			items: page.items,
			total: page.total,
			nextOffset: page.nextOffset,
			pageLevelCounts: counts,
		});
	}
	if (action === "prune") {
		const taskId = reqId(params, "taskId", where);
		const keepLatest = optInt(params, "keepLatest", 1000, 0, 1_000_000, where);
		const { result, persisted } = store.transact(() => {
			const mine = store.docView.logs.filter((l) => l.taskId === taskId);
			const dropCount = Math.max(0, mine.length - keepLatest);
			if (dropCount > 0) {
				const dropSeqs = new Set(mine.slice(0, dropCount).map((l) => l.seq));
				store.docView.logs = store.docView.logs.filter((l) => !dropSeqs.has(l.seq));
			}
			emitLog(store, { taskId, type: "log.pruned", level: "warn", message: `日志清理: 移除 ${dropCount} 条（保留最新 ${keepLatest}）` });
			return dropCount;
		});
		await persisted;
		return ok(`任务 ${taskId} 日志已清理 ${result} 条`, { removed: result, kept: keepLatest });
	}
	if (action === "clear") {
		if (params.confirm !== true) {
			throw new TaskError("permission", `${where}: clear 为破坏性操作，须显式传 confirm=true`, { recoverable: false });
		}
		const taskId = optString(params, "taskId");
		const { result, persisted } = store.transact(() => {
			const before = store.docView.logs.length;
			store.docView.logs = taskId ? store.docView.logs.filter((l) => l.taskId !== taskId) : [];
			return before - store.docView.logs.length;
		});
		await persisted;
		return ok(`已清空 ${taskId ? `任务 ${taskId}` : "全部"}日志 ${result} 条`, { removed: result });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 append/query/prune/clear）`);
}

/* ---------------- Progress ---------------- */

export interface ProgressComputation {
	value: number | null;
	basis: "todos-weighted" | "subtasks" | "manual" | "unknown";
	detail: Record<string, unknown>;
}

export function computeProgress(store: TaskStore, task: TaskRecord): ProgressComputation {
	const todos = store.todosOf(task.taskId).filter((t) => t.status !== "cancelled");
	const children = store.childrenOf(task.taskId);
	if (task.progressOverride && task.progressOverride.value !== null) {
		return {
			value: task.progressOverride.value,
			basis: "manual",
			detail: { override: task.progressOverride, todoCount: todos.length, subtaskCount: children.length },
		};
	}
	if (todos.length > 0) {
		const totalW = todos.reduce((s, t) => s + t.weight, 0);
		const doneW = todos.filter((t) => t.status === "completed").reduce((s, t) => s + t.weight, 0);
		return {
			value: totalW > 0 ? Math.round((doneW / totalW) * 10000) / 100 : 0,
			basis: "todos-weighted",
			detail: {
				completedWeight: doneW,
				totalWeight: totalW,
				completed: todos.filter((t) => t.status === "completed").length,
				open: todos.filter((t) => t.status !== "completed").length,
				blocked: todos.filter((t) => t.status === "blocked").length,
			},
		};
	}
	if (children.length > 0) {
		const done = children.filter((c) => c.status === "completed").length;
		return {
			value: Math.round((done / children.length) * 10000) / 100,
			basis: "subtasks",
			detail: {
				completedSubtasks: done,
				totalSubtasks: children.length,
				failedSubtasks: children.filter((c) => c.status === "failed").length,
				cancelledSubtasks: children.filter((c) => c.status === "cancelled").length,
			},
		};
	}
	if (task.progressOverride) {
		return { value: null, basis: "manual", detail: { override: task.progressOverride, note: "手动标记为未知" } };
	}
	return { value: null, basis: "unknown", detail: { note: "无 Todo、无子任务、无手动进度：进度未知（不虚构百分比）" } };
}

export async function runProgress(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "progress";
	if (action === "get") {
		const taskId = reqId(params, "taskId", where);
		const t = store.requireTask(taskId, where);
		const p = computeProgress(store, t);
		const discrepancies: string[] = [];
		if (p.value === 100 && t.status !== "completed") discrepancies.push("进度 100% 但任务状态未 completed（进度≠成功）");
		if (t.status === "completed" && p.value !== null && p.value < 100) discrepancies.push("任务已 completed 但计算进度未达 100%");
		return ok(
			p.value !== null ? `任务 ${taskId} 进度 ${p.value}%（来源 ${p.basis}）` : `任务 ${taskId} 进度未知`,
			{ taskId, status: t.status, value: p.value, basis: p.basis, detail: p.detail, discrepancies },
		);
	}
	if (action === "set") {
		const taskId = reqId(params, "taskId", where);
		const hasValue = "value" in params;
		if (!hasValue) throw new TaskError("invalid-params", `${where}: set 需要 value（0..100 或 null 表示未知）`);
		const v = (params as Record<string, unknown>).value;
		if (v !== null && (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100)) {
			throw new TaskError("invalid-params", `${where}: value 须为 0..100 或 null`);
		}
		const note = optString(params, "note");
		const { persisted } = store.transact(() => {
			const t = store.requireTask(taskId, where);
			const before = computeProgress(store, t).value;
			t.progressOverride = { value: v as number | null, note, updatedAt: store.clock.now(), source: "manual" };
			t.updatedAt = store.clock.now();
			emitLog(store, {
				taskId,
				type: "progress.updated",
				message: `手动进度设为 ${v === null ? "未知" : `${v}%`}（此前 ${before === null ? "未知" : `${before}%`}）`,
				data: { before, after: v },
			});
			return t;
		});
		await persisted;
		return ok(`任务 ${taskId} 手动进度已设为 ${v === null ? "未知" : `${v}%`}`, { taskId, value: v });
	}
	if (action === "history") {
		const taskId = reqId(params, "taskId", where);
		store.requireTask(taskId, where);
		const items = store.docView.logs.filter((l) => l.taskId === taskId && l.type === "progress.updated");
		return ok(`任务 ${taskId} 进度变更记录共 ${items.length} 条`, { items });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 get/set/history）`);
}

/* ---------------- Observability ---------------- */

function runningDurationMs(t: TaskRecord): number {
	// 由状态历史中 running 区间累计（进入 running 的时间 → 下一状态时间）。
	let total = 0;
	for (let i = 0; i < t.statusHistory.length; i++) {
		const cur = t.statusHistory[i]!;
		if (cur.to === "running") {
			const next = t.statusHistory[i + 1];
			if (next) total += Math.max(0, next.at - cur.at);
		}
	}
	return total;
}

export async function runObservability(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "observability";
	const from = params.from !== undefined ? optInt(params, "from", 0, 0, Number.MAX_SAFE_INTEGER, where) : undefined;
	const to = params.to !== undefined ? optInt(params, "to", 0, 0, Number.MAX_SAFE_INTEGER, where) : undefined;
	const taskId = optString(params, "taskId");
	const inRange = (at: number) => (from === undefined || at >= from) && (to === undefined || at <= to);

	if (action === "summary" || action === "export") {
		let tasks = store.docView.tasks.filter((t) => inRange(t.createdAt));
		if (taskId) {
			const root = store.requireTask(taskId, where);
			const subtree = new Set<string>([taskId]);
			const queue = [taskId];
			while (queue.length) {
				const cur = queue.shift()!;
				for (const c of store.childrenOf(cur)) {
					if (!subtree.has(c.taskId)) {
						subtree.add(c.taskId);
						queue.push(c.taskId);
					}
				}
			}
			tasks = tasks.filter((t) => subtree.has(t.taskId));
			void root;
		}
		const byStatus: Record<string, number> = {};
		for (const t of tasks) byStatus[t.status] = (byStatus[t.status] ?? 0) + 1;
		const completed = byStatus["completed"] ?? 0;
		const failed = byStatus["failed"] ?? 0;
		const cancelled = byStatus["cancelled"] ?? 0;
		const terminal = completed + failed + cancelled;
		const durations = tasks.map(runningDurationMs);
		const logsInRange = store.docView.logs.filter((l) => inRange(l.at) && (!taskId || l.taskId === taskId || tasks.some((t) => t.taskId === l.taskId)));
		const errorTypes: Record<string, number> = {};
		for (const l of logsInRange) {
			if (l.level === "error") errorTypes[l.type] = (errorTypes[l.type] ?? 0) + 1;
		}
		const summary = {
			tasks: tasks.length,
			byStatus,
			successRate: terminal > 0 ? Math.round((completed / terminal) * 10000) / 100 : null,
			failureRate: terminal > 0 ? Math.round((failed / terminal) * 10000) / 100 : null,
			cancellationRate: terminal > 0 ? Math.round((cancelled / terminal) * 10000) / 100 : null,
			avgRunningMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
			maxRunningMs: durations.length ? Math.max(...durations) : null,
			retries: store.docView.retryAttempts.filter((r) => inRange(r.at)).length,
			timeouts: logsInRange.filter((l) => l.type === "task.timeout").length,
			recoveries: tasks.reduce((s, t) => s + t.recoveryCount, 0),
			approvalsDecided: store.docView.approvals.filter((a) => a.decidedAt !== undefined && inRange(a.decidedAt)).length,
			asksAnswered: store.docView.asks.filter((a) => a.answeredAt !== undefined && inRange(a.answeredAt)).length,
			errorTypes,
			logs: logsInRange.length,
			tokenUsage: { available: false, reason: "任务域无真实 Token 数据来源（StatsLogger 按轮次记录、不与 taskId 关联），如实标 unavailable" },
		};
		if (action === "export") {
			return ok("observability 导出（JSON）", { format: "json", summary, exportJson: JSON.stringify(summary) });
		}
		return ok(
			`任务统计: 共 ${summary.tasks}，成功率 ${summary.successRate ?? "未知"}%，重试 ${summary.retries}，超时 ${summary.timeouts}，恢复 ${summary.recoveries}`,
			{ summary },
		);
	}
	if (action === "trace") {
		const rootId = reqId(params, "taskId", where);
		store.requireTask(rootId, where);
		const maxNodes = optInt(params, "maxNodes", 200, 1, 2000, where);
		const nodes: Array<Record<string, unknown>> = [];
		let truncated = false;
		const visit = (t: TaskRecord, depth: number) => {
			if (nodes.length >= maxNodes) {
				truncated = true;
				return;
			}
			nodes.push({
				taskId: t.taskId,
				parentTaskId: t.parentTaskId ?? null,
				depth,
				title: t.definition.title,
				status: t.status,
				runningMs: runningDurationMs(t),
				recoveryCount: t.recoveryCount,
			});
			for (const c of store.childrenOf(t.taskId)) visit(c, depth + 1);
		};
		visit(store.requireTask(rootId, where), 0);
		return ok(`执行链路共 ${nodes.length} 节点${truncated ? "（已截断）" : ""}`, { taskId: rootId, nodes, truncated });
	}
	if (action === "audit") {
		const id = reqId(params, "taskId", where);
		store.requireTask(id, where);
		const events = store.docView.logs.filter((l) => l.taskId === id);
		const types: Record<string, number> = {};
		for (const l of events) types[l.type] = (types[l.type] ?? 0) + 1;
		return ok(`任务 ${id} 审计: ${events.length} 条事件`, { taskId: id, eventCount: events.length, byType: types, firstAt: events[0]?.at ?? null, lastAt: events[events.length - 1]?.at ?? null });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 summary/export/trace/audit）`);
}

export function terminalStatuses(): string[] {
	return [...TERMINAL_STATUSES];
}
