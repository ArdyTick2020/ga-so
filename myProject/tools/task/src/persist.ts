/**
 * persist.ts — 持久化与恢复域：checkpoint / recovery / artifact。
 *
 * - checkpoint 是版本化状态快照谱系（晚于最近检查点的父指针），
 *   带 sha256 完整性自检；载荷落库前脱敏，文档不保存凭据。
 * - recovery 只做「决策与状态准备」（校验链 + 状态收敛 + 上下文恢复），
 *   实际重新执行仍由 Agent 完成（输出中如实标注），不对「已恢复执行」虚构表述。
 * - artifact 只管元数据与完整性（哈希/大小/引用校验）；文件内容读写复用
 *   既有 read/write 工具，引用路径限工作区内（param 名 `path` 借沙箱校验）。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import {
	TaskError,
	TERMINAL_STATUSES,
	type CheckpointRecord,
	type ToolOutcome,
	type ToolParams,
} from "../abc.ts";
import type { TaskStore } from "./store.ts";
import { sha256Hex } from "./store.ts";
import { emitLog, resolveInsideRoot, transitionTask } from "./state.ts";
import { optBool, optInt, optString, paginate, redactSecrets, reqId, reqString, stableStringify } from "./util.ts";
import { ok } from "../abc.ts";

/* ---------------- 依赖就绪（schedule/recovery 共享） ---------------- */

export interface Readiness {
	ready: boolean;
	reasons: Array<{ taskId: string; status: string; satisfied: boolean; note: string }>;
}

/** 依赖满足 ⟺ 全部前置任务 completed；前置 failed/cancelled → 永久阻塞并明示。 */
export function evaluateReadiness(store: TaskStore, taskId: string, where = "dependency"): Readiness {
	store.requireTask(taskId, where);
	const preds = store.docView.dependencies.filter((e) => e.taskId === taskId);
	const reasons: Readiness["reasons"] = [];
	let ready = true;
	for (const edge of preds) {
		const pred = store.getTask(edge.dependsOnTaskId);
		if (!pred) {
			ready = false;
			reasons.push({ taskId: edge.dependsOnTaskId, status: "missing", satisfied: false, note: "前置任务不存在（已被删除或从未创建）" });
			continue;
		}
		const satisfied = pred.status === "completed";
		if (!satisfied) ready = false;
		const note = satisfied ? "已完成" : pred.status === "failed" ? "前置任务失败，依赖永久不满足" : pred.status === "cancelled" ? "前置任务已取消，依赖永久不满足" : `前置任务待完成（${pred.status}）`;
		reasons.push({ taskId: pred.taskId, status: pred.status, satisfied, note });
	}
	return { ready, reasons };
}

/* ---------------- Checkpoint ---------------- */

function checkpointIntegrity(rec: Omit<CheckpointRecord, "integrity">): string {
	return sha256Hex(stableStringify({
		checkpointId: rec.checkpointId,
		taskId: rec.taskId,
		parentCheckpointId: rec.parentCheckpointId,
		schemaVersion: rec.schemaVersion,
		createdAt: rec.createdAt,
		payload: rec.payload,
		label: rec.label,
	}));
}

function verifyCheckpoint(rec: CheckpointRecord): boolean {
	return checkpointIntegrity(rec) === rec.integrity;
}

function checkpointView(rec: CheckpointRecord) {
	return {
		checkpointId: rec.checkpointId,
		taskId: rec.taskId,
		parentCheckpointId: rec.parentCheckpointId,
		schemaVersion: rec.schemaVersion,
		label: rec.label,
		createdAt: rec.createdAt,
		completedSteps: rec.payload.completedSteps,
		pendingSteps: rec.payload.pendingSteps,
		payloadStatus: rec.payload.status,
	};
}

