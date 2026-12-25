/**
 * orchestrate.ts — 编排域：dependency / branch / schedule / delegate。
 *
 * 边界纪律：
 *  - Dependency 只维护关系与就绪判定，不触发任何执行；
 *  - Branch 只做受限条件求值（无 eval/Function），不选择后自动执行；
 *  - Schedule 区分「建议（next）」「领取（claim）」「执行（Agent 的事）」；
 *  - Delegate 复用宿主注入的 subagentRunner（框架无子 Agent 机制时如实报
 *    unsupported），绝不自建第二套主循环、绝不模拟成功。
 */

import {
	TaskError,
	TERMINAL_STATUSES,
	type TaskRecord,
	type ToolOutcome,
	type ToolParams,
} from "../abc.ts";
import type { TaskStore } from "./store.ts";
import { emitLog, transitionTask } from "./state.ts";
import { evaluateReadiness } from "./persist.ts";
import { registerArtifactInternal } from "./persist.ts";
import { requestCancel } from "./control.ts";
import { optInt, optRecord, optString, optStringArray, redactSecrets, reqId, reqString } from "./util.ts";
import { ok } from "../abc.ts";

/* ---------------- Dependency ---------------- */

function findCyclePath(store: TaskStore, fromTaskId: string, targetTaskId: string): string[] | null {
	// 从 fromTaskId 沿“依赖边”DFS，若能到达 targetTaskId 则存在环；返回路径。
	const visited = new Set<string>();
	const stack: string[] = [];
	const dfs = (id: string): string[] | null => {
		if (id === targetTaskId) return [...stack, id];
		if (visited.has(id)) return null;
		visited.add(id);
		stack.push(id);
		for (const e of store.docView.dependencies.filter((x) => x.taskId === id)) {
			const hit = dfs(e.dependsOnTaskId);
			if (hit) return hit;
		}
		stack.pop();
		return null;
	};
	return dfs(fromTaskId);
}

