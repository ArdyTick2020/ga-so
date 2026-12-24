/**
 * state.ts — 基础任务域：definition / todo / status / context 四个子工具核心逻辑。
 *
 * 每个 run* 函数接收 (store, params, signal?) 并返回 ToolOutcome；
 * bin.ts 仅做 AgentTool 组装。所有变更走 store.transact（同步校验后执行、
 * 落盘后返回），错误统一抛 TaskError（见 abc.ts）。
 */

import * as path from "node:path";
import {
	LEGAL_TRANSITIONS,
	TaskError,
	TERMINAL_STATUSES,
	fingerprintOf,
	type TaskDefinition,
	type TaskRecord,
	type TaskStatus,
	type TodoItem,
	type TodoStatus,
	type ToolOutcome,
	type ToolParams,
} from "../abc.ts";
import type { TaskStore } from "./store.ts";
import {
	optBool,
	optInt,
	optRecord,
	optString,
	optStringArray,
	paginate,
	redactSecrets,
	reqId,
	reqRecord,
	reqString,
	byteLength,
} from "./util.ts";
import { ok } from "../abc.ts";

/* ---------------- 共用助手 ---------------- */

export function emitLog(
	store: TaskStore,
	entry: { taskId?: string; subTaskId?: string; level?: "debug" | "info" | "warn" | "error"; type: string; message: string; durationMs?: number; toolCallId?: string; batchId?: string; data?: Record<string, unknown> },
): void {
	store.pushLog({
		taskId: entry.taskId,
		subTaskId: entry.subTaskId,
		level: entry.level ?? "info",
		type: entry.type,
		message: entry.message,
		at: store.clock.now(),
		durationMs: entry.durationMs,
		toolCallId: entry.toolCallId,
		batchId: entry.batchId,
		data: entry.data,
	});
}

export function taskSummary(t: TaskRecord): Record<string, unknown> {
	return {
		taskId: t.taskId,
		title: t.definition.title,
		status: t.status,
		statusVersion: t.statusVersion,
		priority: t.priority,
		parentTaskId: t.parentTaskId,
		depth: t.depth,
		updatedAt: t.updatedAt,
		definitionVersion: t.definition.version,
	};
}

/** 创建任务记录（definition 与 delegate 共用）：初始状态 pending，含首条历史。 */
export function createTaskRecord(
	store: TaskStore,
	args: {
		definition: TaskDefinition;
		parentTaskId?: string;
		priority?: number;
		timeoutMs?: number;
		contextSeed?: Record<string, unknown>;
	},
): TaskRecord {
	const now = store.clock.now();
	let depth = 0;
	if (args.parentTaskId) {
		const parent = store.requireTask(args.parentTaskId, "delegate");
		depth = parent.depth + 1;
	}
	const task: TaskRecord = {
		taskId: store.idGen.newId("task"),
		parentTaskId: args.parentTaskId,
		definition: args.definition,
		status: "pending",
		statusVersion: 1,
		statusHistory: [{ from: null, to: "pending", at: now, actor: "system" }],
		priority: args.priority ?? 0,
		timeoutMs: args.timeoutMs,
		deadlineAt: args.timeoutMs !== undefined ? now + args.timeoutMs : undefined,
		recoveryCount: 0,
		context: args.contextSeed ?? {},
		contextVersion: 1,
		depth,
		createdAt: now,
		updatedAt: now,
	};
	store.docView.tasks.push(task);
	emitLog(store, { taskId: task.taskId, type: "task.created", message: `任务已创建: ${task.definition.title}`, data: { parentTaskId: args.parentTaskId } });
	return task;
}

/**
 * 状态转换的统一通道：合法性校验、乐观版本、终态保护、父子协调。
 * opts.allowTerminalExit 仅供 Recovery 内部通道（failed→pending）使用，
 * Agent 面 status 工具永不开启。
 */