export async function runCheckpoint(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "checkpoint";
	if (action === "create") {
		const taskId = reqId(params, "taskId", where);
		const label = optString(params, "label");
		const { result, persisted } = store.transact(() => {
			const t = store.requireTask(taskId, where);
			const cleaned = redactSecrets(t.context);
			const todos = store.todosOf(taskId);
			const completedSteps = todos.filter((x) => x.status === "completed").map((x) => x.title);
			const pendingSteps = todos.filter((x) => x.status !== "completed" && x.status !== "cancelled").map((x) => x.title);
			const latest = [...store.docView.checkpoints.filter((c) => c.taskId === taskId)].sort((a, b) => b.createdAt - a.createdAt)[0];
			const rec: CheckpointRecord = {
				checkpointId: store.idGen.newId("ckpt"),
				taskId,
				parentCheckpointId: latest?.checkpointId,
				schemaVersion: 1,
				label,
				createdAt: store.clock.now(),
				payload: {
					status: t.status,
					context: cleaned.value,
					todos: todos.map((x) => ({ todoId: x.todoId, status: x.status })),
					progressOverride: t.progressOverride ?? null,
					completedSteps,
					pendingSteps,
				},
				integrity: "",
			};
			rec.integrity = checkpointIntegrity(rec);
			store.docView.checkpoints.push(rec);
			emitLog(store, {
				taskId,
				type: "checkpoint.created",
				message: `已创建检查点 ${rec.checkpointId}${label ? `（${label}）` : ""}${cleaned.redactions ? `，上下文脱敏 ${cleaned.redactions} 处` : ""}`,
			});
			return { rec, redactions: cleaned.redactions };
		});
		await persisted;
		return ok(`已为任务 ${taskId} 创建检查点 ${result.rec.checkpointId}`, { checkpoint: checkpointView(result.rec), redactions: result.redactions });
	}
	if (action === "get") {
		const checkpointId = optString(params, "checkpointId");
		const taskId = optString(params, "taskId");
		if (!checkpointId && !taskId) throw new TaskError("invalid-params", `${where}: 须提供 checkpointId 或 taskId（取最新）`);
		let rec: CheckpointRecord | undefined;
		if (checkpointId) {
			rec = store.docView.checkpoints.find((c) => c.checkpointId === checkpointId);
			if (!rec) throw new TaskError("not-found", `${where}: 检查点不存在: ${checkpointId}`);
		} else {
			rec = [...store.docView.checkpoints.filter((c) => c.taskId === taskId)].sort((a, b) => b.createdAt - a.createdAt)[0];
			if (!rec) throw new TaskError("not-found", `${where}: 任务 ${taskId} 无检查点`);
		}
		if (!verifyCheckpoint(rec)) {
			throw new TaskError("store-corrupt", `${where}: 检查点 ${rec.checkpointId} 完整性校验失败（数据损坏或被篡改）`, { recoverable: false });
		}
		return ok(`检查点 ${rec.checkpointId}（任务 ${rec.taskId}）`, { checkpoint: checkpointView(rec), payload: rec.payload });
	}
	if (action === "list") {
		const taskId = reqId(params, "taskId", where);
		store.requireTask(taskId, where);
		const offset = optInt(params, "offset", 0, 0, 1_000_000, where);
		const limit = optInt(params, "limit", 50, 1, 500, where);
		const all = store.docView.checkpoints.filter((c) => c.taskId === taskId).sort((a, b) => a.createdAt - b.createdAt);
		const page = paginate(all, offset, limit);
		return ok(`任务 ${taskId} 共 ${page.total} 个检查点`, { items: page.items.map(checkpointView), total: page.total, nextOffset: page.nextOffset });
	}
	if (action === "verify") {
		const checkpointId = reqId(params, "checkpointId", where);
		const rec = store.docView.checkpoints.find((c) => c.checkpointId === checkpointId);
		if (!rec) throw new TaskError("not-found", `${where}: 检查点不存在: ${checkpointId}`);
		const valid = verifyCheckpoint(rec);
		return ok(valid ? `检查点 ${checkpointId} 完整性 OK` : `检查点 ${checkpointId} 完整性失败（损坏）`, { checkpointId, valid }, );
	}
	if (action === "remove") {
		const checkpointId = reqId(params, "checkpointId", where);
		const { persisted } = store.transact(() => {
			const idx = store.docView.checkpoints.findIndex((c) => c.checkpointId === checkpointId);
			if (idx < 0) throw new TaskError("not-found", `${where}: 检查点不存在: ${checkpointId}`);
			const [removed] = store.docView.checkpoints.splice(idx, 1);
			emitLog(store, { taskId: removed!.taskId, type: "checkpoint.removed", message: `已删除检查点 ${checkpointId}` });
			return removed!;
		});
		await persisted;
		return ok(`已删除检查点 ${checkpointId}`, { checkpointId });
	}
	if (action === "prune") {
		const taskId = reqId(params, "taskId", where);
		const keepLatest = optInt(params, "keepLatest", 5, 1, 1000, where);
		const { result, persisted } = store.transact(() => {
			const mine = store.docView.checkpoints.filter((c) => c.taskId === taskId).sort((a, b) => b.createdAt - a.createdAt);
			const drop = new Set(mine.slice(keepLatest).map((c) => c.checkpointId));
			store.docView.checkpoints = store.docView.checkpoints.filter((c) => !drop.has(c.checkpointId));
			if (drop.size) emitLog(store, { taskId, type: "checkpoint.pruned", message: `清理检查点 ${drop.size} 个（保留最新 ${keepLatest}）` });
			return drop.size;
		});
		await persisted;
		return ok(`任务 ${taskId} 已清理 ${result} 个旧检查点（保留最新 ${keepLatest}）`, { removed: result });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 create/get/list/verify/remove/prune）`);
}

/* ---------------- Recovery ---------------- */

interface RecoveryChecks {
	canRecover: boolean;
	blockers: string[];
	warnings: string[];
	checkpoint: CheckpointRecord | null;
	checkpointCorrupt: boolean;
	readiness: Readiness;
	pendingApprovals: string[];
	unknownIdempotency: string[];
}

function evaluateRecovery(store: TaskStore, taskId: string, opts: { requireApprovalId?: string; where: string }): RecoveryChecks {
	const t = store.requireTask(taskId, opts.where);
	const blockers: string[] = [];
	const warnings: string[] = [];
	const readiness = evaluateReadiness(store, taskId, opts.where);
	if (!readiness.ready) {
		blockers.push(`依赖未满足: ${readiness.reasons.filter((r) => !r.satisfied).map((r) => `${r.taskId}(${r.status})`).join(", ")}`);
	}
	if (t.cancel?.state === "cancelled" || t.cancel?.state === "requested" || t.cancel?.state === "cancelling") {
		blockers.push(`任务存在${t.cancel.state === "cancelled" ? "已确认的取消" : "进行中的取消请求"}（${t.cancel.state}），不可恢复`);
	}
	const maxRecoveries = t.definition.resourceLimits?.maxRecoveries ?? 3;
	if (t.recoveryCount >= maxRecoveries) {
		blockers.push(`已达最大恢复次数 ${maxRecoveries}（当前 ${t.recoveryCount}）`);
	}
	const mine = store.docView.checkpoints.filter((c) => c.taskId === taskId).sort((a, b) => b.createdAt - a.createdAt);
	let checkpoint: CheckpointRecord | null = null;
	let checkpointCorrupt = false;
	for (const c of mine) {
		if (verifyCheckpoint(c)) {
			checkpoint = c;
			break;
		}
		checkpointCorrupt = true;
	}
	if (!checkpoint) {
		if (checkpointCorrupt) blockers.push("最近检查点全部完整性校验失败（损坏），无可用检查点");
		else warnings.push("无可用检查点：恢复将不还原上下文/步骤状态（须显式 allowNoCheckpoint）");
	}
	if (opts.requireApprovalId) {
		const ap = store.docView.approvals.find((a) => a.approvalId === opts.requireApprovalId);
		if (!ap) blockers.push(`要求的审批不存在: ${opts.requireApprovalId}`);
		else if (ap.status !== "approved") blockers.push(`要求的审批状态为 ${ap.status}，非 approved`);
		else if (ap.expiresAt !== undefined && ap.expiresAt <= store.clock.now()) blockers.push("要求的审批已过期");
	}
	const pendingApprovals = store.docView.approvals
		.filter((a) => a.taskId === taskId && a.status === "pending")
		.map((a) => a.approvalId);
	for (const id of pendingApprovals) {
		const ap = store.docView.approvals.find((a) => a.approvalId === id)!;
		if (ap.expiresAt !== undefined && ap.expiresAt <= store.clock.now()) {
			blockers.push(`关联审批 ${id} 已过期未决`);
		}
	}
	const unknownIdempotency = store.docView.idempotency
		.filter((r) => r.status === "unknown")
		.map((r) => r.key);
	if (unknownIdempotency.length) {
		warnings.push(`存在 ${unknownIdempotency.length} 条结果未知的幂等记录，恢复时不得重复执行对应操作（须先人工裁定）: ${unknownIdempotency.slice(0, 3).join(", ")}`);
	}
	if (t.status === "completed" || t.status === "cancelled") {
		blockers.push(`任务已 ${t.status}（终态），不可恢复`);
	}
	return { canRecover: blockers.length === 0, blockers, warnings, checkpoint, checkpointCorrupt, readiness, pendingApprovals, unknownIdempotency };
}

export async function runRecovery(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "recovery";
	if (action === "candidates") {
		const all = store.docView.tasks.filter((t) => t.status === "suspended" || t.status === "failed");
		const items = all.map((t) => ({
			taskId: t.taskId,
			title: t.definition.title,
			status: t.status,
			recoveryCount: t.recoveryCount,
			lastReason: t.statusHistory[t.statusHistory.length - 1]?.reason,
			hasCheckpoint: store.docView.checkpoints.some((c) => c.taskId === t.taskId),
		}));
		return ok(`共 ${items.length} 个可恢复候选（suspended/failed）`, { items });
	}
	if (action === "plan") {
		const taskId = reqId(params, "taskId", where);
		const requireApprovalId = optString(params, "requireApprovalId");
		store.requireTask(taskId, where);
		const checks = evaluateRecovery(store, taskId, { requireApprovalId, where });
		return ok(
			checks.canRecover ? `任务 ${taskId} 可恢复（检查点 ${checks.checkpoint?.checkpointId ?? "无"}）` : `任务 ${taskId} 不可恢复: ${checks.blockers.join("；")}`,
			{
				taskId,
				canRecover: checks.canRecover,
				blockers: checks.blockers,
				warnings: checks.warnings,
				checkpointId: checks.checkpoint?.checkpointId ?? null,
				completedStepsToSkip: checks.checkpoint?.payload.completedSteps ?? [],
				pendingSteps: checks.checkpoint?.payload.pendingSteps ?? [],
				dependenciesReady: checks.readiness.ready,
			},
		);
	}
	if (action === "execute") {
		const taskId = reqId(params, "taskId", where);
		const requireApprovalId = optString(params, "requireApprovalId");
		const allowNoCheckpoint = optBool(params, "allowNoCheckpoint", false);
		const { result, persisted } = store.transact(() => {
			const checks = evaluateRecovery(store, taskId, { requireApprovalId, where });
			const blockers = [...checks.blockers];
			if (!checks.checkpoint && !allowNoCheckpoint) {
				blockers.push("无可用检查点且未允许 allowNoCheckpoint");
			}
			if (blockers.length) {
				throw new TaskError("blocked", `${where}: 恢复被阻断: ${blockers.join("；")}`, { recoverable: false });
			}
			const t = store.requireTask(taskId, where);
			const from = t.status;
			if (checks.checkpoint) {
				const p = checks.checkpoint.payload;
				const cleaned = redactSecrets(p.context);
				t.context = cleaned.value;
				t.contextVersion++;
				for (const saved of p.todos) {
					const live = store.getTodo(saved.todoId);
					if (live) live.status = saved.status;
				}
				if (p.progressOverride !== undefined) t.progressOverride = p.progressOverride;
			}
			// failed → pending 只能走恢复内部通道；suspended → pending 合法直达。
			transitionTask(store, taskId, "pending", {
				actor: "recovery",
				reason: `执行恢复（序号 ${t.recoveryCount + 1}，自 ${from}）`,
				allowTerminalExit: true,
				skipParentGuard: true,
				where,
			});
			t.recoveryCount++;
			t.cancel = undefined;
			t.updatedAt = store.clock.now();
			emitLog(store, {
				taskId,
				type: "recovery.executed",
				message: `已恢复任务至 pending（检查点 ${checks.checkpoint?.checkpointId ?? "无"}，warnings: ${checks.warnings.join("; ") || "无"}）`,
			});
			return { task: store.requireTask(taskId, where), checks };
		});
		await persisted;
		return ok(
			`任务 ${taskId} 已恢复至 pending（已完成步骤将跳过：${result.checks.checkpoint?.payload.completedSteps.length ?? 0} 项）`,
			{
				taskId,
				status: result.task.status,
				recoveryCount: result.task.recoveryCount,
				checkpointId: result.checks.checkpoint?.checkpointId ?? null,
				completedStepsToSkip: result.checks.checkpoint?.payload.completedSteps ?? [],
				pendingSteps: result.checks.checkpoint?.payload.pendingSteps ?? [],
				warnings: result.checks.warnings,
				note: "恢复仅准备状态；实际继续执行由 Agent 完成",
			},
		);
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 candidates/plan/execute）`);
}