export async function runDependency(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "dependency";
	if (action === "add") {
		const taskId = reqId(params, "taskId", where);
		const dependsOnTaskId = reqId(params, "dependsOnTaskId", where);
		if (taskId === dependsOnTaskId) {
			throw new TaskError("cycle", `${where}: 不允许自依赖（${taskId}）`);
		}
		const { persisted } = store.transact(() => {
			store.requireTask(taskId, where);
			store.requireTask(dependsOnTaskId, where);
			const cycle = findCyclePath(store, dependsOnTaskId, taskId);
			if (cycle) {
				throw new TaskError("cycle", `${where}: 添加依赖将形成循环: ${[taskId, ...cycle].join(" -> ")}`);
			}
			if (store.docView.dependencies.some((e) => e.taskId === taskId && e.dependsOnTaskId === dependsOnTaskId)) {
				throw new TaskError("conflict", `${where}: 依赖已存在: ${taskId} -> ${dependsOnTaskId}`);
			}
			store.docView.dependencies.push({ taskId, dependsOnTaskId, createdAt: store.clock.now() });
			emitLog(store, { taskId, type: "dependency.added", message: `添加依赖: ${taskId} 等待 ${dependsOnTaskId}` });
		});
		await persisted;
		return ok(`已添加依赖: ${taskId} 等待 ${dependsOnTaskId}`, { taskId, dependsOnTaskId });
	}
	if (action === "remove") {
		const taskId = reqId(params, "taskId", where);
		const dependsOnTaskId = reqId(params, "dependsOnTaskId", where);
		const { persisted } = store.transact(() => {
			const idx = store.docView.dependencies.findIndex((e) => e.taskId === taskId && e.dependsOnTaskId === dependsOnTaskId);
			if (idx < 0) throw new TaskError("not-found", `${where}: 依赖不存在: ${taskId} -> ${dependsOnTaskId}`);
			store.docView.dependencies.splice(idx, 1);
			emitLog(store, { taskId, type: "dependency.removed", message: `删除依赖: ${taskId} 不再等待 ${dependsOnTaskId}` });
		});
		await persisted;
		return ok(`已删除依赖: ${taskId} -> ${dependsOnTaskId}`, {});
	}
	if (action === "listPre") {
		const taskId = reqId(params, "taskId", where);
		store.requireTask(taskId, where);
		const direct = store.docView.dependencies.filter((e) => e.taskId === taskId).map((e) => e.dependsOnTaskId);
		return ok(`任务 ${taskId} 的直接前置: ${direct.join(", ") || "无"}`, { taskId, predecessors: direct });
	}
	if (action === "listPost") {
		const taskId = reqId(params, "taskId", where);
		store.requireTask(taskId, where);
		const direct = store.docView.dependencies.filter((e) => e.dependsOnTaskId === taskId).map((e) => e.taskId);
		return ok(`任务 ${taskId} 的直接后置: ${direct.join(", ") || "无"}`, { taskId, successors: direct });
	}
	if (action === "chain") {
		const taskId = reqId(params, "taskId", where);
		store.requireTask(taskId, where);
		// 全部祖先（传递前置）按拓扑深度排序输出。
		const seen = new Set<string>();
		const order: string[] = [];
		const visit = (id: string) => {
			if (seen.has(id)) return;
			seen.add(id);
			order.push(id);
			for (const e of store.docView.dependencies.filter((x) => x.taskId === id)) visit(e.dependsOnTaskId);
		};
		visit(taskId);
		const ancestors = order.slice(1);
		return ok(`任务 ${taskId} 的完整依赖链共 ${ancestors.length} 个前置`, { taskId, ancestors });
	}
	if (action === "check") {
		const taskId = reqId(params, "taskId", where);
		const r = evaluateReadiness(store, taskId, where);
		return ok(
			r.ready ? `任务 ${taskId} 依赖已满足（${r.reasons.length} 个前置全部完成）` : `任务 ${taskId} 依赖未满足`,
			{ taskId, ready: r.ready, reasons: r.reasons },
		);
	}
	if (action === "blockedReason") {
		const taskId = reqId(params, "taskId", where);
		const r = evaluateReadiness(store, taskId, where);
		const blockers = r.reasons.filter((x) => !x.satisfied);
		return ok(
			blockers.length ? `任务 ${taskId} 被阻塞: ${blockers.map((b) => `${b.taskId}(${b.status}: ${b.note})`).join("；")}` : `任务 ${taskId} 无依赖阻塞`,
			{ taskId, blocked: blockers.length > 0, blockers },
		);
	}
	if (action === "affectedBy") {
		const taskId = reqId(params, "taskId", where);
		store.requireTask(taskId, where);
		const seen = new Set<string>();
		const queue = [taskId];
		const affected: string[] = [];
		while (queue.length) {
			const cur = queue.shift()!;
			for (const e of store.docView.dependencies.filter((x) => x.dependsOnTaskId === cur)) {
				if (!seen.has(e.taskId)) {
					seen.add(e.taskId);
					affected.push(e.taskId);
					queue.push(e.taskId);
				}
			}
		}
		return ok(`若 ${taskId} 状态变化，将影响 ${affected.length} 个后续任务`, { taskId, affected });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 add/remove/listPre/listPost/chain/check/blockedReason/affectedBy）`);
}

/* ---------------- Branch（受限条件 DSL） ---------------- */

type ConditionNode =
	| { field: string; op: string; value?: unknown }
	| { all: ConditionNode[] }
	| { any: ConditionNode[] }
	| { not: ConditionNode };

const BRANCH_OPS = new Set(["eq", "ne", "gt", "gte", "lt", "lte", "in", "contains", "exists"]);
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;

function validateCondition(node: unknown, depth: number, where: string): ConditionNode {
	if (depth > 5) throw new TaskError("invalid-params", `${where}: 条件嵌套过深（上限 5 层）`);
	if (!node || typeof node !== "object" || Array.isArray(node)) {
		throw new TaskError("invalid-params", `${where}: 条件须为对象`);
	}
	const rec = node as Record<string, unknown>;
	const keys = Object.keys(rec);
	if (keys.includes("all") || keys.includes("any")) {
		const key = keys.includes("all") ? "all" : "any";
		const arr = rec[key];
		if (!Array.isArray(arr) || arr.length === 0 || arr.length > 20) {
			throw new TaskError("invalid-params", `${where}: ${key} 须为 1..20 个子条件的数组`);
		}
		return key === "all" ? { all: arr.map((c) => validateCondition(c, depth + 1, where)) } : { any: arr.map((c) => validateCondition(c, depth + 1, where)) };
	}
	if (keys.includes("not")) {
		return { not: validateCondition(rec.not, depth + 1, where) };
	}
	const field = rec.field;
	const op = rec.op;
	if (typeof field !== "string" || !FIELD_RE.test(field)) {
		throw new TaskError("invalid-params", `${where}: 条件 field 不合法（须为点分标识）: ${String(field).slice(0, 40)}`);
	}
	if (typeof op !== "string" || !BRANCH_OPS.has(op)) {
		throw new TaskError("invalid-params", `${where}: 条件 op 不支持: ${String(op)}（支持 ${[...BRANCH_OPS].join("/")}）`);
	}
	if (op !== "exists" && !("value" in rec)) {
		throw new TaskError("invalid-params", `${where}: 条件 op=${op} 须提供 value`);
	}
	return { field, op, value: rec.value };
}

function resolveField(ctx: Record<string, unknown>, field: string): { exists: boolean; value: unknown } {
	let cur: unknown = ctx;
	for (const part of field.split(".")) {
		if (!cur || typeof cur !== "object" || !(part in (cur as Record<string, unknown>))) {
			return { exists: false, value: undefined };
		}
		cur = (cur as Record<string, unknown>)[part];
	}
	return { exists: true, value: cur };
}

interface EvalTraceEntry {
	branch: string;
	matched: boolean;
	detail: string;
}

function evalCondition(node: ConditionNode, ctx: Record<string, unknown>): { result: boolean; detail: string } {
	if ("all" in node) {
		const parts = node.all.map((c) => evalCondition(c, ctx));
		return { result: parts.every((p) => p.result), detail: `all(${parts.map((p) => p.detail).join("; ")})` };
	}
	if ("any" in node) {
		const parts = node.any.map((c) => evalCondition(c, ctx));
		return { result: parts.some((p) => p.result), detail: `any(${parts.map((p) => p.detail).join("; ")})` };
	}
	if ("not" in node) {
		const inner = evalCondition(node.not, ctx);
		return { result: !inner.result, detail: `not(${inner.detail})` };
	}
	const { field, op, value } = node;
	const { exists, value: actual } = resolveField(ctx, field);
	if (op === "exists") return { result: exists === true, detail: `${field} 存在=${exists}` };
	if (!exists) return { result: false, detail: `${field} 缺失` };
	switch (op) {
		case "eq":
			return { result: actual === value, detail: `${field}==${JSON.stringify(value)} → ${actual === value}` };
		case "ne":
			return { result: actual !== value, detail: `${field}!=${JSON.stringify(value)} → ${actual !== value}` };
		case "gt":
		case "gte":
		case "lt":
		case "lte": {
			if (typeof actual !== "number" || typeof value !== "number") {
				return { result: false, detail: `${field} ${op} ${JSON.stringify(value)} 类型不匹配` };
			}
			const r = op === "gt" ? actual > value : op === "gte" ? actual >= value : op === "lt" ? actual < value : actual <= value;
			return { result: r, detail: `${field}${op}${value} → ${r}` };
		}
		case "in": {
			if (!Array.isArray(value)) return { result: false, detail: `${field} in 非数组值` };
			const r = value.includes(actual);
			return { result: r, detail: `${field} in [..] → ${r}` };
		}
		case "contains": {
			if (typeof actual === "string" && typeof value === "string") {
				const r = actual.includes(value);
				return { result: r, detail: `${field} contains → ${r}` };
			}
			if (Array.isArray(actual)) {
				const r = actual.includes(value);
				return { result: r, detail: `${field} contains → ${r}` };
			}
			return { result: false, detail: `${field} contains 类型不匹配` };
		}
		default:
			return { result: false, detail: `未知 op ${op}` };
	}
}

export async function runBranch(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "branch";
	if (action !== "evaluate" && action !== "validate") {
		throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 evaluate/validate）`);
	}
	const branchesRaw = params.branches;
	if (!Array.isArray(branchesRaw) || branchesRaw.length === 0 || branchesRaw.length > 50) {
		throw new TaskError("invalid-params", `${where}: branches 须为 1..50 的数组`);
	}
	const branches = branchesRaw.map((raw, i) => {
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TaskError("invalid-params", `${where}: branches[${i}] 须为对象`);
		const r = raw as Record<string, unknown>;
		const name = reqString(r, "name", `${where} branches[${i}]`);
		const when = validateCondition(r.when, 0, `${where} branches[${i}].when`);
		const priority = r.priority !== undefined ? optInt(r, "priority", 0, -1000, 1000, `${where} branches[${i}]`) : 0;
		return { name, when, priority, index: i };
	});
	const names = branches.map((b) => b.name);
	if (new Set(names).size !== names.length) throw new TaskError("invalid-params", `${where}: 分支名重复`);
	const defaultBranch = optString(params, "defaultBranch");
	if (defaultBranch !== undefined && !names.includes(defaultBranch)) {
		throw new TaskError("invalid-params", `${where}: defaultBranch 不在分支名单中: ${defaultBranch}`);
	}
	if (action === "validate") {
		return ok(`分支定义合法（${branches.length} 个分支，默认 ${defaultBranch ?? "无"}）`, { branches: names, defaultBranch: defaultBranch ?? null });
	}
	const taskId = optString(params, "taskId");
	let ctx: Record<string, unknown>;
	if (taskId) {
		ctx = store.requireTask(reqId(params, "taskId", where), where).context;
	} else {
		ctx = optRecord(params, "context") ?? {};
	}
	const ordered = [...branches].sort((a, b) => b.priority - a.priority || a.index - b.index);
	const trace: EvalTraceEntry[] = [];
	let selected: string | null = null;
	for (const b of ordered) {
		const { result, detail } = evalCondition(b.when, ctx);
		trace.push({ branch: b.name, matched: result, detail });
		if (result && selected === null) selected = b.name;
	}
	if (selected === null && defaultBranch) selected = defaultBranch;
	if (selected === null) {
		if (taskId) {
			const { persisted } = store.transact(() => {
				emitLog(store, { taskId, type: "branch.no_match", level: "warn", message: `分支求值无匹配（trace: ${trace.map((t) => `${t.branch}:${t.matched}`).join(", ")}）` });
			});
			await persisted;
		}
		throw new TaskError("blocked", `${where}: 无分支匹配且未指定默认分支`, { recoverable: true });
	}
	if (taskId) {
		const { persisted } = store.transact(() => {
			emitLog(store, { taskId, type: "branch.selected", message: `分支选择: ${selected}`, data: { trace } });
		});
		await persisted;
	}
	return ok(`选中分支: ${selected}`, { selected, trace, defaultBranch: defaultBranch ?? null, viaDefault: selected === defaultBranch && !trace.some((t) => t.matched) });
}