export function transitionTask(
	store: TaskStore,
	taskId: string,
	to: TaskStatus,
	opts: { reason?: string; actor: string; expectedVersion?: number; allowTerminalExit?: boolean; skipParentGuard?: boolean; where: string },
): TaskRecord {
	const t = store.requireTask(taskId, opts.where);
	if (opts.expectedVersion !== undefined && opts.expectedVersion !== t.statusVersion) {
		throw new TaskError(
			"conflict",
			`${opts.where}: 状态版本冲突（期望 ${opts.expectedVersion}，当前 ${t.statusVersion}，任务状态 ${t.status}）`,
			{ retryable: true },
		);
	}
	if (TERMINAL_STATUSES.includes(t.status) && !opts.allowTerminalExit) {
		throw new TaskError("invalid-transition", `${opts.where}: 终态 ${t.status} 不允许再转换到 ${to}`, { recoverable: false });
	}
	const legal = LEGAL_TRANSITIONS[t.status].includes(to) || (opts.allowTerminalExit === true && t.status === "failed" && to === "pending");
	if (!legal) {
		throw new TaskError("invalid-transition", `${opts.where}: 非法状态转换 ${t.status} -> ${to}（合法出边: ${LEGAL_TRANSITIONS[t.status].join(", ") || "无"}）`);
	}
	if (to === "completed" && !opts.skipParentGuard) {
		const openChildren = store.childrenOf(taskId).filter((c) => !TERMINAL_STATUSES.includes(c.status));
		if (openChildren.length > 0) {
			throw new TaskError(
				"blocked",
				`${opts.where}: 存在 ${openChildren.length} 个未终结子任务，父任务不可直接 completed（子任务: ${openChildren.map((c) => c.taskId).slice(0, 5).join(", ")}）`,
				{ recoverable: true },
			);
		}
	}
	const from = t.status;
	const now = store.clock.now();
	t.status = to;
	t.statusVersion++;
	t.updatedAt = now;
	t.statusHistory.push({ from, to, at: now, reason: opts.reason, actor: opts.actor });
	emitLog(store, { taskId, type: "task.status", message: `状态 ${from} -> ${to}${opts.reason ? `（${opts.reason}）` : ""}` });
	return t;
}

/* ---------------- Definition ---------------- */

function readDefinition(p: Record<string, unknown>, where: string, base?: TaskDefinition): TaskDefinition {
	const now = Date.now();
	const title = optString(p, "title") ?? base?.title;
	const goal = optString(p, "goal") ?? base?.goal;
	if (!title?.trim()) throw new TaskError("invalid-params", `${where}: 任务定义必须包含 title`);
	if (!goal?.trim()) throw new TaskError("invalid-params", `${where}: 任务定义必须包含 goal`);
	if (title.length > 200) throw new TaskError("invalid-params", `${where}: title 超过 200 字符`);
	if (goal.length > 4000) throw new TaskError("invalid-params", `${where}: goal 超过 4000 字符`);
	const strArr = (key: string): string[] | undefined => {
		const v = p[key];
		if (v === undefined) return base?.[key as keyof TaskDefinition] as string[] | undefined;
		if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
			throw new TaskError("invalid-params", `${where}: ${key} 必须为字符串数组`);
		}
		if (v.length > 100) throw new TaskError("invalid-params", `${where}: ${key} 条目过多（上限 100）`);
		return v as string[];
	};
	const limits = readResourceLimits(p, base);
	return {
		title: title.trim(),
		goal: goal.trim(),
		description: optString(p, "description") ?? base?.description,
		inputs: readInputs(p, base),
		outputs: optString(p, "outputs") ?? base?.outputs,
		scope: optString(p, "scope") ?? base?.scope,
		prohibitions: strArr("prohibitions"),
		preconditions: strArr("preconditions"),
		completionCriteria: strArr("completionCriteria"),
		acceptanceCriteria: strArr("acceptanceCriteria"),
		resourceLimits: limits,
		version: base ? base.version + 1 : 1,
		createdAt: base?.createdAt ?? now,
		updatedAt: now,
	};
}