/* ---------------- Artifact ---------------- */

const MIME_BY_EXT: Record<string, string> = {
	".md": "text/markdown",
	".txt": "text/plain",
	".log": "text/plain",
	".json": "application/json",
	".html": "text/html",
	".htm": "text/html",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".svg": "image/svg+xml",
	".pdf": "application/pdf",
	".zip": "application/zip",
	".ts": "text/typescript",
	".js": "text/javascript",
	".csv": "text/csv",
};

const MAX_HASH_BYTES = 256 * 1024 * 1024;

async function hashFile(absPath: string): Promise<{ sha256: string; sizeBytes: number }> {
	const st = await fs.promises.stat(absPath);
	if (st.size > MAX_HASH_BYTES) {
		throw new TaskError("quota", `artifact: 文件过大（${st.size} 字节），超过哈希上限 ${MAX_HASH_BYTES}`);
	}
	const hash = createHash("sha256");
	const fh = await fs.promises.open(absPath, "r");
	try {
		for await (const chunk of fh.createReadStream()) {
			hash.update(chunk as Buffer);
		}
	} finally {
		await fh.close();
	}
	return { sha256: hash.digest("hex"), sizeBytes: st.size };
}

/** 内部注册入口（delegate 结果回传等使用）：文件须存在工作区内，内容经流式哈希。 */
export async function registerArtifactInternal(
	store: TaskStore,
	args: { taskId: string; name: string; path: string; kind?: "intermediate" | "final"; stepId?: string; description?: string; where: string },
): Promise<{ artifactId: string; version: number; sha256: string }> {
	if (!store.workspaceRoot) {
		throw new TaskError("permission", `${args.where}: 未配置 workspaceRoot，拒绝登记文件型产物`);
	}
	let abs = resolveInsideRoot(store.workspaceRoot, args.path);
	// 真实路径复核：工作区内软链指向区外时拒绝（同 sandbox.assertInside 的加固口径）。
	try {
		const realRoot = fs.realpathSync(store.workspaceRoot);
		const realTarget = fs.realpathSync(abs);
		const relCheck = path.relative(realRoot, realTarget);
		if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
			throw new TaskError("permission", `${args.where}: 文件真实路径超出工作区范围（软链逃逸）: ${args.path}`);
		}
		abs = realTarget;
	} catch (e) {
		if (e instanceof TaskError) throw e;
		// 文件不存在走下方 hashFile 的 not-found 路径
	}
	let hashed: { sha256: string; sizeBytes: number };
	try {
		hashed = await hashFile(abs);
	} catch (e) {
		if (e instanceof TaskError) throw e;
		throw new TaskError("not-found", `${args.where}: 产物文件不存在或不可读: ${args.path}`, { recoverable: true });
	}
	const rel = path.relative(store.workspaceRoot, abs);
	const mime = MIME_BY_EXT[path.extname(abs).toLowerCase()] ?? "application/octet-stream";
	const { result, persisted } = store.transact(() => {
		store.requireTask(args.taskId, args.where);
		const now = store.clock.now();
		const existing = store.docView.artifacts.find((a) => a.taskId === args.taskId && a.path === rel);
		if (existing) {
			existing.name = args.name;
			existing.kind = args.kind ?? existing.kind;
			existing.description = args.description ?? existing.description;
			existing.mime = mime;
			existing.sizeBytes = hashed.sizeBytes;
			existing.sha256 = hashed.sha256;
			existing.version++;
			existing.updatedAt = now;
			emitLog(store, { taskId: args.taskId, type: "artifact.updated", message: `产物内容已更新: ${args.name}（v${existing.version}）` });
			return { artifactId: existing.artifactId, version: existing.version, sha256: existing.sha256 };
		}
		const rec = {
			artifactId: store.idGen.newId("artifact"),
			taskId: args.taskId,
			stepId: args.stepId,
			name: args.name,
			kind: args.kind ?? "final",
			mime,
			path: rel,
			sizeBytes: hashed.sizeBytes,
			sha256: hashed.sha256,
			version: 1,
			description: args.description,
			createdAt: now,
			updatedAt: now,
		};
		store.docView.artifacts.push(rec);
		emitLog(store, { taskId: args.taskId, type: "artifact.registered", message: `登记产物: ${args.name} (${rel}, ${hashed.sizeBytes}B)` });
		return { artifactId: rec.artifactId, version: rec.version, sha256: rec.sha256 };
	});
	await persisted;
	return result;
}

