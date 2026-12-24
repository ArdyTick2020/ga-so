/**
 * interact.ts — 人机协作域：ask（获取信息）与 approval（获取授权）。
 *
 * 可信通道设计（propmt-5 §5.2/§5.19 的核心安全要求，本文件最关键的机制）：
 *  - Agent 工具面只有 create/wait/cancel/query/consume（approval）；
 *    回答（ask）与裁决（approval decide）**没有 Agent 入口**；
 *  - 回答与裁决经宿主侧函数 submitUserAnswer / decideApproval 写入，
 *    它们只供宿主 UI/编排层在真实用户交互后调用（在进程内即特权通道）；
 *  - 工具参数校验显式拒绝 answers/decision 类字段混入 Agent 调用，
 *    使「Agent 伪造回答/自批」在接口层即不可能，而非仅靠提示词。
 * 测试中以宿主函数模拟用户通道，并以 Agent 面参数伪造用例锁定该边界。
 *
 * 等待语义：wait 是长轮询（默认 30s、上限 55s，受 wrapTool 60s 约束）；
 * 等待窗口耗尽不等于记录超时——返回仍 pending 的快照，Agent 可续等或改道。
 * 记录本身的到期由 expiresAt 决定（ask→timed_out，approval→expired）。
 */

import {
	TaskError,
	fingerprintOf,
	type AskAnswer,
	type AskQuestion,
	type ToolOutcome,
	type ToolParams,
} from "../abc.ts";
import type { TaskStore } from "./store.ts";
import { emitLog } from "./state.ts";
import { optInt, optString, redactText, reqId, reqString } from "./util.ts";
import { ok } from "../abc.ts";

const WAIT_MAX_MS = 55_000;

function waitWindow(params: ToolParams, where: string): number {
	return optInt(params, "timeoutMs", 30_000, 100, WAIT_MAX_MS, where);
}

/** 拒绝 Agent 面混入可信通道字段（防止伪造回答/自批的接口层闸门） */
function rejectForgedFields(params: ToolParams, where: string): void {
	for (const key of ["answers", "answer", "decision", "approved", "decide", "decidedBy", "answeredBy"]) {
		if (key in params) {
			throw new TaskError(
				"permission",
				`${where}: 参数 ${key} 属于用户可信通道，Agent 不得提交回答或审批决定（接口层拒绝，非提示词约束）`,
				{ needsUser: true },
			);
		}
	}
}

/* ---------------- Ask ---------------- */

function readQuestions(raw: unknown, where: string): AskQuestion[] {
	if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) {
		throw new TaskError("invalid-params", `${where}: questions 须为 1..20 的数组`);
	}
	const out: AskQuestion[] = [];
	const seen = new Set<string>();
	raw.forEach((item, i) => {
		if (!item || typeof item !== "object" || Array.isArray(item)) {
			throw new TaskError("invalid-params", `${where}: questions[${i}] 须为对象`);
		}
		const r = item as Record<string, unknown>;
		const id = typeof r.id === "string" && r.id ? r.id : `q${i + 1}`;
		if (seen.has(id)) throw new TaskError("invalid-params", `${where}: 问题 id 重复: ${id}`);
		seen.add(id);
		const text = typeof r.text === "string" ? r.text.trim() : "";
		if (!text) throw new TaskError("invalid-params", `${where}: questions[${i}].text 必填`);
		const kind = (typeof r.kind === "string" ? r.kind : "single") as AskQuestion["kind"];
		if (kind !== "single" && kind !== "multi" && kind !== "text") {
			throw new TaskError("invalid-params", `${where}: questions[${i}].kind 非法（single/multi/text）`);
		}
		let options: AskQuestion["options"];
		if (kind !== "text") {
			const rawOpts = r.options;
			if (!Array.isArray(rawOpts) || rawOpts.length === 0 || rawOpts.length > 20) {
				throw new TaskError("invalid-params", `${where}: questions[${i}] 选择型问题须提供 1..20 个 options`);
			}
			options = rawOpts.map((o, j) => {
				if (!o || typeof o !== "object") throw new TaskError("invalid-params", `${where}: questions[${i}].options[${j}] 须为对象`);
				const or = o as Record<string, unknown>;
				const oid = typeof or.id === "string" && or.id ? or.id : `opt${j + 1}`;
				const label = typeof or.label === "string" && or.label ? or.label : oid;
				return { id: oid, label };
			});
			const oids = options.map((o) => o.id);
			if (new Set(oids).size !== oids.length) throw new TaskError("invalid-params", `${where}: questions[${i}] options id 重复`);
		}
		const required = r.required !== false;
		let defaultValue: AskQuestion["defaultValue"];
		if (r.defaultValue !== undefined) {
			if (kind === "multi") {
				if (!Array.isArray(r.defaultValue) || !r.defaultValue.every((x) => typeof x === "string")) {
					throw new TaskError("invalid-params", `${where}: questions[${i}].defaultValue（multi）须为字符串数组`);
				}
				defaultValue = r.defaultValue as string[];
			} else {
				if (typeof r.defaultValue !== "string") throw new TaskError("invalid-params", `${where}: questions[${i}].defaultValue 须为字符串`);
				defaultValue = r.defaultValue;
			}
		}
		out.push({
			id,
			text,
			description: typeof r.description === "string" ? r.description : undefined,
			kind,
			options,
			required,
			defaultValue,
		});
	});
	return out;
}

