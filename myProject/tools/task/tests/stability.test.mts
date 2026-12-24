/**
 * tests/stability.test.mts — §11 极端与稳定性验收：
 * 体量（数百任务/数千日志仍可用且分页正确）、并发（同 store 并行写不丢、双实例不损坏）、
 * 损坏（垃圾/截断→隔离重启、schemaVersion 升级拒启）、重启扫描（deadline/幂等/询问/审批）、
 * 定时器与监听泄漏（终态自清 + close 全清）、无无限重试/无限委派/环死循环。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createTaskTools, createTaskStore } from "../bin.ts";
import { TaskStore } from "../src/store.ts";
import { executeWithRetry } from "../src/control.ts";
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

const base = fs.mkdtempSync(path.join(os.tmpdir(), "task-stab-"));
const ws = path.join(base, "ws");
fs.mkdirSync(ws, { recursive: true });

section("V. 体量：120 任务 / 每任务 5 待办 / 1600 日志");
{
	const store = new TaskStore({ dataDir: path.join(base, "v-data"), workspaceRoot: ws });
	const T = createTaskTools({ store });
	const t0 = Date.now();
	const ids: string[] = [];
	for (let i = 0; i < 120; i++) {
		const r = await T.definition.execute("x", { action: "create", title: `批量任务 ${i}`, goal: "体量验收" });
		ids.push(r.details.task.taskId);
	}
	for (const tid of ids) {
		await T.todo.execute("x", { action: "batch", taskId: tid, items: Array.from({ length: 5 }, (_, j) => ({ title: `步骤 ${j}` })) });
	}
	const bigId = ids[0];
	for (let i = 0; i < 400; i++) {
		await T.log.execute("x", { action: "append", taskId: bigId, level: i % 50 === 0 ? "error" : "info", type: "bulk.event", message: `事件 ${i}` });
	}
	const createMs = Date.now() - t0;
	check("V1 体量构建完成（<30s）", createMs < 30_000, `${createMs}ms`);
	check("V2 任务总数正确", store.docView.tasks.length === 120);
	const q = await T.log.execute("x", { action: "query", taskId: bigId, type: "bulk.event", limit: 50 });
	check("V3 大日志分页正确", q.details.total === 400 && q.details.items.length === 50);
	const q2 = await T.log.execute("x", { action: "query", taskId: bigId, type: "bulk.event", limit: 50, offset: 350 });
	check("V4 末页可取且非空", q2.details.items.length === 50 && q2.details.items[49].message.includes("399"));
	const t1 = Date.now();
	const sum = await T.observability.execute("x", { action: "summary" });
	check("V5 汇总在大体量下可用（<5s）", Date.now() - t1 < 5_000 && sum.details.summary.tasks === 120);
	const trace = await T.observability.execute("x", { action: "trace", taskId: bigId });
	check("V6 trace 有节点上限（不爆炸）", Array.isArray(trace.details.nodes) && trace.details.nodes.length <= 200);
	await store.close();
}

section("C. 并发：同 store 并行写");
{
	const store = new TaskStore({ dataDir: path.join(base, "c-data"), workspaceRoot: ws });
	const T = createTaskTools({ store });
	const tid = (await T.definition.execute("x", { action: "create", title: "并发任务", goal: "g" })).details.task.taskId;
	// 30 个并行日志 + 10 个并行待办创建
	const results = await Promise.allSettled([
		...Array.from({ length: 30 }, (_, i) => T.log.execute("x", { action: "append", taskId: tid, level: "info", type: "conc", message: `并发日志 ${i}` })),
		...Array.from({ length: 10 }, (_, i) => T.todo.execute("x", { action: "create", taskId: tid, title: `并发待办 ${i}` })),
	]);
	const rejected = results.filter((r) => r.status === "rejected");
	check("C1 并行写全部成功（串行化事务）", rejected.length === 0, JSON.stringify(rejected.map((r) => (r as PromiseRejectedResult).reason?.message?.slice(0, 60))));
	check("C2 无丢失写（30 日志 + 10 待办全在）", (await T.log.execute("x", { action: "query", taskId: tid, type: "conc", limit: 50 })).details.total === 30 && (await T.todo.execute("x", { action: "list", taskId: tid })).details.items.length === 10);
	// 同一待办的并发状态竞争：一个成功，其余乐观版本冲突或顺序成功，不产生中间态损坏
	const todoId = (await T.todo.execute("x", { action: "list", taskId: tid })).details.items[0].todoId;
	const races = await Promise.allSettled(Array.from({ length: 8 }, () => T.todo.execute("x", { action: "setStatus", todoId, status: "in_progress" })));
	check("C3 并发版本竞争不损坏（reconcile 后一致）", (await T.todo.execute("x", { action: "get", todoId })).details.todo.status === "in_progress", JSON.stringify(races.filter((r) => r.status === "rejected").length));
	await store.close();
	// 重开验证落盘完整
	const store2 = new TaskStore({ dataDir: path.join(base, "c-data"), workspaceRoot: ws });
	check("C4 重开后数据完整", store2.docView.tasks.length === 1 && store2.docView.logs.filter((l) => l.type === "conc").length === 30);
	await store2.close();
}

section("D. 双实例同 dataDir：原子改名保证文件始终可解析");
{
	const d = path.join(base, "d-data");
	const sa = new TaskStore({ dataDir: d, workspaceRoot: ws });
	const sb = new TaskStore({ dataDir: d, workspaceRoot: ws });
	const Ta = createTaskTools({ store: sa });
	const Tb = createTaskTools({ store: sb });
	await Ta.definition.execute("x", { action: "create", title: "A 写入", goal: "g" });
	await Tb.definition.execute("x", { action: "create", title: "B 写入", goal: "g" });
	await sa.close();
	await sb.close();
	const raw = fs.readFileSync(path.join(d, "tasks.json"), "utf8");
	let parsed: { tasks: Array<{ definition: { title: string } }> } | undefined;
	try {
		parsed = JSON.parse(raw);
	} catch {
		/* 保持 undefined */
	}
	check("D1 文件始终是完整合法 JSON（tmp+rename 原子性）", parsed !== undefined);
	check("D2 不产生损坏隔离文件", !fs.readdirSync(d).some((f) => f.includes(".corrupt.")), JSON.stringify(fs.readdirSync(d)));
	// 后写覆盖先写（last-write-wins，如实断言，不宣称合并）
	const reopened = new TaskStore({ dataDir: d, workspaceRoot: ws });
	check("D3 后写实例的视图胜出（非合并，已知限制）", reopened.docView.tasks.some((t) => t.definition.title === "B 写入"), JSON.stringify(reopened.docView.tasks.map((t) => t.definition.title)));
	await reopened.close();
}