function readInputs(p: Record<string, unknown>, base?: TaskDefinition): TaskDefinition["inputs"] {
	const raw = p.inputs;
	if (raw === undefined) return base?.inputs;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new TaskError("invalid-params", "definition: inputs 必须为对象（参数名 -> 定义）");
	}
	const out: NonNullable<TaskDefinition["inputs"]> = {};
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		if (!v || typeof v !== "object" || Array.isArray(v)) throw new TaskError("invalid-params", `definition: inputs.${k} 必须为对象`);
		const rec = v as Record<string, unknown>;
		out[k] = {
			type: optString(rec, "type"),
			required: optBool(rec, "required", false),
			description: optString(rec, "description"),
		};
	}
	return out;
}

function readResourceLimits(p: Record<string, unknown>, base?: TaskDefinition): TaskDefinition["resourceLimits"] {
	const raw = optRecord(p, "resourceLimits");
	if (!raw) return base?.resourceLimits;
	const merged = { ...(base?.resourceLimits ?? {}), ...raw };
	for (const k of ["maxTodos", "timeoutMs", "maxRecoveries", "maxDelegationDepth"] as const) {
		const v = merged[k];
		if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) {
			throw new TaskError("invalid-params", `definition: resourceLimits.${k} 非法`);
		}
	}
	return merged;
}