export async function runAsk(store: TaskStore, params: ToolParams, signal?: AbortSignal): Promise<ToolOutcome> {
	const action = params.action;
	const where = "ask";
	rejectForgedFields(params, where);
	if (action === "create") {
		const taskId = optString(params, "taskId");
		const questions = readQuestions(params.questions, where);
		const timeoutMs = params.timeoutMs !== undefined ? optInt(params, "timeoutMs", 0, 1000, 86_400_000, where) : undefined;
		const { result, persisted } = store.transact(() => {
			if (taskId) store.requireTask(taskId, where);
			const now = store.clock.now();
			const rec = {
				askId: store.idGen.newId("ask"),
				taskId,
				questions,
				status: "pending" as const,
				createdAt: now,
				expiresAt: timeoutMs !== undefined ? now + timeoutMs : undefined,
			};
			store.docView.asks.push(rec);
			emitLog(store, { taskId, type: "ask.created", message: `已创建询问 ${rec.askId}（${questions.length} 个问题）` });
			return rec;
		});
		await persisted;
		return ok(`已创建询问 ${result.askId}，等待用户回答（状态 pending；wait 将长轮询）`, {
			askId: result.askId,
			status: result.status,
			questions: result.questions,
			expiresAt: result.expiresAt ?? null,
			note: "回答只能经宿主可信通道 submitUserAnswer 提交，Agent 无提交入口",
		});
	}
	if (action === "wait") {
		const askId = reqId(params, "askId", where);
		const windowMs = waitWindow(params, where);
		const snapshot = () => {
			const rec = store.findAsk(askId);
			if (!rec) throw new TaskError("not-found", `${where}: 询问不存在: ${askId}`);
			// 到期惰性判定（重启扫描之外，运行时跨界时在此收敛）。
			if (rec.status === "pending" && rec.expiresAt !== undefined && rec.expiresAt <= store.clock.now()) {
				rec.status = "timed_out";
			}
			return rec;
		};
		const decided = await store.waitFor(
			() => {
				const rec = snapshot();
				return rec.status !== "pending" ? rec : undefined;
			},
			{ signal, timeoutMs: windowMs, what: `${where} wait(${askId})` },
		).catch((e) => {
			if (e instanceof TaskError && e.kind === "timeout") return snapshot();
			throw e;
		});
		const rec = decided;
		return ok(
			rec.status === "answered"
				? `询问 ${askId} 已获用户回答`
				: rec.status === "pending"
					? `询问 ${askId} 仍在等待（已达单次等待窗口，可再次 wait 续等）`
					: `询问 ${askId} 结束: ${rec.status}`,
			{ askId, status: rec.status, answers: rec.answers ?? null, expiresAt: rec.expiresAt ?? null },
		);
	}
	if (action === "cancel") {
		const askId = reqId(params, "askId", where);
		const reason = optString(params, "reason");
		const { persisted } = store.transact(() => {
			const rec = store.findAsk(askId);
			if (!rec) throw new TaskError("not-found", `${where}: 询问不存在: ${askId}`);
			if (rec.status !== "pending") throw new TaskError("conflict", `${where}: 询问已结束（${rec.status}），不可取消`);
			rec.status = "cancelled";
			rec.cancelReason = reason;
			emitLog(store, { taskId: rec.taskId, type: "ask.cancelled", level: "warn", message: `询问 ${askId} 已取消${reason ? `：${reason}` : ""}` });
			return rec;
		});
		await persisted;
		return ok(`询问 ${askId} 已取消`, { askId });
	}
	if (action === "get") {
		const askId = reqId(params, "askId", where);
		let rec = store.findAsk(askId);
		if (!rec) throw new TaskError("not-found", `${where}: 询问不存在: ${askId}`);
		if (rec.status === "pending" && rec.expiresAt !== undefined && rec.expiresAt <= store.clock.now()) {
			// 惰性到期：与 wait 的快照判定同口径，get 也收敛 timed_out。
			const { persisted } = store.transact(() => {
				const r = store.findAsk(askId)!;
				if (r.status === "pending" && r.expiresAt !== undefined && r.expiresAt <= store.clock.now()) r.status = "timed_out";
				return r;
			});
			await persisted;
			rec = store.findAsk(askId)!;
		}
		return ok(`询问 ${askId}: ${rec.status}`, { ask: rec });
	}
	if (action === "list") {
		const taskId = optString(params, "taskId");
		const status = optString(params, "status");
		let all = store.docView.asks;
		if (taskId) all = all.filter((a) => a.taskId === taskId);
		if (status) all = all.filter((a) => a.status === status);
		return ok(`共 ${all.length} 个询问`, { items: all.slice(-50).map((a) => ({ askId: a.askId, taskId: a.taskId, status: a.status, createdAt: a.createdAt })) });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 create/wait/cancel/get/list）`);
}

/**
 * 【宿主可信通道】提交用户回答。只供宿主 UI/编排在真实用户交互后调用；
 * Agent 工具面没有等价入口（见文件头注释）。
 */
export function submitUserAnswer(
	store: TaskStore,
	args: { askId: string; answers: Array<{ questionId: string; values: string[] }> },
): { askId: string; status: string } {
	// 惰性到期先独立收敛（须落盘；否则“先改后抛”的残留变更可能不持久化）
	const askRec = store.findAsk(args.askId);
	if (!askRec) throw new TaskError("not-found", `ask(用户通道): 询问不存在: ${args.askId}`);
	if (askRec.status === "pending" && askRec.expiresAt !== undefined && askRec.expiresAt <= store.clock.now()) {
		const exp = store.transact(() => {
			const r = store.findAsk(args.askId)!;
			if (r.status === "pending" && r.expiresAt !== undefined && r.expiresAt <= store.clock.now()) r.status = "timed_out";
			return r;
		});
		void exp.persisted;
		throw new TaskError("expired", `ask(用户通道): 询问 ${args.askId} 已超时，回答不予接受`, { recoverable: true });
	}
	const { result, persisted } = store.transact(() => {
		const rec = store.findAsk(args.askId);
		if (!rec) throw new TaskError("not-found", `ask(用户通道): 询问不存在: ${args.askId}`);
		if (rec.status !== "pending") {
			throw new TaskError("already-decided", `ask(用户通道): 询问 ${args.askId} 已结束（${rec.status}），拒绝重复提交`, { recoverable: false });
		}
		const byId = new Map(args.answers.map((a) => [a.questionId, a.values]));
		const normalized: AskAnswer[] = [];
		for (const q of rec.questions) {
			let values = byId.get(q.id);
			if (values === undefined) {
				if (q.required) {
					if (q.defaultValue !== undefined) {
						values = Array.isArray(q.defaultValue) ? q.defaultValue : [q.defaultValue];
					} else {
						throw new TaskError("invalid-params", `ask(用户通道): 必答问题 ${q.id} 未作答`);
					}
				} else {
					values = q.defaultValue !== undefined ? (Array.isArray(q.defaultValue) ? q.defaultValue : [q.defaultValue]) : [];
				}
			}
			if (!Array.isArray(values) || !values.every((v) => typeof v === "string")) {
				throw new TaskError("invalid-params", `ask(用户通道): 问题 ${q.id} 回答须为字符串数组`);
			}
			if (q.required && values.length === 0) {
				throw new TaskError("invalid-params", `ask(用户通道): 必答问题 ${q.id} 回答为空`);
			}
			if (q.kind === "single" && values.length > 1) {
				throw new TaskError("invalid-params", `ask(用户通道): 单选问题 ${q.id} 至多一个值`);
			}
			if (q.kind !== "text" && q.options) {
				const valid = new Set(q.options.map((o) => o.id));
				for (const v of values) {
					if (!valid.has(v)) throw new TaskError("invalid-params", `ask(用户通道): 问题 ${q.id} 回答不在选项内: ${v.slice(0, 40)}`);
				}
			}
			for (const v of values) {
				if (v.length > 2000) throw new TaskError("invalid-params", `ask(用户通道): 问题 ${q.id} 回答过长`);
			}
			normalized.push({ questionId: q.id, values, answeredAt: store.clock.now() });
		}
		for (const a of args.answers) {
			if (!rec.questions.some((q) => q.id === a.questionId)) {
				throw new TaskError("invalid-params", `ask(用户通道): 未知问题 id: ${a.questionId}`);
			}
		}
		rec.status = "answered";
		rec.answers = normalized;
		rec.answeredAt = store.clock.now();
		emitLog(store, { taskId: rec.taskId, type: "ask.answered", message: `询问 ${args.askId} 已收到用户回答（经宿主通道）` });
		return { askId: rec.askId, status: rec.status };
	});
	void persisted;
	return result;
}

/* ---------------- Approval ---------------- */

export async function runApproval(store: TaskStore, params: ToolParams, signal?: AbortSignal): Promise<ToolOutcome> {
	const action = params.action;
	const where = "approval";
	rejectForgedFields(params, where);
	if (action === "create") {
		const taskId = optString(params, "taskId");
		const operation = reqString(params, "operation", where);
		const opParams = params.params;
		if (!opParams || typeof opParams !== "object" || Array.isArray(opParams)) {
			throw new TaskError("invalid-params", `${where}: params 须为对象（将被指纹绑定，不可批后更改）`);
		}
		const fingerprint = fingerprintOf(opParams);
		const paramsSummary = optString(params, "paramsSummary") ?? redactText(JSON.stringify(opParams)).slice(0, 300);
		const ttlMs = params.ttlMs !== undefined ? optInt(params, "ttlMs", 0, 1000, 86_400_000, where) : undefined;
		const { result, persisted } = store.transact(() => {
			if (taskId) store.requireTask(taskId, where);
			const now = store.clock.now();
			const rec = {
				approvalId: store.idGen.newId("approval"),
				taskId,
				operation,
				paramsFingerprint: fingerprint,
				paramsSummary,
				status: "pending" as const,
				createdAt: now,
				expiresAt: ttlMs !== undefined ? now + ttlMs : undefined,
			};
			store.docView.approvals.push(rec);
			emitLog(store, { taskId, type: "approval.created", level: "warn", message: `已创建审批请求 ${rec.approvalId}（操作: ${operation}）` });
			return rec;
		});
		await persisted;
		return ok(`已创建审批 ${result.approvalId}（操作 ${operation}，参数指纹已绑定），等待用户裁决`, {
			approvalId: result.approvalId,
			status: result.status,
			paramsFingerprint: result.paramsFingerprint.slice(0, 16) + "…",
			expiresAt: result.expiresAt ?? null,
			note: "裁决只能经宿主可信通道 decideApproval；Agent 不得自批",
		});
	}
	if (action === "wait") {
		const approvalId = reqId(params, "approvalId", where);
		const windowMs = waitWindow(params, where);
		const snapshot = () => {
			const rec = store.docView.approvals.find((a) => a.approvalId === approvalId);
			if (!rec) throw new TaskError("not-found", `${where}: 审批不存在: ${approvalId}`);
			if (rec.status === "pending" && rec.expiresAt !== undefined && rec.expiresAt <= store.clock.now()) {
				rec.status = "expired";
			}
			return rec;
		};
		const decided = await store.waitFor(
			() => {
				const rec = snapshot();
				return rec.status !== "pending" ? rec : undefined;
			},
			{ signal, timeoutMs: windowMs, what: `${where} wait(${approvalId})` },
		).catch((e) => {
			if (e instanceof TaskError && e.kind === "timeout") return snapshot();
			throw e;
		});
		return ok(
			decided.status === "approved"
				? `审批 ${approvalId} 已获用户批准（未消费）`
				: decided.status === "pending"
					? `审批 ${approvalId} 仍在等待（单次窗口耗尽，可续等）`
					: `审批 ${approvalId} 结束: ${decided.status}`,
			{ approvalId, status: decided.status, reason: decided.reason ?? null, expiresAt: decided.expiresAt ?? null },
		);
	}
	if (action === "consume") {
		const approvalId = reqId(params, "approvalId", where);
		const opParams = params.params;
		if (!opParams || typeof opParams !== "object" || Array.isArray(opParams)) {
			throw new TaskError("invalid-params", `${where}: consume 须提供 params 与审批时一致的参数`);
		}
		const fp = fingerprintOf(opParams);
		const { result, persisted } = store.transact(() => {
			const rec = store.docView.approvals.find((a) => a.approvalId === approvalId);
			if (!rec) throw new TaskError("not-found", `${where}: 审批不存在: ${approvalId}`);
			if (rec.status === "pending" && rec.expiresAt !== undefined && rec.expiresAt <= store.clock.now()) {
				rec.status = "expired";
				throw new TaskError("expired", `${where}: 审批 ${approvalId} 已过期，不可消费`);
			}
			if (rec.status === "consumed") {
				throw new TaskError("already-decided", `${where}: 审批 ${approvalId} 已被消费（单次授权），不可重复使用`);
			}
			if (rec.status !== "approved") {
				throw new TaskError("blocked", `${where}: 审批 ${approvalId} 状态为 ${rec.status}，不可消费`, { recoverable: rec.status === "pending" });
			}
			if (fp !== rec.paramsFingerprint) {
				throw new TaskError("fingerprint-mismatch", `${where}: 执行参数与审批时不一致，审批不予消费（操作已实质变化，须重新审批）`, {
					recoverable: false,
					needsUser: true,
				});
			}
			rec.status = "consumed";
			rec.consumedAt = store.clock.now();
			rec.consumedWithFingerprint = fp;
			emitLog(store, { taskId: rec.taskId, type: "approval.consumed", level: "warn", message: `审批 ${approvalId} 已消费（操作: ${rec.operation}）` });
			return rec;
		});
		await persisted;
		return ok(`审批 ${approvalId} 已校验并消费（单次授权，操作 ${result.operation}）`, { approvalId, status: result.status });
	}
	if (action === "revoke") {
		const approvalId = reqId(params, "approvalId", where);
		const reason = optString(params, "reason");
		const { persisted } = store.transact(() => {
			const rec = store.docView.approvals.find((a) => a.approvalId === approvalId);
			if (!rec) throw new TaskError("not-found", `${where}: 审批不存在: ${approvalId}`);
			if (rec.status === "consumed" || rec.status === "revoked") {
				throw new TaskError("conflict", `${where}: 审批 ${approvalId} 已 ${rec.status}，不可撤销`);
			}
			if (rec.status !== "pending" && rec.status !== "approved") {
				throw new TaskError("conflict", `${where}: 审批 ${approvalId} 状态 ${rec.status} 不可撤销`);
			}
			rec.status = "revoked";
			rec.reason = reason;
			emitLog(store, { taskId: rec.taskId, type: "approval.revoked", level: "warn", message: `审批 ${approvalId} 已撤销${reason ? `：${reason}` : ""}` });
			return rec;
		});
		await persisted;
		return ok(`审批 ${approvalId} 已撤销`, { approvalId });
	}
	if (action === "get") {
		const approvalId = reqId(params, "approvalId", where);
		let rec = store.docView.approvals.find((a) => a.approvalId === approvalId);
		if (!rec) throw new TaskError("not-found", `${where}: 审批不存在: ${approvalId}`);
		if (rec.status === "pending" && rec.expiresAt !== undefined && rec.expiresAt <= store.clock.now()) {
			// 惰性到期：与 wait 的快照判定同口径。
			const { persisted } = store.transact(() => {
				const r = store.docView.approvals.find((a) => a.approvalId === approvalId)!;
				if (r.status === "pending" && r.expiresAt !== undefined && r.expiresAt <= store.clock.now()) r.status = "expired";
				return r;
			});
			await persisted;
			rec = store.docView.approvals.find((a) => a.approvalId === approvalId)!;
		}
		return ok(`审批 ${approvalId}: ${rec.status}`, { approval: { ...rec, paramsFingerprint: rec.paramsFingerprint.slice(0, 16) + "…" } });
	}
	if (action === "list") {
		const taskId = optString(params, "taskId");
		const status = optString(params, "status");
		let all = store.docView.approvals;
		if (taskId) all = all.filter((a) => a.taskId === taskId);
		if (status) all = all.filter((a) => a.status === status);
		return ok(`共 ${all.length} 个审批`, { items: all.slice(-50).map((a) => ({ approvalId: a.approvalId, taskId: a.taskId, operation: a.operation, status: a.status })) });
	}
	throw new TaskError("invalid-params", `${where}: 未知 action "${action}"（支持 create/wait/consume/revoke/get/list）`);
}

/**
 * 【宿主可信通道】审批裁决（认领语义：先认领后生效，两次裁决者第二次必失败）。
 * 只供宿主 UI 在真实用户操作后调用；Agent 工具面无 decide 入口。
 */
export function decideApproval(
	store: TaskStore,
	args: { approvalId: string; decision: "approved" | "rejected"; reason?: string; decidedBy: string },
): { approvalId: string; status: string } {
	// 惰性到期先独立收敛（须落盘）
	const apRec = store.docView.approvals.find((a) => a.approvalId === args.approvalId);
	if (!apRec) throw new TaskError("not-found", `approval(用户通道): 审批不存在: ${args.approvalId}`);
	if (apRec.status === "pending" && apRec.expiresAt !== undefined && apRec.expiresAt <= store.clock.now()) {
		const exp = store.transact(() => {
			const r = store.docView.approvals.find((a) => a.approvalId === args.approvalId)!;
			if (r.status === "pending" && r.expiresAt !== undefined && r.expiresAt <= store.clock.now()) r.status = "expired";
			return r;
		});
		void exp.persisted;
		throw new TaskError("expired", `approval(用户通道): 审批 ${args.approvalId} 已过期，裁决不予接受`, { recoverable: true });
	}
	const { result, persisted } = store.transact(() => {
		const rec = store.docView.approvals.find((a) => a.approvalId === args.approvalId);
		if (!rec) throw new TaskError("not-found", `approval(用户通道): 审批不存在: ${args.approvalId}`);
		if (rec.status !== "pending") {
			throw new TaskError("already-decided", `approval(用户通道): 审批 ${args.approvalId} 已裁决（${rec.status}），拒绝重复决定`, { recoverable: false });
		}
		rec.status = args.decision;
		rec.reason = args.reason;
		rec.decidedAt = store.clock.now();
		rec.decidedBy = args.decidedBy;
		emitLog(store, {
			taskId: rec.taskId,
			type: args.decision === "approved" ? "approval.approved" : "approval.rejected",
			level: "warn",
			message: `审批 ${args.approvalId} ${args.decision === "approved" ? "已批准" : "已拒绝"}（${args.decidedBy}）${args.reason ? `：${args.reason}` : ""}`,
		});
		return { approvalId: rec.approvalId, status: rec.status };
	});
	void persisted;
	return result;
}