section("X. 损坏处理");
{
	// 垃圾字节
	const d1 = path.join(base, "x1-data");
	fs.mkdirSync(d1, { recursive: true });
	fs.writeFileSync(path.join(d1, "tasks.json"), "\x00\x01garbage{{{not json");
	let recovered = false;
	let s1: TaskStore | undefined;
	try {
		s1 = new TaskStore({ dataDir: d1, workspaceRoot: ws });
		recovered = true;
	} catch {
		recovered = false;
	}
	check("X1 垃圾文件→隔离并以空文档启动", recovered === true && s1!.docView.tasks.length === 0);
	check("X2 原文件被隔离为 .corrupt.*", fs.readdirSync(d1).some((f) => f.includes(".corrupt.")), JSON.stringify(fs.readdirSync(d1)));
	check("X3 隔离后可正常使用", typeof (await createTaskTools({ store: s1! }).definition.execute("x", { action: "create", title: "重建", goal: "g" })).details.task.taskId === "string");
	await s1!.close();
	// 截断（半行 JSON）
	const d2 = path.join(base, "x2-data");
	fs.mkdirSync(d2, { recursive: true });
	const s2w = new TaskStore({ dataDir: d2, workspaceRoot: ws });
	const T2w = createTaskTools({ store: s2w });
	await T2w.definition.execute("x", { action: "create", title: "截断前", goal: "g" });
	await s2w.close();
	const raw = fs.readFileSync(path.join(d2, "tasks.json"), "utf8");
	fs.writeFileSync(path.join(d2, "tasks.json"), raw.slice(0, Math.floor(raw.length / 2)));
	const s2r = new TaskStore({ dataDir: d2, workspaceRoot: ws });
	check("X4 截断文件→隔离重启，不静默丢数据", s2r.docView.tasks.length === 0 && fs.readdirSync(d2).some((f) => f.includes(".corrupt.")));
	await s2r.close();
	// 未来 schema
	const d3 = path.join(base, "x3-data");
	fs.mkdirSync(d3, { recursive: true });
	fs.writeFileSync(path.join(d3, "tasks.json"), JSON.stringify({ schemaVersion: 99, tasks: [], todos: [], logs: [], checkpoints: [], artifacts: [], dependencies: [], asks: [], approvals: [], idempotency: [], retryAttempts: [] }));
	let refused = "";
	try {
		const s3 = new TaskStore({ dataDir: d3, workspaceRoot: ws });
		refused = "STARTED";
		await s3.close();
	} catch (e) {
		refused = e instanceof TaskError ? e.kind : String(e).slice(0, 60);
	}
	check("X5 未来 schemaVersion 拒绝启动（不猜测升级）", refused === "store-corrupt", refused);
}