export async function runDefinition(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "definition";
	if (action === "create") {
		const definition = readDefinition(params, where);
		const parentTaskId = optString(params, "parentTaskId");
		const priority = optInt(params, "priority", 0, -1000, 1000, where);
		const timeoutMs = optInt(params, "timeoutMs", definition.resourceLimits?.timeoutMs ?? -1, -1, 86_400_000, where);
		const { result, persisted } = store.transact(() => {
			const t = createTaskRecord(store, {
				definition,
				parentTaskId,
				priority,
				timeoutMs: timeoutMs >= 0 ? timeoutMs : undefined,
			});
			if (timeoutMs >= 0) store.armDeadlineTimer(t.taskId, t.deadlineAt!);
			return t;
		});
		await persisted;
		return ok(`已创建任务 ${result.taskId}（${result.definition.title}，状态 pending）`, { task: taskSummary(result), definition: result.definition });
	}
	if (action === "get") {
		const taskId = reqId(params, "taskId", where);
		const t = store.requireTask(taskId, where);
		return ok(`任务 ${taskId}: ${t.definition.title}（定义 v${t.definition.version}）`, { task: taskSummary(t), definition: t.definition });
	}
	if (action === "update") {
		const taskId = reqId(params, "taskId", where);
		const patch = reqRecord(params, "patch", where);
		const allowWhileRunning = optBool(params, "allowWhileRunning", false);
		const { result, persisted } = store.transact(() => {
			const t = store.requireTask(taskId, where);
			if (t.status === "running" && !allowWhileRunning) {
				throw new TaskError("conflict", `${where}: 任务正在 running，禁止修改定义（如确需修改，传 allowWhileRunning=true 并将审计留痕）`, { recoverable: true });
			}
			const next = readDefinition(patch, where, t.definition);
			const fingerprintBefore = fingerprintOf(t.definition);
			t.definition = next;
			t.updatedAt = store.clock.now();
			emitLog(store, {
				taskId,
				level: t.status === "running" ? "warn" : "info",
				type: "definition.updated",
				message: `任务定义更新至 v${next.version}${t.status === "running" ? "（执行期间强制修改）" : ""}`,
				data: { fingerprintBefore },
			});
			return t;
		});
		await persisted;
		return ok(`已更新任务 ${taskId} 定义至 v${result.definition.version}`, { task: taskSummary(result), definition: result.definition });
	}
	if (action === "list") {
		const status = optString(params, "status");
		const parentTaskId = optString(params, "parentTaskId");
		const offset = optInt(params, "offset", 0, 0, 1_000_000, where);
		const limit = optInt(params, "limit", 50, 1, 500, where);
		let all = store.docView.tasks;
		if (status) all = all.filter((t) => t.status === status);
		if (parentTaskId) all = all.filter((t) => t.parentTaskId === parentTaskId);
		const page = paginate(all, offset, limit);
		return ok(
			`共 ${page.total} 个任务（显示 ${page.items.length}）`,
			{ items: page.items.map(taskSummary), total: page.total, nextOffset: page.nextOffset },
		);
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 create/get/update/list）`);
}

/* ---------------- Todo ---------------- */

const TODO_STATUSES: TodoStatus[] = ["pending", "in_progress", "completed", "blocked", "cancelled"];

function normalizeTitleKey(s: string): string {
	return s.toLowerCase().replace(/\s+/g, " ").trim();
}

function todoView(t: TodoItem): Record<string, unknown> {
	return {
		todoId: t.todoId,
		taskId: t.taskId,
		subTaskId: t.subTaskId,
		title: t.title,
		status: t.status,
		priority: t.priority,
		weight: t.weight,
		sortOrder: t.sortOrder,
		version: t.version,
		updatedAt: t.updatedAt,
	};
}

function checkTodoQuota(store: TaskStore, task: TaskRecord, where: string): void {
	const max = task.definition.resourceLimits?.maxTodos;
	if (max !== undefined && store.todosOf(task.taskId).length >= max) {
		throw new TaskError("quota", `${where}: 任务 ${task.taskId} 的 Todo 数已达定义上限 ${max}`);
	}
}

export async function runTodo(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "todo";
	if (action === "create") {
		const taskId = reqId(params, "taskId", where);
		const title = reqString(params, "title", where);
		const priority = optInt(params, "priority", 0, -1000, 1000, where);
		const weight = optInt(params, "weight", 1, 1, 1000, where);
		const subTaskId = optString(params, "subTaskId");
		const allowDuplicate = optBool(params, "allowDuplicate", false);
		const { result, persisted } = store.transact(() => {
			const task = store.requireTask(taskId, where);
			checkTodoQuota(store, task, where);
			if (subTaskId && !store.getTask(subTaskId)) {
				throw new TaskError("not-found", `${where}: 关联子任务不存在: ${subTaskId}`);
			}
			if (!allowDuplicate) {
				const dup = store.todosOf(taskId).find((x) => normalizeTitleKey(x.title) === normalizeTitleKey(title) && x.status !== "completed" && x.status !== "cancelled");
				if (dup) throw new TaskError("conflict", `${where}: 任务内已存在同名未完成条目: ${dup.todoId}`, { retryable: true });
			}
			const now = store.clock.now();
			const item: TodoItem = {
				todoId: store.idGen.newId("todo"),
				taskId,
				subTaskId,
				title,
				status: "pending",
				priority,
				weight,
				sortOrder: store.todosOf(taskId).length,
				history: [{ at: now, kind: "created" }],
				createdAt: now,
				updatedAt: now,
				version: 1,
			};
			store.docView.todos.push(item);
			emitLog(store, { taskId, subTaskId, type: "todo.created", message: `创建待办: ${title}` });
			return item;
		});
		await persisted;
		return ok(`已创建待办 ${result.todoId}: ${result.title}`, { todo: todoView(result) });
	}
	if (action === "get") {
		const todoId = reqId(params, "todoId", where);
		const t = store.getTodo(todoId);
		if (!t) throw new TaskError("not-found", `${where}: 待办不存在: ${todoId}`);
		return ok(`待办 ${todoId}: ${t.title}（${t.status}）`, { todo: todoView(t), history: t.history });
	}
	if (action === "list") {
		const taskId = reqId(params, "taskId", where);
		store.requireTask(taskId, where);
		const status = optString(params, "status");
		const sort = optString(params, "sort") ?? "order";
		const offset = optInt(params, "offset", 0, 0, 1_000_000, where);
		const limit = optInt(params, "limit", 50, 1, 500, where);
		let all = store.todosOf(taskId);
		if (status) {
			if (!TODO_STATUSES.includes(status as TodoStatus)) throw new TaskError("invalid-params", `${where}: 非法 status ${status}`);
			all = all.filter((t) => t.status === status);
		}
		if (sort === "priority") all = [...all].sort((a, b) => b.priority - a.priority || a.sortOrder - b.sortOrder);
		else if (sort !== "order") throw new TaskError("invalid-params", `${where}: sort 仅支持 order/priority`);
		const page = paginate(all, offset, limit);
		return ok(`任务 ${taskId} 共 ${page.total} 条待办`, { items: page.items.map(todoView), total: page.total, nextOffset: page.nextOffset });
	}
	if (action === "update") {
		const todoId = reqId(params, "todoId", where);
		const title = optString(params, "title");
		const priority = params.priority !== undefined ? optInt(params, "priority", 0, -1000, 1000, where) : undefined;
		const weight = params.weight !== undefined ? optInt(params, "weight", 1, 1, 1000, where) : undefined;
		const { result, persisted } = store.transact(() => {
			const t = store.getTodo(todoId);
			if (!t) throw new TaskError("not-found", `${where}: 待办不存在: ${todoId}`);
			const now = store.clock.now();
			if (title !== undefined) t.title = title;
			if (priority !== undefined) t.priority = priority;
			if (weight !== undefined) t.weight = weight;
			t.version++;
			t.updatedAt = now;
			t.history.push({ at: now, kind: "updated" });
			emitLog(store, { taskId: t.taskId, subTaskId: t.subTaskId, type: "todo.updated", message: `更新待办: ${t.title}` });
			return t;
		});
		await persisted;
		return ok(`已更新待办 ${todoId}`, { todo: todoView(result) });
	}
	if (action === "setStatus") {
		const todoId = reqId(params, "todoId", where);
		const status = reqString(params, "status", where) as TodoStatus;
		if (!TODO_STATUSES.includes(status)) throw new TaskError("invalid-params", `${where}: 非法 status ${status}`);
		const { result, persisted } = store.transact(() => {
			const t = store.getTodo(todoId);
			if (!t) throw new TaskError("not-found", `${where}: 待办不存在: ${todoId}`);
			const now = store.clock.now();
			t.status = status;
			t.version++;
			t.updatedAt = now;
			t.history.push({ at: now, kind: "status", detail: status });
			emitLog(store, { taskId: t.taskId, subTaskId: t.subTaskId, type: "todo.status", message: `待办《${t.title}》状态 -> ${status}` });
			return t;
		});
		await persisted;
		return ok(`待办 ${todoId} 状态已置为 ${result.status}`, { todo: todoView(result) });
	}
	if (action === "remove") {
		const todoId = reqId(params, "todoId", where);
		const { result, persisted } = store.transact(() => {
			const idx = store.docView.todos.findIndex((t) => t.todoId === todoId);
			if (idx < 0) throw new TaskError("not-found", `${where}: 待办不存在: ${todoId}`);
			const [removed] = store.docView.todos.splice(idx, 1);
			emitLog(store, { taskId: removed!.taskId, subTaskId: removed!.subTaskId, type: "todo.removed", message: `删除待办: ${removed!.title}（其历史随条目一并删除，此处仅留日志痕）` });
			return removed!;
		});
		await persisted;
		return ok(`已删除待办 ${todoId}: ${result.title}`, { removed: result.todoId });
	}
	if (action === "batch") {
		const taskId = reqId(params, "taskId", where);
		const itemsRaw = params.items;
		const updatesRaw = params.updates;
		if ((itemsRaw === undefined && updatesRaw === undefined) || (itemsRaw !== undefined && updatesRaw !== undefined)) {
			throw new TaskError("invalid-params", `${where}: batch 须且只能提供 items（批量创建）或 updates（批量状态更新）之一`);
		}
		if (itemsRaw !== undefined) {
			if (!Array.isArray(itemsRaw) || itemsRaw.length === 0 || itemsRaw.length > 500) {
				throw new TaskError("invalid-params", `${where}: items 必须为 1..500 的数组`);
			}
			// 先全量校验，再统一落盘（原子批）。
			const parsed = itemsRaw.map((raw, i) => {
				if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TaskError("invalid-params", `${where}: items[${i}] 必须为对象`);
				const r = raw as Record<string, unknown>;
				return {
					title: reqString(r, "title", `${where} items[${i}]`),
					priority: optInt(r, "priority", 0, -1000, 1000, where),
					weight: optInt(r, "weight", 1, 1, 1000, where),
					subTaskId: optString(r, "subTaskId"),
				};
			});
			const { result, persisted } = store.transact(() => {
				const task = store.requireTask(taskId, where);
				const max = task.definition.resourceLimits?.maxTodos;
				if (max !== undefined && store.todosOf(taskId).length + parsed.length > max) {
					throw new TaskError("quota", `${where}: 批量创建超过定义上限 ${max}`);
				}
				const now = store.clock.now();
				const base = store.todosOf(taskId).length;
				const created: TodoItem[] = parsed.map((p, i) => ({
					todoId: store.idGen.newId("todo"),
					taskId,
					subTaskId: p.subTaskId,
					title: p.title,
					status: "pending",
					priority: p.priority,
					weight: p.weight,
					sortOrder: base + i,
					history: [{ at: now, kind: "created" }],
					createdAt: now,
					updatedAt: now,
					version: 1,
				}));
				for (const c of created) {
					if (c.subTaskId && !store.getTask(c.subTaskId)) throw new TaskError("not-found", `${where}: 关联子任务不存在: ${c.subTaskId}`);
					store.docView.todos.push(c);
				}
				emitLog(store, { taskId, type: "todo.batch", message: `批量创建待办 ${created.length} 条` });
				return created;
			});
			await persisted;
			return ok(`已批量创建 ${result.length} 条待办`, { items: result.map(todoView) });
		}
		if (!Array.isArray(updatesRaw) || updatesRaw.length === 0 || updatesRaw.length > 500) {
			throw new TaskError("invalid-params", `${where}: updates 必须为 1..500 的数组`);
		}
		const parsedUpdates = updatesRaw.map((raw, i) => {
			if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TaskError("invalid-params", `${where}: updates[${i}] 必须为对象`);
			const r = raw as Record<string, unknown>;
			const status = reqString(r, "status", `${where} updates[${i}]`) as TodoStatus;
			if (!TODO_STATUSES.includes(status)) throw new TaskError("invalid-params", `${where}: updates[${i}].status 非法: ${status}`);
			return { todoId: reqId(r, "todoId", `${where} updates[${i}]`), status };
		});
		const { result, persisted } = store.transact(() => {
			const now = store.clock.now();
			const applied: TodoItem[] = [];
			for (const u of parsedUpdates) {
				const t = store.getTodo(u.todoId);
				if (!t || t.taskId !== taskId) throw new TaskError("not-found", `${where}: 待办不存在或不属于任务 ${taskId}: ${u.todoId}`);
				t.status = u.status;
				t.version++;
				t.updatedAt = now;
				t.history.push({ at: now, kind: "status", detail: u.status });
				applied.push(t);
			}
			emitLog(store, { taskId, type: "todo.batch", message: `批量更新待办状态 ${applied.length} 条` });
			return applied;
		});
		await persisted;
		return ok(`已批量更新 ${result.length} 条待办状态`, { items: result.map(todoView) });
	}
	if (action === "reorder") {
		const taskId = reqId(params, "taskId", where);
		const ordered = optStringArray(params, "orderedTodoIds", where);
		if (ordered.length === 0) throw new TaskError("invalid-params", `${where}: orderedTodoIds 不能为空`);
		const { persisted } = store.transact(() => {
			const current = store.todosOf(taskId);
			const byId = new Map(current.map((t) => [t.todoId, t]));
			for (const id of ordered) {
				if (!byId.has(id)) throw new TaskError("not-found", `${where}: 待办不属于任务 ${taskId}: ${id}`);
			}
			if (new Set(ordered).size !== ordered.length) throw new TaskError("invalid-params", `${where}: orderedTodoIds 含重复项`);
			const now = store.clock.now();
			const remaining = current.filter((t) => !ordered.includes(t.todoId));
			[...ordered.map((id) => byId.get(id)!), ...remaining].forEach((t, i) => {
				t.sortOrder = i;
				t.updatedAt = now;
				t.history.push({ at: now, kind: "reordered" });
			});
			emitLog(store, { taskId, type: "todo.reordered", message: `待办已重排序（置顶 ${ordered.length} 条）` });
		});
		await persisted;
		return ok(`任务 ${taskId} 待办顺序已更新`, {});
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 create/get/list/update/setStatus/remove/batch/reorder）`);
}

