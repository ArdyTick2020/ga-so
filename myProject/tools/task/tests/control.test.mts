/**
 * tests/control.test.mts — log/progress/observability/retry/timeout/cancel/idempotency（§9.3/9.4/9.11/9.13/9.14/9.15/9.20）。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createTaskTools } from "../bin.ts";
import { TaskStore } from "../src/store.ts";
import { TaskError } from "../abc.ts";

let passed = 0;
let failed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, extra = ""): void {
	if (cond) passed++;
	else {
		failed++;
		failures.push(`${name}${extra ? " :: " + extra : ""}`);
		console.log(`  FAIL ${name}${extra ? " :: " + extra : ""}`);
	}
}
function section(t: string): void {
	console.log(`\n== ${t} ==`);
}
async function kindOf(fn: () => Promise<unknown>): Promise<string> {
	try {
		await fn();
		return "OK";
	} catch (e) {
		return e instanceof TaskError ? e.kind : `OTHER:${(e as Error)?.message?.slice(0, 60)}`;
	}
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const base = fs.mkdtempSync(path.join(os.tmpdir(), "task-ctrl-"));
const ws = path.join(base, "ws");
fs.mkdirSync(ws, { recursive: true });
const store = new TaskStore({ dataDir: path.join(base, "data"), workspaceRoot: ws });
const T = createTaskTools({ store });

async function makeTask(title: string): Promise<string> {
	const r = await T.definition.execute("x", { action: "create", title, goal: `目标 ${title}` });
	return r.details.task.taskId as string;
}
async function toStatus(taskId: string, to: string): Promise<void> {
	await T.status.execute("x", { action: "transition", taskId, to });
}

section("A. log: append/redact/query/pagination/prune");
{
	const tid = await makeTask("LogTask");
	await T.log.execute("x", { action: "append", taskId: tid, level: "error", type: "test.error", message: "boom token=sk-abcdefghijklmnop", data: { code: 42 } });
	await T.log.execute("x", { action: "append", taskId: tid, level: "info", type: "test.start", message: "started" });
	const q = await T.log.execute("x", { action: "query", taskId: tid });
	check("A1 query returns both (含系统事件)", q.details.total >= 2 && q.details.items.some((i: { message: string }) => i.message.includes("boom")) && q.details.items.some((i: { message: string }) => i.message === "started"), `total=${q.details.total}`);
	check("A2 secret redacted in log", JSON.stringify(q.details.items).includes("[REDACTED]") && !JSON.stringify(q.details.items).includes("sk-abcdefghijklmnop"));
	const qf = await T.log.execute("x", { action: "query", taskId: tid, level: "error", limit: 1 });
	check("A3 filter + limit", qf.details.total === 1 && qf.details.items.length === 1);
	const qp = await T.log.execute("x", { action: "query", taskId: tid, limit: 1, offset: 1 });
	check("A4 offset page differs", qp.details.items[0].message !== q.details.items[0].message);
	// retention pruning: appending beyond cap prunes oldest (cap env small via details)
	await T.log.execute("x", { action: "prune", taskId: tid, keepLatest: 1 });
	const q2 = await T.log.execute("x", { action: "query", taskId: tid });
	check("A5 prune keeps latest（prune 自身事件亦入流）", q2.details.total === 2 && q2.details.items.some((i: { type: string }) => i.type === "log.pruned"), `total=${q2.details.total}`);
	check("A6 clear needs confirm", (await kindOf(() => T.log.execute("x", { action: "clear", taskId: tid }))) === "permission");
	await T.log.execute("x", { action: "clear", taskId: tid, confirm: true });
	check("A7 clear empties", (await T.log.execute("x", { action: "query", taskId: tid })).details.total === 0);
}

section("B. progress: weighted/unknown/100!=success");
{
	const tid = await makeTask("ProgTask");
	await T.todo.execute("x", { action: "create", taskId: tid, title: "w1", weight: 1 });
	const tw = await T.todo.execute("x", { action: "batch", taskId: tid, items: [{ title: "w3", weight: 3 }] });
	const p0 = await T.progress.execute("x", { action: "get", taskId: tid });
	check("B1 0 done -> 0 measured", p0.details.value === 0 && p0.details.basis === "todos-weighted");
	const doneWrites = async (todoId: string): Promise<void> => {
		await T.todo.execute("x", { action: "setStatus", todoId, status: "in_progress" });
		await T.todo.execute("x", { action: "setStatus", todoId, status: "completed" });
	};
	const list = (await T.todo.execute("x", { action: "list", taskId: tid })).details.items;
	await doneWrites(list[0].todoId);
	const p1 = await T.progress.execute("x", { action: "get", taskId: tid });
	check("B2 weighted 1/4 = 25%", p1.details.value === 25, JSON.stringify(p1.details));
	await doneWrites(list[1].todoId);
	const p2 = await T.progress.execute("x", { action: "get", taskId: tid });
	check("B3 100% but status still pending (not success)", p2.details.value === 100 && p2.details.status === "pending");
	await T.progress.execute("x", { action: "set", taskId: tid, value: 60, note: "manual" });
	const p3 = await T.progress.execute("x", { action: "get", taskId: tid });
	check("B4 manual override basis wins", p3.details.value === 60 && p3.details.basis === "manual" && p3.details.detail.override.value === 60);
	check("B5 percent out of range rejected", (await kindOf(() => T.progress.execute("x", { action: "set", taskId: tid, value: 101 }))) === "invalid-params");
	// unknown: no todos, no manual
	const tid2 = await makeTask("UnknownProg");
	const pu = await T.progress.execute("x", { action: "get", taskId: tid2 });
	check("B6 unknown is null not 0", pu.details.value === null && pu.details.basis === "unknown");
}

section("C. retry: plan + executeWithRetry");
{
	const tid = await makeTask("RetryTask");
	const plan = await T.retry.execute("x", { action: "plan", taskId: tid, operation: "op", errorKind: "network", policy: { maxAttempts: 3, initialDelayMs: 1, backoffCoefficient: 1, maxDelayMs: 10 } });
	check("C1 plan decision retry attempt=1", plan.details.decision === "retry" && plan.details.attempt === 1);
	const { executeWithRetry } = await import("../src/control.ts");
	const { TaskError: TE } = await import("../abc.ts");
	let calls = 0;
	const ok = await executeWithRetry(store, {
		taskId: tid,
		operation: "test-op",
		policy: { maxAttempts: 4, initialDelayMs: 1, backoffCoefficient: 1, maxDelayMs: 5 },
		fn: async () => {
			calls++;
			if (calls < 3) throw new TE("timeout", "transient ETIMEDOUT");
			return "done";
		},
	});
	check("C2 succeeds on 3rd attempt", ok.value === "done" && ok.attempts === 3 && calls === 3);
	const hist = await T.retry.execute("x", { action: "history", taskId: tid });
	// 失败的尝试各留一条记录（第 3 次成功不留失败记录）：首次 + 重试可区分
	const opHist = hist.details.items.filter((i: { operation: string }) => i.operation === "test-op");
	check("C3 first vs retry distinguished", opHist.length === 2 && opHist[0].attempt === 1 && opHist[1].attempt === 2, JSON.stringify(hist.details.items.map((i: { attempt: number; operation: string }) => [i.operation, i.attempt])));
	let calls2 = 0;
	await executeWithRetry(store, {
		taskId: tid,
		operation: "test-op2",
		policy: { maxAttempts: 3, initialDelayMs: 1, backoffCoefficient: 1, maxDelayMs: 5, nonRetryableKinds: ["invalid-params"] },
		fn: async () => {
			calls2++;
			throw new TE("invalid-params", "permanent");
		},
	}).catch(() => undefined);
	check("C4 non-retryable kind stops at 1 attempt", calls2 === 1);
	const tid2 = await makeTask("RetryExhaust");
	let c3 = 0;
	await executeWithRetry(store, {
		taskId: tid2,
		operation: "test-op3",
		policy: { maxAttempts: 3, initialDelayMs: 1, backoffCoefficient: 1, maxDelayMs: 5 },
		fn: async () => {
			c3++;
			throw new TE("timeout", "EAGAIN busy");
		},
	}).catch(() => undefined);
	check("C5 bounded: exactly maxAttempts calls", c3 === 3);
	check("C6 bad policy rejected", (await kindOf(() => T.retry.execute("x", { action: "plan", operation: "x", policy: { maxAttempts: 0 } }))) === "invalid-params");
}

section("D. timeout");
{
	const tid = await makeTask("TimeoutTask");
	await toStatus(tid, "ready");
	await toStatus(tid, "running");
	await T.timeout.execute("x", { action: "set", taskId: tid, timeoutMs: 80 });
	await sleep(150);
	const st = await T.status.execute("x", { action: "get", taskId: tid });
	const dh = await T.status.execute("x", { action: "history", taskId: tid });
	const lastReason = dh.details.items[dh.details.items.length - 1]?.reason ?? "";
	check("D1 elapsed deadline -> failed (timed out)", st.details.status === "failed" && lastReason.includes("超时"), `status=${st.details.status} reason=${lastReason}`);
	check("D1b deadline expiry aborts signal", store.signalFor(tid).aborted === true);
	const tid2 = await makeTask("TimeoutStatus");
	check("D2 unset timeout -> remaining null", (await T.timeout.execute("x", { action: "status", taskId: tid2 })).details.remainingMs === null);
	await T.timeout.execute("x", { action: "set", taskId: tid2, timeoutMs: 5000 });
	const stt = (await T.timeout.execute("x", { action: "status", taskId: tid2 })).details;
	check("D3 status reports deadline + remaining", stt.deadlineAt !== null && stt.remainingMs > 0 && stt.remainingMs <= 5000);
	// 重设 = 以新值替换旧截止（无 extend 动作，语义为覆盖）
	await T.timeout.execute("x", { action: "set", taskId: tid2, timeoutMs: 8000 });
	const stt2 = (await T.timeout.execute("x", { action: "status", taskId: tid2 })).details;
	check("D3b re-set overrides deadline", stt2.timeoutMs === 8000);
	// 子任务有效超时 = min(child, parent remaining)
	const child = await T.definition.execute("x", { action: "create", title: "ChildT", goal: "g", parentTaskId: tid2 });
	const childId = child.details.task.taskId;
	const rc = (await T.timeout.execute("x", { action: "remainingForChild", parentTaskId: tid2, childTimeoutMs: 1000 })).details;
	check("D4 remainingForChild caps at 1000", rc.effectiveChildTimeoutMs === 1000 && rc.parentRemainingMs > 0, JSON.stringify(rc));
	check("D5 negative timeout rejected", (await kindOf(() => T.timeout.execute("x", { action: "set", taskId: tid2, timeoutMs: -5 }))) === "invalid-params");
	const tid3 = await makeTask("TerminalTimeout");
	await toStatus(tid3, "ready");
	await toStatus(tid3, "running");
	await toStatus(tid3, "completed");
	check("D6 terminal task rejects timeout set", (await kindOf(() => T.timeout.execute("x", { action: "set", taskId: tid3, timeoutMs: 5000 }))) === "conflict");
	await toStatus(tid2, "ready");
	await toStatus(tid2, "running");
	check("D6b parent blocked when open children", (await kindOf(() => T.status.execute("x", { action: "transition", taskId: tid2, to: "completed" }))) === "blocked");
}

section("E. cancellation states");
{
	const tid = await makeTask("CancelTask");
	await toStatus(tid, "ready");
	await toStatus(tid, "running");
	check("E1 signal initially not aborted", store.signalFor(tid).aborted === false);
	const res = await T.cancellation.execute("x", { action: "request", taskId: tid });
	check("E2 request -> requested state", res.details.cancel.state === "requested");
	check("E3 signal aborted (RequestCancel semantics)", store.signalFor(tid).aborted === true);
	check("E3b honesty note: request ≠ 已停止", typeof res.details.note === "string" && res.details.note.includes("不等于"));
	// failConfirm：执行方无法停止 → cancel-failed（状态不收敛，须人工介入）
	const tidF = await makeTask("CancelFail");
	await toStatus(tidF, "ready");
	await toStatus(tidF, "running");
	await T.cancellation.execute("x", { action: "request", taskId: tidF });
	await T.cancellation.execute("x", { action: "failConfirm", taskId: tidF });
	const sf = await T.cancellation.execute("x", { action: "status", taskId: tidF });
	check("E4 failConfirm -> cancel-failed（非 cancelled）", sf.details.cancel.state === "cancel-failed" && sf.details.taskStatus !== "cancelled");
	const conf = await T.cancellation.execute("x", { action: "confirm", taskId: tid });
	check("E5 confirm -> cancelled + status cancelled", conf.details.cancel.state === "cancelled" && conf.details.status === "cancelled");
	const tid2 = await makeTask("CancelPending");
	const res2 = await T.cancellation.execute("x", { action: "request", taskId: tid2 });
	check("E6 pending request -> requested（须 confirm 收敛）", res2.details.cancel.state === "requested");
	const conf2 = await T.cancellation.execute("x", { action: "confirm", taskId: tid2 });
	check("E7 pending confirm -> cancelled", conf2.details.cancel.state === "cancelled" && conf2.details.status === "cancelled");
	const st = await T.cancellation.execute("x", { action: "status", taskId: tid2 });
	check("E8 cancelled task status query", st.details.cancel.state === "cancelled" && st.details.taskStatus === "cancelled");
	check("E9 re-request on terminal -> conflict", (await kindOf(() => T.cancellation.execute("x", { action: "request", taskId: tid2 }))) === "conflict");
}

section("F. idempotency");
{
	const tid = await makeTask("IdemTask");
	const b1 = await T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "op1", key: "k1", fingerprint: { a: 1 } });
	check("F1 first begin fresh", b1.details.fresh === true && b1.details.status === "in_progress");
	const b2 = await T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "op1", key: "k1", fingerprint: { a: 1 } });
	check("F2 same key in-progress -> fresh=false（不得重复执行）", b2.details.fresh === false && b2.details.status === "in_progress");
	await T.idempotency.execute("x", { action: "complete", taskId: tid, operationId: "op1", key: "k1", resultRef: "artifact-x" });
	const b3 = await T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "op1", key: "k1", fingerprint: { a: 1 } });
	check("F3 replay: completed + resultRef（结果引用，不虚构载荷）", b3.details.fresh === false && b3.details.status === "completed" && b3.details.resultRef === "artifact-x");
	check("F4 different fingerprint same key -> conflict", (await kindOf(() => T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "op1", key: "k1", fingerprint: { a: 2 } }))) === "conflict");
	check("F5 missing key -> invalid-params", (await kindOf(() => T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "op1" }))) === "invalid-params");
	await T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "op2", key: "k2", fingerprint: {} });
	await T.idempotency.execute("x", { action: "fail", taskId: tid, operationId: "op2", key: "k2" });
	const b4 = await T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "op2", key: "k2", fingerprint: {} });
	check("F6 failed -> re-begin fresh（attempts=2）", b4.details.fresh === true && b4.details.attempts === 2);
	const rec = store.docView.idempotency.find((r) => r.operationId === "op2")!;
	rec.status = "unknown";
	check("F7 unknown blocks begin（结果未知须人工裁定）", (await kindOf(() => T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "op2", key: "k2", fingerprint: {} }))) === "conflict");
	await T.idempotency.execute("x", { action: "resolveUnknown", taskId: tid, operationId: "op2", key: "k2", outcome: "completed" });
	const b5 = await T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "op2", key: "k2", fingerprint: {} });
	check("F8 after resolve -> completed replay", b5.details.fresh === false && b5.details.status === "completed");
	check("F9 check exists", (await T.idempotency.execute("x", { action: "check", taskId: tid, operationId: "op1", key: "k1" })).details.exists === true);
	check("F10 bad key format rejected", (await kindOf(() => T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "op3", key: "bad key!" }))) === "invalid-params");
	// TTL 过期回收：过期后可视为新记录重新认领
	const b6 = await T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "op4", key: "k4", fingerprint: {}, ttlMs: 30 });
	check("F11 ttl begin fresh", b6.details.fresh === true);
	await T.idempotency.execute("x", { action: "complete", taskId: tid, operationId: "op4", key: "k4" });
	await sleep(50);
	const b7 = await T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "op4", key: "k4", fingerprint: {}, ttlMs: 30 });
	check("F12 expired -> recycled as fresh", b7.details.fresh === true);
}

section("G. observability");
{
	const obs = await T.observability.execute("x", { action: "summary" });
	const sm = obs.details.summary;
	check("G1 tokenUsage honestly unavailable", sm.tokenUsage.available === false && typeof sm.tokenUsage.reason === "string");
	check("G2 counts are numbers", typeof sm.tasks === "number" && sm.tasks >= 5 && typeof sm.retries === "number" && sm.retries >= 1);
	const trace = await T.observability.execute("x", { action: "trace", taskId: store.docView.tasks[0]!.taskId });
	check("G3 trace resolves", typeof trace.details.rootTaskId === "string" || Array.isArray(trace.details.nodes), JSON.stringify(Object.keys(trace.details)));
}

await store.close();
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