section("R. 重启扫描：deadline/幂等/询问/审批");
{
	const d = path.join(base, "r-data");
	const s1 = new TaskStore({ dataDir: d, workspaceRoot: ws });
	const T1 = createTaskTools({ store: s1 });
	const tRun = (await T1.definition.execute("x", { action: "create", title: "重启时运行中", goal: "g" })).details.task.taskId;
	await T1.status.execute("x", { action: "transition", taskId: tRun, to: "ready" });
	await T1.status.execute("x", { action: "transition", taskId: tRun, to: "running" });
	const tExpired = (await T1.definition.execute("x", { action: "create", title: "截止已过", goal: "g" })).details.task.taskId;
	await T1.status.execute("x", { action: "transition", taskId: tExpired, to: "ready" });
	await T1.status.execute("x", { action: "transition", taskId: tExpired, to: "running" });
	await T1.timeout.execute("x", { action: "set", taskId: tExpired, timeoutMs: 50 });
	await sleep(80);
	await T1.idempotency.execute("x", { action: "begin", taskId: tRun, operationId: "op-r", key: "k-r", fingerprint: {} });
	await T1.ask.execute("x", { action: "create", taskId: tRun, questions: [{ text: "重启前问", kind: "text" }], timeoutMs: 1000 });
	await T1.approval.execute("x", { action: "create", taskId: tRun, operation: "op", params: {}, ttlMs: 1000 });
	await sleep(1100);
	await s1.close();
	const s2 = new TaskStore({ dataDir: d, workspaceRoot: ws });
	const T2 = createTaskTools({ store: s2 });
	check("R1 running→suspended", (await T2.status.execute("x", { action: "get", taskId: tRun })).details.status === "suspended");
	check("R2 重启时过 deadline→failed", (await T2.status.execute("x", { action: "get", taskId: tExpired })).details.status === "failed");
	check("R3 未完成不标成功", (await T2.status.execute("x", { action: "get", taskId: tRun })).details.status !== "completed" && (await T2.status.execute("x", { action: "get", taskId: tExpired })).details.status !== "completed");
	check("R4 幂等 in_progress→unknown", s2.docView.idempotency.every((r) => r.status !== "in_progress"));
	check("R5 过期询问→timed_out", s2.docView.asks.every((a) => a.status !== "pending"));
	check("R6 过期审批→expired", s2.docView.approvals.every((a) => a.status !== "pending"));
	await s2.close();
}