/* ---------------- Schedule ---------------- */

function liveClaim(t: TaskRecord, now: number): boolean {
	return !!t.claim && t.claim.leaseExpiresAt > now;
}

export async function runSchedule(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "schedule";
	if (action === "next") {
		const limit = optInt(params, "limit", 5, 1, 50, where);
		const now = store.clock.now();
		const candidates = store.docView.tasks
			.filter((t) => t.status === "pending" || t.status === "ready")
			.filter((t) => !liveClaim(t, now))
			.map((t) => ({ t, r: evaluateReadiness(store, t.taskId, where) }))
			.filter((x) => x.r.ready)
			.sort((a, b) => b.t.priority - a.t.priority || a.t.createdAt - b.t.createdAt)
			.slice(0, limit);
		return ok(
			candidates.length ? `建议执行: ${candidates.map((c) => c.t.taskId).join(", ")}` : "当前无可执行任务",
			{
				kind: "suggestion",
				note: "next 仅为调度建议，未领取、未启动任何执行；执行须经 claim 后由 Agent 完成",
				items: candidates.map((c) => ({ taskId: c.t.taskId, title: c.t.definition.title, priority: c.t.priority, status: c.t.status })),
			},
		);
	}
	if (action === "claim") {
		const taskId = reqId(params, "taskId", where);
		const claimantId = reqString(params, "claimantId", where);
		const leaseMs = optInt(params, "leaseMs", 300_000, 1000, 3_600_000, where);
		const maxConcurrent = optInt(params, "maxConcurrent", 4, 1, 1000, where);
		const { result, persisted } = store.transact(() => {
			const now = store.clock.now();
			const t = store.requireTask(taskId, where);
			if (TERMINAL_STATUSES.includes(t.status)) throw new TaskError("conflict", `${where}: 任务已终结（${t.status}），不可领取`);
			if (t.status !== "pending" && t.status !== "ready") {
				throw new TaskError("blocked", `${where}: 任务状态 ${t.status} 不可领取（应为 pending/ready）`);
			}
			if (liveClaim(t, now) && t.claim!.claimedBy !== claimantId) {
				throw new TaskError("conflict", `${where}: 任务已被 ${t.claim!.claimedBy} 领取（租约至 ${new Date(t.claim!.leaseExpiresAt).toISOString()}）`, { retryable: true });
			}
			const readiness = evaluateReadiness(store, taskId, where);
			if (!readiness.ready) {
				throw new TaskError("blocked", `${where}: 依赖未满足: ${readiness.reasons.filter((r) => !r.satisfied).map((r) => `${r.taskId}(${r.status})`).join(", ")}`, { recoverable: true });
			}
			const active = store.docView.tasks.filter(
				(x) => x.taskId !== taskId && (x.status === "running" || (liveClaim(x, now) && !TERMINAL_STATUSES.includes(x.status))),
			).length;
			if (active >= maxConcurrent) {
				throw new TaskError("quota", `${where}: 并发已达上限 ${maxConcurrent}（running/已领取共 ${active}）`, { retryable: true });
			}
			if (t.status === "pending") {
				transitionTask(store, taskId, "ready", { actor: "schedule", reason: `领取 by ${claimantId}`, skipParentGuard: true, where });
			}
			const cur = store.requireTask(taskId, where);
			cur.claim = { claimedBy: claimantId, claimedAt: now, leaseExpiresAt: now + leaseMs };
			cur.updatedAt = now;
			emitLog(store, { taskId, type: "schedule.claimed", message: `任务已领取 by ${claimantId}（租约 ${leaseMs}ms）` });
			return cur;
		});
		await persisted;
		return ok(`任务 ${taskId} 已领取（租约至 ${new Date(result.claim!.leaseExpiresAt).toISOString()}）`, {
			taskId,
			claim: result.claim,
			kind: "claim",
			note: "领取仅为占用标记；实际执行由 Agent 在领取后完成，完成后应释放或转终态",
		});
	}
	if (action === "release") {
		const taskId = reqId(params, "taskId", where);
		const claimantId = reqString(params, "claimantId", where);
		const { persisted } = store.transact(() => {
			const t = store.requireTask(taskId, where);
			if (!t.claim) throw new TaskError("conflict", `${where}: 任务 ${taskId} 当前无人领取`);
			if (t.claim.claimedBy !== claimantId) throw new TaskError("permission", `${where}: 只有领取者 ${t.claim.claimedBy} 可释放`);
			delete t.claim;
			t.updatedAt = store.clock.now();
			emitLog(store, { taskId, type: "schedule.released", message: `任务已释放 by ${claimantId}` });
			return t;
		});
		await persisted;
		return ok(`任务 ${taskId} 已释放`, { taskId });
	}
	if (action === "queue") {
		const now = store.clock.now();
		const counts: Record<string, number> = {};
		for (const t of store.docView.tasks) counts[t.status] = (counts[t.status] ?? 0) + 1;
		const liveClaims = store.docView.tasks.filter((t) => liveClaim(t, now) && !TERMINAL_STATUSES.includes(t.status)).length;
		return ok(`队列概览: ${JSON.stringify(counts)}，有效领取 ${liveClaims}`, { counts, liveClaims });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 next/claim/release/queue）`);
}

/* ---------------- Delegate ---------------- */

export interface SubagentRunnerArgs {
	childTaskId: string;
	parentTaskId: string;
	goal: string;
	context: Record<string, unknown>;
	allowedTools?: string[];
	timeoutMs?: number;
	signal: AbortSignal;
}

export interface SubagentRunnerResult {
	status: "completed" | "failed";
	summary?: string;
	resultContext?: Record<string, unknown>;
	artifacts?: Array<{ name: string; path: string; kind?: "intermediate" | "final" }>;
	error?: string;
}

export type SubagentRunner = (args: SubagentRunnerArgs) => Promise<SubagentRunnerResult>;

export interface DelegateContext {
	runner?: SubagentRunner;
	defaultMaxDepth?: number;
}

function delegateGoalKey(goal: string): string {
	return goal.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 200);
}

export async function runDelegate(store: TaskStore, params: ToolParams, ctx: DelegateContext = {}, callerSignal?: AbortSignal): Promise<ToolOutcome> {
	const action = params.action;
	const where = "delegate";
	const maxDepthDefault = ctx.defaultMaxDepth ?? 5;
	if (action === "create") {
		const parentTaskId = reqId(params, "parentTaskId", where);
		const goal = reqString(params, "goal", where);
		const title = optString(params, "title") ?? goal.slice(0, 120);
		const subagentId = optString(params, "subagentId");
		const maxDepth = optInt(params, "maxDepth", maxDepthDefault, 0, 50, where);
		const contextKeys = optStringArray(params, "contextKeys", where);
		const timeoutMsRaw = optInt(params, "timeoutMs", -1, -1, 86_400_000, where);
		const { createTaskRecord: createRec } = await import("./state.ts");
		const { result, persisted } = store.transact(() => {
			const parent = store.requireTask(parentTaskId, where);
			if (TERMINAL_STATUSES.includes(parent.status)) {
				throw new TaskError("conflict", `${where}: 父任务已终结（${parent.status}），不可再委派`);
			}
			// 深度/恢复上限须沿委派链继承，否则子任务的子委派将绕过祖父的限额。
			const pl = parent.definition.resourceLimits;
			const inheritedLimits: Record<string, number> = {};
			if (pl?.maxDelegationDepth !== undefined) inheritedLimits.maxDelegationDepth = pl.maxDelegationDepth;
			if (pl?.maxRecoveries !== undefined) inheritedLimits.maxRecoveries = pl.maxRecoveries;
			const allowedDepth = Math.min(maxDepth, parent.definition.resourceLimits?.maxDelegationDepth ?? maxDepth);
			if (parent.depth + 1 > allowedDepth) {
				throw new TaskError("quota", `${where}: 委派深度超过上限 ${allowedDepth}（父深度 ${parent.depth}），拒绝无限委派`);
			}
			// 循环委派检测：祖先链中已有同目标同子 Agent 的委派 → 环。
			const goalKey = delegateGoalKey(goal);
			let cursor: TaskRecord | undefined = parent;
			while (cursor) {
				const marker = cursor.context["__delegate"] as { subagentId?: string; goalKey?: string } | undefined;
				if (marker && marker.goalKey === goalKey && (marker.subagentId ?? null) === (subagentId ?? null)) {
					throw new TaskError("cycle", `${where}: 检测到循环委派（祖先任务 ${cursor.taskId} 已向同一子 Agent 委派相同目标）`);
				}
				cursor = cursor.parentTaskId ? store.getTask(cursor.parentTaskId) : undefined;
			}
			const seedSource = contextKeys.length
				? Object.fromEntries(contextKeys.filter((k) => k in parent.context).map((k) => [k, parent.context[k]]))
				: parent.context;
			const seed = redactSecrets(seedSource).value;
			seed["__delegate"] = { subagentId: subagentId ?? null, goalKey, fromTaskId: parentTaskId };
			const child = createRec(store, {
				definition: {
					title,
					goal,
					version: 1,
					createdAt: store.clock.now(),
					updatedAt: store.clock.now(),
					...(Object.keys(inheritedLimits).length > 0 ? { resourceLimits: inheritedLimits } : {}),
				},
				parentTaskId,
				timeoutMs: timeoutMsRaw >= 0 ? timeoutMsRaw : undefined,
				contextSeed: seed,
			});
			emitLog(store, { taskId: child.taskId, type: "delegate.created", message: `已创建子任务委派（目标: ${goal.slice(0, 80)}）` });
			return child;
		});
		await persisted;
		return ok(`已创建子任务 ${result.taskId}（深度 ${result.depth}，父任务 ${parentTaskId}）`, {
			taskId: result.taskId,
			parentTaskId,
			status: result.status,
			depth: result.depth,
		});
	}
	if (action === "run") {
		const taskId = reqId(params, "taskId", where);
		const allowedTools = optStringArray(params, "allowedTools", where);
		const timeoutMsRaw = optInt(params, "timeoutMs", -1, -1, 86_400_000, where);
		if (!ctx.runner) {
			throw new TaskError(
				"unsupported",
				`${where}: 未配置子 Agent 执行器（subagentRunner）。当前 Framework 无现成子 Agent 机制，本工具只能创建/管理子任务记录，不能假装已执行——请由宿主注入 runner 后再 run`,
				{ recoverable: false },
			);
		}
		const runner = ctx.runner;
		const child = store.requireTask(taskId, where);
		if (!child.parentTaskId) throw new TaskError("invalid-params", `${where}: 任务 ${taskId} 不是委派子任务（无父任务）`);
		const parent = store.requireTask(child.parentTaskId, where);
		// 状态推进至 running（pending→ready→running）。
		{
			const { persisted } = store.transact(() => {
				if (child.status === "pending") transitionTask(store, taskId, "ready", { actor: "delegate", where, skipParentGuard: true });
				const cur = store.requireTask(taskId, where);
				if (cur.status === "ready") transitionTask(store, taskId, "running", { actor: "delegate", where, skipParentGuard: true });
				return cur;
			});
			await persisted;
		}
		const timeoutMs = timeoutMsRaw >= 0 ? timeoutMsRaw : child.timeoutMs;
		const signals: AbortSignal[] = [store.signalFor(taskId), store.signalFor(parent.taskId)];
		if (callerSignal) signals.push(callerSignal);
		if (timeoutMs !== undefined) signals.push(AbortSignal.timeout(timeoutMs));
		const signal = AbortSignal.any(signals);
		const startedAt = store.clock.now();
		let outcome: SubagentRunnerResult | null = null;
		let thrown: unknown = null;
		try {
			outcome = await runner({
				childTaskId: taskId,
				parentTaskId: parent.taskId,
				goal: child.definition.goal,
				context: redactSecrets(child.context).value,
				allowedTools: allowedTools.length ? allowedTools : undefined,
				timeoutMs,
				signal,
			});
		} catch (e) {
			thrown = e;
		}
		const durationMs = store.clock.now() - startedAt;
		const wasAborted = signal.aborted;
		const artifactNotes: string[] = [];
		const { persisted } = store.transact(() => {
			const cur = store.requireTask(taskId, where);
			const par = store.requireTask(parent.taskId, where);
			if (wasAborted && (store.signalFor(taskId).aborted || store.signalFor(parent.taskId).aborted)) {
				if (cur.status === "running") {
					try {
						transitionTask(store, taskId, "cancelled", { actor: "delegate", reason: "父任务取消或子任务被取消", skipParentGuard: true, where });
					} catch { /* 状态已变则忽略 */ }
				}
				emitLog(store, { taskId, type: "delegate.cancelled", level: "warn", message: "子任务因取消信号终止（底层可能尚未真正停止，以执行方确认报告为准）" });
				return { finalStatus: store.requireTask(taskId, where).status };
			}
			if (thrown || !outcome || outcome.status !== "completed") {
				const msg = thrown instanceof Error ? thrown.message : outcome?.error ?? "runner 返回失败";
				if (cur.status === "running") {
					try {
						transitionTask(store, taskId, "failed", { actor: "delegate", reason: msg.slice(0, 300), skipParentGuard: true, where });
					} catch { /* 忽略 */ }
				}
				cur.context["__delegateResult"] = { status: "failed", error: msg.slice(0, 500), durationMs };
				par.context["delegations"] = {
					...((par.context["delegations"] as Record<string, unknown>) ?? {}),
					[taskId]: { status: "failed", error: msg.slice(0, 200) },
				};
				emitLog(store, { taskId, type: "delegate.failed", level: "error", message: `子任务失败: ${msg.slice(0, 200)}`, durationMs });
				return { finalStatus: "failed" as const };
			}
			// 成功：合并结果上下文（脱敏后）。
			const cleaned = redactSecrets(outcome.resultContext ?? {});
			cur.context["result"] = { summary: outcome.summary ?? "", ...(cleaned.value as Record<string, unknown>) };
			if (cur.status === "running") {
				transitionTask(store, taskId, "completed", { actor: "delegate", reason: outcome.summary?.slice(0, 200), skipParentGuard: true, where });
			}
			par.context["delegations"] = {
				...((par.context["delegations"] as Record<string, unknown>) ?? {}),
				[taskId]: { status: "completed", summary: (outcome.summary ?? "").slice(0, 200), durationMs },
			};
			par.contextVersion++;
			par.updatedAt = store.clock.now();
			emitLog(store, { taskId, type: "delegate.completed", message: `子任务完成: ${(outcome.summary ?? "").slice(0, 120)}`, durationMs });
			return { finalStatus: "completed" as const };
		});
		await persisted;
		if (outcome?.status === "completed" && outcome.artifacts?.length) {
			for (const art of outcome.artifacts) {
				try {
					await registerArtifactInternal(store, { taskId, name: art.name, path: art.path, kind: art.kind, where });
				} catch (e) {
					artifactNotes.push(`${art.path}: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`);
				}
			}
		}
		const fin = store.requireTask(taskId, where);
		const okText = fin.status === "completed";
		return ok(
			`子任务 ${taskId} 执行结束: ${fin.status}${outcome?.summary ? ` — ${outcome.summary.slice(0, 200)}` : ""}${artifactNotes.length ? `（产物登记失败: ${artifactNotes.join("; ")}）` : ""}`,
			{ taskId, parentTaskId: parent.taskId, status: fin.status, durationMs, artifactNotes, success: okText },
		);
	}
	if (action === "status") {
		const taskId = reqId(params, "taskId", where);
		const t = store.requireTask(taskId, where);
		return ok(`任务 ${taskId} 状态: ${t.status}${t.parentTaskId ? `（父 ${t.parentTaskId}）` : ""}`, {
			taskId,
			status: t.status,
			parentTaskId: t.parentTaskId ?? null,
			depth: t.depth,
			delegateResult: t.context["__delegateResult"] ?? null,
		});
	}
	if (action === "cancel") {
		const taskId = reqId(params, "taskId", where);
		const { propagated } = requestCancel(store, taskId, { actor: "agent", where, reason: "delegate cancel" });
		void propagated;
		await store.transact(() => store.requireTask(taskId, where)).persisted;
		return ok(`已请求取消子任务 ${taskId}（信号已发出，待执行方确认）`, { taskId });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 create/run/status/cancel）`);
}