/* ---------------- Status ---------------- */

export async function runStatus(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "status";
	if (action === "get") {
		const taskId = reqId(params, "taskId", where);
		const t = store.requireTask(taskId, where);
		return ok(`任务 ${taskId} 当前状态: ${t.status}（版本 ${t.statusVersion}）`, {
			taskId,
			status: t.status,
			statusVersion: t.statusVersion,
			historyTail: t.statusHistory.slice(-10),
		});
	}
	if (action === "transition") {
		const taskId = reqId(params, "taskId", where);
		const to = reqString(params, "to", where) as TaskStatus;
		const valid: TaskStatus[] = ["pending", "ready", "running", "waiting", "blocked", "suspended", "completed", "failed", "cancelled"];
		if (!valid.includes(to)) throw new TaskError("invalid-params", `${where}: 非法目标状态 ${to}`);
		const reason = optString(params, "reason");
		const expectedVersion = params.expectedVersion !== undefined ? optInt(params, "expectedVersion", 0, 0, 2_147_483_647, where) : undefined;
		const { result, persisted } = store.transact(() => transitionTask(store, taskId, to, { reason, actor: "agent", expectedVersion, where }));
		await persisted;
		if (to === "cancelled") store.abortTask(taskId, new Error(reason ?? "cancelled via status tool"));
		return ok(`任务 ${taskId} 状态已转为 ${result.status}（v${result.statusVersion}）`, { taskId, status: result.status, statusVersion: result.statusVersion });
	}
	if (action === "history") {
		const taskId = reqId(params, "taskId", where);
		const t = store.requireTask(taskId, where);
		const offset = optInt(params, "offset", 0, 0, 1_000_000, where);
		const limit = optInt(params, "limit", 50, 1, 500, where);
		const page = paginate(t.statusHistory, offset, limit);
		return ok(`任务 ${taskId} 状态历史共 ${page.total} 条`, { items: page.items, total: page.total, nextOffset: page.nextOffset });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 get/transition/history）`);
}

/* ---------------- Context ---------------- */

function checkContextSize(store: TaskStore, ctx: Record<string, unknown>, where: string): void {
	const size = byteLength(JSON.stringify(ctx));
	if (size > store.maxContextBytes) {
		throw new TaskError("quota", `${where}: 上下文序列化后 ${size} 字节，超过上限 ${store.maxContextBytes}`);
	}
}

export async function runContext(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "context";
	if (action === "get") {
		const taskId = reqId(params, "taskId", where);
		const t = store.requireTask(taskId, where);
		const keys = optStringArray(params, "keys", where);
		const value = keys.length ? Object.fromEntries(keys.filter((k) => k in t.context).map((k) => [k, t.context[k]])) : t.context;
		return ok(`任务 ${taskId} 上下文（版本 ${t.contextVersion}）`, { taskId, contextVersion: t.contextVersion, context: value });
	}
	if (action === "set") {
		const taskId = reqId(params, "taskId", where);
		const patch = reqRecord(params, "patch", where);
		const unset = optStringArray(params, "unset", where);
		const expectedVersion = params.expectedVersion !== undefined ? optInt(params, "expectedVersion", 0, 0, 2_147_483_647, where) : undefined;
		const cleaned = redactSecrets(patch);
		const { result, persisted } = store.transact(() => {
			const t = store.requireTask(taskId, where);
			if (expectedVersion !== undefined && expectedVersion !== t.contextVersion) {
				throw new TaskError("conflict", `${where}: 上下文版本冲突（期望 ${expectedVersion}，当前 ${t.contextVersion}）`, { retryable: true });
			}
			const next: Record<string, unknown> = { ...t.context };
			for (const k of unset) delete next[k];
			for (const [k, v] of Object.entries(cleaned.value)) {
				if (v === undefined) delete next[k];
				else next[k] = v;
			}
			checkContextSize(store, next, where);
			t.context = next;
			t.contextVersion++;
			t.updatedAt = store.clock.now();
			emitLog(store, {
				taskId,
				type: "context.updated",
				message: `上下文更新至 v${t.contextVersion}（键 ${(Object.keys(patch).length + unset.length)} 个${cleaned.redactions ? `，脱敏 ${cleaned.redactions} 处` : ""}）`,
			});
			return t;
		});
		await persisted;
		return ok(`任务 ${taskId} 上下文已更新至 v${result.contextVersion}${cleaned.redactions ? `（脱敏 ${cleaned.redactions} 处敏感字段）` : ""}`, {
			taskId,
			contextVersion: result.contextVersion,
			keys: Object.keys(result.context),
			redactions: cleaned.redactions,
		});
	}
	if (action === "deleteField") {
		const taskId = reqId(params, "taskId", where);
		const key = reqString(params, "key", where);
		const { result, persisted } = store.transact(() => {
			const t = store.requireTask(taskId, where);
			if (!(key in t.context)) throw new TaskError("not-found", `${where}: 上下文字段不存在: ${key}`);
			delete t.context[key];
			t.contextVersion++;
			t.updatedAt = store.clock.now();
			emitLog(store, { taskId, type: "context.updated", message: `上下文删除字段 ${key}（v${t.contextVersion}）` });
			return t;
		});
		await persisted;
		return ok(`已删除任务 ${taskId} 的上下文字段 ${key}（v${result.contextVersion}）`, { taskId, contextVersion: result.contextVersion });
	}
	if (action === "inheritFromParent") {
		const taskId = reqId(params, "taskId", where);
		const { result, persisted } = store.transact(() => {
			const t = store.requireTask(taskId, where);
			if (!t.parentTaskId) throw new TaskError("invalid-params", `${where}: 任务 ${taskId} 无父任务，无可继承上下文`);
			const parent = store.requireTask(t.parentTaskId, where);
			const cleaned = redactSecrets(parent.context);
			const next = { ...cleaned.value, ...t.context }; // 子任务既有键优先，父键补缺
			checkContextSize(store, next, where);
			t.context = next;
			t.contextVersion++;
			t.updatedAt = store.clock.now();
			emitLog(store, { taskId, type: "context.updated", message: `已从父任务 ${parent.taskId} 继承上下文（v${t.contextVersion}）` });
			return t;
		});
		await persisted;
		return ok(`已继承父任务上下文（任务 ${taskId} 现 v${result.contextVersion}）`, { taskId, contextVersion: result.contextVersion });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 get/set/deleteField/inheritFromParent）`);
}

export function resolveInsideRoot(root: string, target: string): string {
	// 供 artifact 校验：归一化后仍须在 root 内（与 sandbox.assertInside 同义、工具内独立实现防绕过）
	const absRoot = path.resolve(root);
	const abs = path.resolve(absRoot, target);
	const rel = path.relative(absRoot, abs);
	if (rel.startsWith("..") || path.isAbsolute(rel)) {
		throw new TaskError("permission", `artifact: 文件引用超出工作区范围: ${target}`);
	}
	return abs;
}