section("L. 定时器/监听/控制器泄漏");
{
	const store = new TaskStore({ dataDir: path.join(base, "l-data"), workspaceRoot: ws });
	const T = createTaskTools({ store });
	const ids: string[] = [];
	for (let i = 0; i < 40; i++) {
		const tid = (await T.definition.execute("x", { action: "create", title: `泄漏 ${i}`, goal: "g" })).details.task.taskId;
		ids.push(tid);
		await T.timeout.execute("x", { action: "set", taskId: tid, timeoutMs: 60_000 }); // 挂 40 个 deadline 定时器
	}
	const timersArmed = (store as unknown as { timers: Set<unknown> }).timers.size;
	check("L1 deadline 定时器已挂载", timersArmed >= 40, String(timersArmed));
	// 触发取消（abort controller 建立）再确认（release）
	const tid0 = ids[0];
	await T.status.execute("x", { action: "transition", taskId: tid0, to: "ready" });
	await T.status.execute("x", { action: "transition", taskId: tid0, to: "running" });
	await T.cancellation.execute("x", { action: "request", taskId: tid0 });
	await T.cancellation.execute("x", { action: "confirm", taskId: tid0 });
	check("L2 确认取消后控制器释放", !(store as unknown as { controllers: Map<string, unknown> }).controllers.has(tid0));
	// waitFor 泄漏：3 个并发长等待在窗口后全部以 timeout 收敛（不悬挂）
	const t3 = (await T.definition.execute("x", { action: "create", title: "等待泄漏", goal: "g" })).details.task.taskId;
	const ask = await T.ask.execute("x", { action: "create", taskId: t3, questions: [{ text: "没人回答", kind: "text" }] });
	const t0 = Date.now();
	const w = await T.ask.execute("x", { action: "wait", askId: ask.details.askId, timeoutMs: 300 });
	check("L3 waitFor 超时收敛（<1.5s）", Date.now() - t0 < 1_500 && w.details.status === "pending", JSON.stringify(w.details.status));
	await store.close();
	check("L4 close 后定时器全清", (store as unknown as { timers: Set<unknown> }).timers.size === 0);
	check("L5 close 后控制器全清", (store as unknown as { controllers: Map<string, unknown> }).controllers.size === 0);
	// 进程能正常退出（无 ref 泄漏悬挂）由 bash timeout 兜底验证
}

section("N. 无无限循环：重试上限/重试等待取消响应/深分支");
{
	const store = new TaskStore({ dataDir: path.join(base, "n-data"), workspaceRoot: ws });
	const T = createTaskTools({ store });
	const tid = (await T.definition.execute("x", { action: "create", title: "有界性", goal: "g" })).details.task.taskId;
	// 默认策略下永久失败 → 调用次数有界（maxAttempts 默认 3）
	let calls = 0;
	const t0 = Date.now();
	await executeWithRetry(store, {
		taskId: tid,
		operation: "always-fail",
		policy: { initialDelayMs: 1, backoffCoefficient: 1, maxDelayMs: 2 },
		fn: async () => {
			calls++;
			throw new TaskError("timeout", "EAGAIN busy");
		},
	}).catch(() => undefined);
	check("N1 默认策略有界（3 次、<2s）", calls === 3 && Date.now() - t0 < 2_000, `calls=${calls} ms=${Date.now() - t0}`);
	// 取消能打断重试等待（不无限退避）
	store.abortTask(tid, new Error("外部取消"));
	let calls2 = 0;
	const t1 = Date.now();
	await executeWithRetry(store, {
		taskId: tid,
		operation: "abortable",
		signal: store.signalFor(tid),
		policy: { maxAttempts: 10, initialDelayMs: 50, backoffCoefficient: 5, maxDelayMs: 60_000 },
		fn: async () => {
			calls2++;
			throw new TaskError("timeout", "ETIMEDOUT");
		},
	}).catch(() => undefined);
	check("N2 取消立即打断重试等待（<1s）", Date.now() - t1 < 1_000 && calls2 === 1, `calls=${calls2} ms=${Date.now() - t1}`);
	// 委派深度上限拒绝而非栈溢出
	const p = (await T.definition.execute("x", { action: "create", title: "深度", goal: "g" })).details.task.taskId;
	await T.definition.execute("x", { action: "update", taskId: p, patch: { resourceLimits: { maxDelegationDepth: 2 } } });
	const c1 = (await T.delegate.execute("x", { action: "create", parentTaskId: p, goal: "L1" })).details.taskId;
	const c2 = (await T.delegate.execute("x", { action: "create", parentTaskId: c1, goal: "L2" })).details.taskId;
	check("N3 深度 3 被拒（quota）", (await kindOf(() => T.delegate.execute("x", { action: "create", parentTaskId: c2, goal: "L3" }))) === "quota");
	await store.close();
}

console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
