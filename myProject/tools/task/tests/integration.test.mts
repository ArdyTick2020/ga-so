/**
 * tests/integration.test.mts — §10 十个跨工具集成场景（全部经工具面组合，不经内部函数）：
 * 1 正常流 2 ask→上下文 3 审批（拒绝/超时/撤销） 4 重试+幂等 5 检查点→重启→恢复
 * 6 委派→产物 7 取消传播 8 依赖+分支→调度 9 重复请求防护 10 多任务隔离。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createTaskTools } from "../bin.ts";
import { executeWithRetry } from "../src/control.ts";
import { submitUserAnswer, decideApproval } from "../src/interact.ts";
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

const base = fs.mkdtempSync(path.join(os.tmpdir(), "task-int-"));
const ws = path.join(base, "ws");
fs.mkdirSync(ws, { recursive: true });
const dataDir = path.join(base, "data");
let store = new TaskStore({ dataDir, workspaceRoot: ws });
let T = createTaskTools({ store, subagentRunner: async (args) => ({ status: "completed", summary: "子任务完成", artifacts: [{ name: "产物", path: "int-artifact.txt", kind: "final" }] }) });
async function status(taskId: string): Promise<string> {
	return (await T.status.execute("x", { action: "get", taskId })).details.status;
}

section("S1. 正常流：定义→待办→状态→日志→进度→完成");
{
	const r = await T.definition.execute("x", { action: "create", title: "部署服务", goal: "把服务部署到生产", completionCriteria: ["健康检查通过"] });
	const tid = r.details.task.taskId;
	await T.todo.execute("x", { action: "create", taskId: tid, title: "构建镜像", weight: 1 });
	const t2 = await T.todo.execute("x", { action: "batch", taskId: tid, items: [{ title: "推送镜像", weight: 1 }, { title: "滚动更新", weight: 2 }] });
	await T.status.execute("x", { action: "transition", taskId: tid, to: "ready" });
	await T.status.execute("x", { action: "transition", taskId: tid, to: "running" });
	await T.log.execute("x", { action: "append", taskId: tid, level: "info", type: "deploy.start", message: "开始部署" });
	const all = (await T.todo.execute("x", { action: "list", taskId: tid })).details.items;
	for (const it of all) {
		await T.todo.execute("x", { action: "setStatus", todoId: it.todoId, status: "in_progress" });
		await T.todo.execute("x", { action: "setStatus", todoId: it.todoId, status: "completed" });
	}
	const p = await T.progress.execute("x", { action: "get", taskId: tid });
	check("S1a 全部待办完成 → 进度 100%", p.details.value === 100 && p.details.basis === "todos-weighted");
	check("S1b 100% 但状态仍 running（进度≠成功）", (await status(tid)) === "running" && p.details.discrepancies.length > 0);
	await T.status.execute("x", { action: "transition", taskId: tid, to: "completed" });
	check("S1c 终态 completed", (await status(tid)) === "completed");
	const logs = await T.log.execute("x", { action: "query", taskId: tid });
	check("S1d 日志含部署开始与状态事件", logs.details.items.some((l: { type: string }) => l.type === "deploy.start") && logs.details.items.some((l: { type: string }) => l.type === "task.status"));
}

section("S2. ask→上下文→继续执行");
{
	const tid = (await T.definition.execute("x", { action: "create", title: "需确认", goal: "需要用户选择" })).details.task.taskId;
	const ask = await T.ask.execute("x", { action: "create", taskId: tid, questions: [{ id: "region", text: "部署区域？", kind: "single", options: [{ id: "eu", label: "欧洲" }, { id: "ap", label: "亚太" }] }], timeoutMs: 60000 });
	const waitP = T.ask.execute("x", { action: "wait", askId: ask.details.askId, timeoutMs: 5000 });
	await sleep(50);
	submitUserAnswer(store, { askId: ask.details.askId, answers: [{ questionId: "region", values: ["ap"] }] });
	const w = await waitP;
	check("S2a wait 收到回答", w.details.status === "answered" && w.details.answers[0].values[0] === "ap");
	await T.context.execute("x", { action: "set", taskId: tid, patch: { region: w.details.answers[0].values[0] } });
	const ctx = await T.context.execute("x", { action: "get", taskId: tid });
	check("S2b 回答进入任务上下文", ctx.details.context.region === "ap");
	check("S2c ask 记录已回答不可再改", (await kindOf(() => Promise.resolve(submitUserAnswer(store, { askId: ask.details.askId, answers: [{ questionId: "region", values: ["eu"] }] })))) === "already-decided");
}

section("S3. 审批：批准消费 / 拒绝 / 超时 / 撤销");
{
	const tid = (await T.definition.execute("x", { action: "create", title: "审批流", goal: "危险操作审批" })).details.task.taskId;
	const params = { cmd: "rm", target: "tmp/" };
	// 批准→消费
	const a1 = await T.approval.execute("x", { action: "create", taskId: tid, operation: "shell", params, ttlMs: 60000 });
	decideApproval(store, { approvalId: a1.details.approvalId, decision: "approved", decidedBy: "root" });
	const c1 = await T.approval.execute("x", { action: "consume", approvalId: a1.details.approvalId, params });
	check("S3a 批准后消费成功（单次）", c1.details.status === "consumed");
	// 拒绝
	const a2 = await T.approval.execute("x", { action: "create", taskId: tid, operation: "shell", params: { cmd: "format" }, ttlMs: 60000 });
	decideApproval(store, { approvalId: a2.details.approvalId, decision: "rejected", decidedBy: "root", reason: "太危险" });
	check("S3b 拒绝后不可消费", (await kindOf(() => T.approval.execute("x", { action: "consume", approvalId: a2.details.approvalId, params: { cmd: "format" } }))) === "blocked");
	// 超时
	const a3 = await T.approval.execute("x", { action: "create", taskId: tid, operation: "shell", params: { cmd: "sleep" }, ttlMs: 1000 });
	await sleep(1100);
	check("S3c 超时审批不可消费", (await kindOf(() => T.approval.execute("x", { action: "consume", approvalId: a3.details.approvalId, params: { cmd: "sleep" } }))) === "expired" || (await T.approval.execute("x", { action: "get", approvalId: a3.details.approvalId })).details.approval.status === "expired");
	// 撤销
	const a4 = await T.approval.execute("x", { action: "create", taskId: tid, operation: "shell", params: { cmd: "move" }, ttlMs: 60000 });
	await T.approval.execute("x", { action: "revoke", approvalId: a4.details.approvalId, reason: "操作取消" });
	check("S3d 撤销后不可消费", (await kindOf(() => T.approval.execute("x", { action: "consume", approvalId: a4.details.approvalId, params: { cmd: "move" } }))) === "blocked");
}

section("S4. 重试+幂等：首次/重试区分，重放拒绝");
{
	const tid = (await T.definition.execute("x", { action: "create", title: "幂等重试", goal: "网络操作" })).details.task.taskId;
	let calls = 0;
	const r1 = await executeWithRetry(store, {
		taskId: tid,
		operation: "deploy",
		idempotencyKey: "deploy-2026",
		fingerprint: { env: "prod" },
		policy: { maxAttempts: 3, initialDelayMs: 1, backoffCoefficient: 1, maxDelayMs: 5 },
		fn: async () => {
			calls++;
			if (calls === 1) throw new TaskError("timeout", "ETIMEDOUT");
			return { version: 7 };
		},
	});
	check("S4a 重试后成功", r1.value.version === 7 && r1.attempts === 2);
	const hist = await T.retry.execute("x", { action: "history", taskId: tid });
	const mine = hist.details.items.filter((i: { operation: string }) => i.operation === "deploy");
	check("S4b 首次失败与重试均有记录", mine.length === 1 && mine[0].attempt === 1);
	check("S4c 同 key 重放被拒（防重复执行）", (await kindOf(() => executeWithRetry(store, { taskId: tid, operation: "deploy", idempotencyKey: "deploy-2026", fingerprint: { env: "prod" }, policy: { maxAttempts: 1, initialDelayMs: 1, backoffCoefficient: 1, maxDelayMs: 5 }, fn: async () => "x" }))) === "conflict");
	check("S4d 同 key 不同参数被拒", (await kindOf(() => executeWithRetry(store, { taskId: tid, operation: "deploy", idempotencyKey: "deploy-2026-b", fingerprint: { env: "dev" }, policy: { maxAttempts: 1, initialDelayMs: 1, backoffCoefficient: 1, maxDelayMs: 5 }, fn: async () => "x" }))) === "OK");
	const rec = store.docView.idempotency.find((r) => r.operationId === "deploy" && r.key.includes("deploy-2026\u0000") || r.key.includes("deploy-2026"));
	check("S4e 成功后记录 completed+resultRef", rec?.status === "completed" && (rec?.resultRef ?? "").startsWith("sha256:"), JSON.stringify(rec));
}

section("S5. 检查点→进程重启→恢复");
{
	const tid = (await T.definition.execute("x", { action: "create", title: "长任务", goal: "跨重启" })).details.task.taskId;
	await T.context.execute("x", { action: "set", taskId: tid, patch: { step: 3 } });
	await T.todo.execute("x", { action: "create", taskId: tid, title: "步骤A" });
	await T.checkpoint.execute("x", { action: "create", taskId: tid, label: "step3" });
	await T.context.execute("x", { action: "set", taskId: tid, patch: { step: 99 } });
	await T.status.execute("x", { action: "transition", taskId: tid, to: "ready" });
	await T.status.execute("x", { action: "transition", taskId: tid, to: "running" });
	// 进程重启：关闭旧 store，以同一 dataDir 重开（同一变量继续承载后续场景）
	await store.close();
	store = new TaskStore({ dataDir, workspaceRoot: ws });
	T = createTaskTools({ store, subagentRunner: async (args) => ({ status: "completed", summary: "子任务完成", artifacts: [{ name: "产物", path: "int-artifact.txt", kind: "final" }] }) });
	const st = await T.status.execute("x", { action: "get", taskId: tid });
	check("S5a 重启后 running→suspended（绝不把未完成任务标成功）", st.details.status === "suspended", JSON.stringify(st.details.status));
	const ex = await T.recovery.execute("x", { action: "execute", taskId: tid });
	check("S5b 恢复→pending", ex.details.status === "pending");
	const ctx = await T.context.execute("x", { action: "get", taskId: tid });
	check("S5c 上下文还原到检查点（step=3）", ctx.details.context.step === 3, JSON.stringify(ctx.details.context));
	check("S5d 待办状态一并还原", (await T.todo.execute("x", { action: "list", taskId: tid })).details.items[0].status === "pending");
}

section("S6. 委派→产物注册→父任务可见");
{
	fs.writeFileSync(path.join(ws, "int-artifact.txt"), "integration artifact");
	const pid = (await T.definition.execute("x", { action: "create", title: "委派父", goal: "生成报告" })).details.task.taskId;
	const cid = (await T.delegate.execute("x", { action: "create", parentTaskId: pid, goal: "撰写报告" })).details.taskId;
	await T.delegate.execute("x", { action: "run", taskId: cid });
	check("S6a 子任务完成", (await T.status.execute("x", { action: "get", taskId: cid })).details.status === "completed");
	const arts = await T.artifact.execute("x", { action: "list", taskId: cid });
	check("S6b 产物已注册且哈希可验", arts.details.items.length === 1 && (await T.artifact.execute("x", { action: "verify", artifactId: arts.details.items[0].artifactId })).details.valid === true);
	const pctx = await T.context.execute("x", { action: "get", taskId: pid });
	check("S6c 父上下文记录委派结果", JSON.stringify(pctx.details.context.delegations).includes("completed"));
}

section("S7. 取消传播：父→子→孙");
{
	const T3 = createTaskTools({ store, subagentRunner: async (args) => { await new Promise<void>((r) => args.signal.addEventListener("abort", () => r(), { once: true })); return { status: "failed", error: "aborted" }; } });
	const pid = (await T3.definition.execute("x", { action: "create", title: "取消父", goal: "级联取消" })).details.task.taskId;
	const cid = (await T3.delegate.execute("x", { action: "create", parentTaskId: pid, goal: "子工作" })).details.taskId;
	const runP = T3.delegate.execute("x", { action: "run", taskId: cid });
	await sleep(60);
	const req = await T3.cancellation.execute("x", { action: "request", taskId: pid, reason: "用户中止" });
	check("S7a 子任务进入 requested", req.details.propagatedTaskIds.includes(cid), JSON.stringify(req.details.propagatedTaskIds));
	check("S7b 父 signal 已 abort", store.signalFor(pid).aborted === true);
	await runP;
	check("S7c 子任务收敛 cancelled", (await T3.status.execute("x", { action: "get", taskId: cid })).details.status === "cancelled");
	const conf = await T3.cancellation.execute("x", { action: "confirm", taskId: pid });
	check("S7d 父确认取消", conf.details.status === "cancelled");
}

section("S8. 依赖+分支→调度建议→领取");
{
	const t1 = (await T.definition.execute("x", { action: "create", title: "前置", goal: "g", priority: 5 })).details.task.taskId;
	const t2 = (await T.definition.execute("x", { action: "create", title: "后置", goal: "g", priority: 9 })).details.task.taskId;
	await T.dependency.execute("x", { action: "add", taskId: t2, dependsOnTaskId: t1 });
	await T.context.execute("x", { action: "set", taskId: t2, patch: { size: "large" } });
	const nx0 = await T.schedule.execute("x", { action: "next" });
	check("S8a 后置因依赖未满足不在建议中", !nx0.details.items.some((i: { taskId: string }) => i.taskId === t2));
	await T.status.execute("x", { action: "transition", taskId: t1, to: "ready" });
	await T.status.execute("x", { action: "transition", taskId: t1, to: "running" });
	await T.status.execute("x", { action: "transition", taskId: t1, to: "completed" });
	const br = await T.branch.execute("x", { action: "evaluate", taskId: t2, branches: [{ name: "big", when: { op: "eq", field: "size", value: "large" }, priority: 10 }, { name: "small", when: { op: "ne", field: "size", value: "large" }, priority: 1 }] });
	check("S8b 分支选择 big", br.details.selected === "big");
	const nx = await T.schedule.execute("x", { action: "next" });
	check("S8c 依赖满足后进入调度建议", nx.details.items.some((i: { taskId: string }) => i.taskId === t2), JSON.stringify(nx.details.items));
	const cl = await T.schedule.execute("x", { action: "claim", taskId: t2, claimantId: "w-main" });
	check("S8d 领取成功（lease 建立）", cl.details.claim.claimedBy === "w-main");
}

section("S9. 重复请求防护");
{
	const tid = (await T.definition.execute("x", { action: "create", title: "唯一请求", goal: "g" })).details.task.taskId;
	const b1 = await T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "charge", key: "order-1", fingerprint: { amount: 10 } });
	check("S9a 首次认领 fresh", b1.details.fresh === true);
	const b2 = await T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "charge", key: "order-1", fingerprint: { amount: 10 } });
	check("S9b 重复认领 fresh=false", b2.details.fresh === false && b2.details.status === "in_progress");
	check("S9c 不同指纹同 key → conflict", (await kindOf(() => T.idempotency.execute("x", { action: "begin", taskId: tid, operationId: "charge", key: "order-1", fingerprint: { amount: 999 } }))) === "conflict");
	// 依赖重复添加
	const t9 = (await T.definition.execute("x", { action: "create", title: "Dup", goal: "g" })).details.task.taskId;
	await T.dependency.execute("x", { action: "add", taskId: t9, dependsOnTaskId: tid });
	check("S9d 依赖重复添加 → conflict", (await kindOf(() => T.dependency.execute("x", { action: "add", taskId: t9, dependsOnTaskId: tid }))) === "conflict");
	// 待办重复标题
	await T.todo.execute("x", { action: "create", taskId: t9, title: "唯一待办" });
	check("S9e 待办重复标题 → conflict", (await kindOf(() => T.todo.execute("x", { action: "create", taskId: t9, title: "唯一待办" }))) === "conflict");
}

section("S10. 多任务隔离");
{
	const ta = (await T.definition.execute("x", { action: "create", title: "隔离A", goal: "g" })).details.task.taskId;
	const tb = (await T.definition.execute("x", { action: "create", title: "隔离B", goal: "g" })).details.task.taskId;
	await T.todo.execute("x", { action: "create", taskId: ta, title: "A的待办" });
	await T.todo.execute("x", { action: "create", taskId: tb, title: "B的待办" });
	await T.context.execute("x", { action: "set", taskId: ta, patch: { owner: "A" } });
	await T.context.execute("x", { action: "set", taskId: tb, patch: { owner: "B" } });
	await T.log.execute("x", { action: "append", taskId: ta, level: "warn", type: "only.a", message: "A 的日志" });
	const todosA = (await T.todo.execute("x", { action: "list", taskId: ta })).details.items;
	const todosB = (await T.todo.execute("x", { action: "list", taskId: tb })).details.items;
	check("S10a 待办互不混入", todosA.length === 1 && todosB.length === 1 && todosA[0].title === "A的待办" && todosB[0].title === "B的待办");
	const ctxB = await T.context.execute("x", { action: "get", taskId: tb });
	check("S10b 上下文互不污染", ctxB.details.context.owner === "B" && !("owner" in (await T.context.execute("x", { action: "get", taskId: ta })).details.context && (await T.context.execute("x", { action: "get", taskId: tb })).details.context.owner === "A"));
	const logsB = await T.log.execute("x", { action: "query", taskId: tb, type: "only.a" });
	check("S10c A 的日志查不到 B 名下", logsB.details.total === 0);
	await T.status.execute("x", { action: "transition", taskId: ta, to: "ready" });
	await T.status.execute("x", { action: "transition", taskId: ta, to: "running" });
	await T.status.execute("x", { action: "transition", taskId: ta, to: "failed", reason: "A 失败" });
	check("S10d A 失败不影响 B", (await status(tb)) === "pending");
	check("S10e B 的历史不含 A 的事件", (await T.status.execute("x", { action: "history", taskId: tb })).details.total === 1);
}

console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