export async function runArtifact(store: TaskStore, params: ToolParams): Promise<ToolOutcome> {
	const action = params.action;
	const where = "artifact";
	if (action === "register") {
		const taskId = reqId(params, "taskId", where);
		const name = reqString(params, "name", where);
		const filePath = reqString(params, "path", where);
		const kind = (optString(params, "kind") ?? "final") as "intermediate" | "final";
		if (kind !== "intermediate" && kind !== "final") throw new TaskError("invalid-params", `${where}: kind 仅支持 intermediate/final`);
		const r = await registerArtifactInternal(store, {
			taskId,
			name,
			path: filePath,
			kind,
			stepId: optString(params, "stepId"),
			description: optString(params, "description"),
			where,
		});
		return ok(`已登记产物 ${r.artifactId}（v${r.version}）`, r);
	}
	if (action === "get") {
		const artifactId = reqId(params, "artifactId", where);
		const rec = store.docView.artifacts.find((a) => a.artifactId === artifactId);
		if (!rec) throw new TaskError("not-found", `${where}: 产物不存在: ${artifactId}`);
		return ok(`产物 ${artifactId}: ${rec.name}（${rec.path}）`, { artifact: rec });
	}
	if (action === "list") {
		const taskId = reqId(params, "taskId", where);
		store.requireTask(taskId, where);
		const kind = optString(params, "kind");
		const offset = optInt(params, "offset", 0, 0, 1_000_000, where);
		const limit = optInt(params, "limit", 50, 1, 500, where);
		let all = store.docView.artifacts.filter((a) => a.taskId === taskId);
		if (kind) all = all.filter((a) => a.kind === kind);
		const page = paginate(all, offset, limit);
		return ok(`任务 ${taskId} 共 ${page.total} 个产物`, { items: page.items, total: page.total, nextOffset: page.nextOffset });
	}
	if (action === "update") {
		const artifactId = reqId(params, "artifactId", where);
		const name = optString(params, "name");
		const description = optString(params, "description");
		const kind = optString(params, "kind");
		const { persisted } = store.transact(() => {
			const rec = store.docView.artifacts.find((a) => a.artifactId === artifactId);
			if (!rec) throw new TaskError("not-found", `${where}: 产物不存在: ${artifactId}`);
			if (name !== undefined) rec.name = name;
			if (description !== undefined) rec.description = description;
			if (kind !== undefined) {
				if (kind !== "intermediate" && kind !== "final") throw new TaskError("invalid-params", `${where}: kind 非法`);
				rec.kind = kind;
			}
			rec.updatedAt = store.clock.now();
			emitLog(store, { taskId: rec.taskId, type: "artifact.updated", message: `更新产物元数据: ${rec.name}` });
			return rec;
		});
		await persisted;
		return ok(`已更新产物 ${artifactId} 元数据`, { artifactId });
	}
	if (action === "verify") {
		const artifactId = reqId(params, "artifactId", where);
		const rec = store.docView.artifacts.find((a) => a.artifactId === artifactId);
		if (!rec) throw new TaskError("not-found", `${where}: 产物不存在: ${artifactId}`);
		if (!store.workspaceRoot) throw new TaskError("permission", `${where}: 未配置 workspaceRoot，无法校验`);
		const abs = resolveInsideRoot(store.workspaceRoot, rec.path);
		if (!fs.existsSync(abs)) {
			return ok(`产物引用失效: 文件不存在 ${rec.path}`, { artifactId, valid: false, exists: false });
		}
		const hashed = await hashFile(abs);
		const valid = hashed.sha256 === rec.sha256 && hashed.sizeBytes === rec.sizeBytes;
		return ok(valid ? `产物 ${artifactId} 完整性 OK` : `产物 ${artifactId} 哈希不匹配（文件已被改动或替换）`, { artifactId, valid, exists: true });
	}
	if (action === "remove") {
		const artifactId = reqId(params, "artifactId", where);
		const deleteFile = optBool(params, "deleteFile", false);
		const rec = store.docView.artifacts.find((a) => a.artifactId === artifactId);
		if (!rec) throw new TaskError("not-found", `${where}: 产物不存在: ${artifactId}`);
		let fileDeleted = false;
		if (deleteFile) {
			if (!store.workspaceRoot) throw new TaskError("permission", `${where}: 未配置 workspaceRoot，拒绝删除文件`);
			const abs = resolveInsideRoot(store.workspaceRoot, rec.path);
			await fs.promises.rm(abs, { force: true });
			fileDeleted = true;
		}
		const { persisted } = store.transact(() => {
			store.docView.artifacts = store.docView.artifacts.filter((a) => a.artifactId !== artifactId);
			emitLog(store, { taskId: rec.taskId, type: "artifact.removed", message: `移除产物记录: ${rec.name}${fileDeleted ? "（文件已删除）" : "（仅删记录，文件保留）"}` });
		});
		await persisted;
		return ok(`已移除产物 ${artifactId}${fileDeleted ? "（文件已删除）" : ""}`, { artifactId, fileDeleted });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 register/get/list/update/verify/remove）`);
}
