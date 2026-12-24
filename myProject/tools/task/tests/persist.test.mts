/**
 * tests/persist.test.mts — checkpoint/recovery/artifact 验收（§9.8/§9.9/§9.16/§5.9/§5.16）：
 * 检查点链+完整性哈希、恢复前置检查（依赖/取消/次数上限/审批）、failed→pending 仅内部通道、
 * 产物元数据-only、workspace 越界/软链逃逸拒绝。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createTaskTools, createTaskStore } from "../bin.ts";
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

const base = fs.mkdtempSync(path.join(os.tmpdir(), "task-persist-"));
const ws = path.join(base, "ws");
fs.mkdirSync(ws, { recursive: true });
const dataDir = path.join(base, "data");
const store = new TaskStore({ dataDir, workspaceRoot: ws });
const T = createTaskTools({ store });

async function makeTask(title: string): Promise<string> {
	const r = await T.definition.execute("x", { action: "create", title, goal: `目标 ${title}` });
	return r.details.task.taskId as string;
}
async function fail(taskId: string): Promise<void> {
	await T.status.execute("x", { action: "transition", taskId, to: "ready" });
	await T.status.execute("x", { action: "transition", taskId, to: "running" });
	await T.status.execute("x", { action: "transition", taskId, to: "failed", reason: "模拟失败" });
}

section("A. checkpoint: chain + integrity + redaction");
let ck1 = "";
{
	const tid = await makeTask("CkTask");
	await T.context.execute("x", { action: "set", taskId: tid, patch: { env: "prod", apiKey: "sk-abcdefghijklmnop", nested: { deep: true } } });
	await T.todo.execute("x", { action: "create", taskId: tid, title: "步骤一" });
	const c1 = await T.checkpoint.execute("x", { action: "create", taskId: tid, label: "开工前" });
	ck1 = c1.details.checkpoint.checkpointId;
	check("A1 create -> checkpointId（视图不含 payload/integrity）", typeof ck1 === "string" && !("integrity" in c1.details.checkpoint));
	const g1 = await T.checkpoint.execute("x", { action: "get", taskId: tid, checkpointId: ck1 });
	check("A2 secret redacted in payload", JSON.stringify(g1.details.payload).includes("[REDACTED]") && !JSON.stringify(g1.details.payload).includes("sk-abcdefghijklmnop"), JSON.stringify(g1.details.payload).slice(0, 120));
	check("A3 todos snapshot", g1.details.payload.todos.length === 1 && g1.details.payload.completedSteps.length === 0);
	const c2 = await T.checkpoint.execute("x", { action: "create", taskId: tid, label: "第二次" });
	check("A4 parent chain", c2.details.checkpoint.parentCheckpointId === ck1);
	const v = await T.checkpoint.execute("x", { action: "verify", checkpointId: ck1 });
	check("A5 verify ok", v.details.valid === true, JSON.stringify(v.details));
	const l = await T.checkpoint.execute("x", { action: "list", taskId: tid });
	check("A6 list 2 ordered", l.details.items.length === 2 && l.details.items[0].checkpointId === ck1);
	check("A7 get latest", (await T.checkpoint.execute("x", { action: "get", taskId: tid })).details.checkpoint.checkpointId === c2.details.checkpoint.checkpointId);
	check("A8 get specific id", (await T.checkpoint.execute("x", { action: "get", taskId: tid, checkpointId: ck1 })).details.checkpoint.label === "开工前");
	check("A9 verify missing -> not-found", (await kindOf(() => T.checkpoint.execute("x", { action: "verify", checkpointId: "ckpt-nope" }))) === "not-found");
	const t2 = await makeTask("CkTerm");
	await fail(t2);
	const ckF = await T.checkpoint.execute("x", { action: "create", taskId: t2, label: "失败时快照" });
	check("A10 checkpoint on failed allowed（恢复需要）", typeof ckF.details.checkpoint.checkpointId === "string");
	// 篡改检测
	const rec = store.docView.checkpoints.find((c) => c.checkpointId === ck1)!;
	(rec.payload as { context: Record<string, unknown> }).context.env = "dev";
	check("A11 tampered payload verify fails", (await T.checkpoint.execute("x", { action: "verify", checkpointId: ck1 })).details.valid === false);
	check("A12 get tampered -> store-corrupt", (await kindOf(() => T.checkpoint.execute("x", { action: "get", taskId: tid, checkpointId: ck1 }))) === "store-corrupt");
}

section("B. recovery: pre-checks + execute");
{
	const tid = await makeTask("RecTask");
	await T.context.execute("x", { action: "set", taskId: tid, patch: { phase: 2 } });
	await T.todo.execute("x", { action: "create", taskId: tid, title: "已完成步", weight: 1 });
	await T.checkpoint.execute("x", { action: "create", taskId: tid });
	// 推进上下文与 todo（证明恢复会还原）
	await T.context.execute("x", { action: "set", taskId: tid, patch: { phase: 99, extra: "污染" } });
	const todos = (await T.todo.execute("x", { action: "list", taskId: tid })).details.items;
	await T.todo.execute("x", { action: "setStatus", todoId: todos[0].todoId, status: "completed" });
	await fail(tid);
	const cand = await T.recovery.execute("x", { action: "candidates" });
	check("B1 candidates include failed", cand.details.items.some((i: { taskId: string }) => i.taskId === tid), JSON.stringify(cand.details.items));
	const plan = await T.recovery.execute("x", { action: "plan", taskId: tid });
	check("B2 plan has no blockers", Array.isArray(plan.details.blockers) && plan.details.blockers.length === 0, JSON.stringify(plan.details.blockers));
	const ex = await T.recovery.execute("x", { action: "execute", taskId: tid });
	check("B3 execute -> pending", ex.details.status === "pending" && ex.details.recoveryCount === 1, JSON.stringify(ex.details));
	const g = await T.definition.execute("x", { action: "get", taskId: tid });
	check("B4 recoveryCount exposed by recovery details", ex.details.recoveryCount === 1);
	const ctx = await T.context.execute("x", { action: "get", taskId: tid });
	check("B5 context restored from checkpoint", ctx.details.context.phase === 2 && !("extra" in ctx.details.context), JSON.stringify(ctx.details.context));
	const tds = (await T.todo.execute("x", { action: "list", taskId: tid })).details.items;
	check("B6 todo status restored (pending)", tds[0].status === "pending", tds[0].status);
	// failed 不可经 Status 工具复活（仅恢复内部通道）
	const tid2 = await makeTask("NoDirectRevive");
	await fail(tid2);
	check("B7 status tool cannot exit failed", (await kindOf(() => T.status.execute("x", { action: "transition", taskId: tid2, to: "pending" }))) === "invalid-transition");
	check("B8 recovery completed task blocked", (await kindOf(async () => { const t3 = await makeTask("DoneTask"); await T.status.execute("x", { action: "transition", taskId: t3, to: "ready" }); await T.status.execute("x", { action: "transition", taskId: t3, to: "running" }); await T.status.execute("x", { action: "transition", taskId: t3, to: "completed" }); await T.recovery.execute("x", { action: "execute", taskId: t3 }); })) === "blocked");
	// 次数上限
	const tid4 = await makeTask("RecLimit");
	await T.checkpoint.execute("x", { action: "create", taskId: tid4 });
	await fail(tid4);
	await T.definition.execute("x", { action: "update", taskId: tid4, patch: { resourceLimits: { maxRecoveries: 1 } } });
	await T.recovery.execute("x", { action: "execute", taskId: tid4 });
	await T.checkpoint.execute("x", { action: "create", taskId: tid4, label: "再次快照" });
	await fail(tid4);
	check("B9 recoveryCount exceeded -> blocked", (await kindOf(() => T.recovery.execute("x", { action: "execute", taskId: tid4 }))) === "blocked", JSON.stringify((await T.recovery.execute("x", { action: "plan", taskId: tid4 })).details.blockers));
	// 依赖未满足
	const dep = await makeTask("RecDep");
	const tid5 = await makeTask("RecBlocked");
	await T.dependency.execute("x", { action: "add", taskId: tid5, dependsOnTaskId: dep });
	await fail(tid5);
	const p5 = await T.recovery.execute("x", { action: "plan", taskId: tid5 });
	check("B10 plan lists dependency blocker", JSON.stringify(p5.details.blockers).includes(dep), JSON.stringify(p5.details.blockers));
	// allowNoCheckpoint
	const tid6 = await makeTask("NoCk");
	await fail(tid6);
	check("B11 execute without checkpoint blocked", (await kindOf(() => T.recovery.execute("x", { action: "execute", taskId: tid6 }))) === "blocked");
	const ex6 = await T.recovery.execute("x", { action: "execute", taskId: tid6, allowNoCheckpoint: true });
	check("B12 allowNoCheckpoint passes", ex6.details.status === "pending");
	// 过期待决审批阻断
	const tid7 = await makeTask("RecApproval");
	const ap7 = await T.approval.execute("x", { action: "create", taskId: tid7, operation: "op", params: { a: 1 }, ttlMs: 1000 });
	await fail(tid7);
	const p7 = await T.recovery.execute("x", { action: "plan", taskId: tid7 });
	check("B13 fresh pending approval not yet a blocker", Array.isArray(p7.details.blockers) && p7.details.blockers.length === 0, JSON.stringify(p7.details.blockers));
	const pR = await T.recovery.execute("x", { action: "plan", taskId: tid7, requireApprovalId: ap7.details.approvalId });
	check("B13b required-but-unapproved approval blocks plan", JSON.stringify(pR.details.blockers).includes("审批"), JSON.stringify(pR.details.blockers));
	await sleep(1100);
	check("B14 expired undecided approval still blocks", (await kindOf(() => T.recovery.execute("x", { action: "execute", taskId: tid7, allowNoCheckpoint: true }))) === "blocked");
	// 宿主裁决（对已过期审批被拒），惰性过期收敛后阻断解除
	const { decideApproval } = await import("../src/interact.ts");
	await kindOf(() => Promise.resolve(decideApproval(store, { approvalId: ap7.details.approvalId, decision: "rejected", decidedBy: "user-1" })));
	const ex7 = await T.recovery.execute("x", { action: "execute", taskId: tid7, allowNoCheckpoint: true });
	check("B15 after approval resolved recovery proceeds", ex7.details.status === "pending", JSON.stringify(ex7.details));
}

section("C. artifact: metadata-only + path safety");
{
	const tid = await makeTask("ArtTask");
	fs.writeFileSync(path.join(ws, "out.txt"), "hello artifact");
	const a1 = await T.artifact.execute("x", { action: "register", taskId: tid, name: "输出", path: "out.txt", kind: "final", description: "最终输出" });
	const artId = a1.details.artifactId;
	check("C1 register -> artifactId + sha256", typeof artId === "string" && a1.details.sha256.length === 64, JSON.stringify(a1.details));
	const g0 = await T.artifact.execute("x", { action: "get", artifactId: artId });
	check("C2 metadata only (no content in record)", !("content" in g0.details.artifact) && g0.details.artifact.path === "out.txt" && g0.details.artifact.sizeBytes === 14, JSON.stringify(g0.details.artifact));
	check("C3 register outside workspace rejected", (await kindOf(() => T.artifact.execute("x", { action: "register", taskId: tid, name: "x", path: "../outside.txt" }))) === "permission");
	// 软链逃逸
	const outsideDir = path.join(base, "outside");
	fs.mkdirSync(outsideDir, { recursive: true });
	fs.writeFileSync(path.join(outsideDir, "secret.txt"), "SECRET");
	fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(ws, "link.txt"));
	check("C4 symlink escape rejected", (await kindOf(() => T.artifact.execute("x", { action: "register", taskId: tid, name: "l", path: "link.txt" }))) === "permission");
	check("C5 absolute path outside rejected", (await kindOf(() => T.artifact.execute("x", { action: "register", taskId: tid, name: "a", path: "/etc/hosts" }))) === "permission");
	check("C6 missing file -> not-found", (await kindOf(() => T.artifact.execute("x", { action: "register", taskId: tid, name: "m", path: "nope.txt" }))) === "not-found");
	const g = await T.artifact.execute("x", { action: "get", artifactId: artId });
	check("C7 get by id returns metadata", g.details.artifact.name === "输出" && g.details.artifact.sha256.length === 64);
	const l = await T.artifact.execute("x", { action: "list", taskId: tid });
	check("C8 list", l.details.items.length === 1);
	const u = await T.artifact.execute("x", { action: "update", artifactId: artId, description: "更新描述" });
	check("C9 update accepted", u.details.artifactId === artId);
	const gU = await T.artifact.execute("x", { action: "get", artifactId: artId });
	check("C9b update description visible", gU.details.artifact.description === "更新描述");
	const v = await T.artifact.execute("x", { action: "verify", artifactId: artId });
	check("C10 verify ok", v.details.valid === true);
	fs.writeFileSync(path.join(ws, "out.txt"), "tampered!");
	check("C11 verify detects tamper", (await T.artifact.execute("x", { action: "verify", artifactId: artId })).details.valid === false);
	check("C12 get unknown -> not-found", (await kindOf(() => T.artifact.execute("x", { action: "get", artifactId: "art-nope" }))) === "not-found");
	// remove
	await T.artifact.execute("x", { action: "remove", artifactId: artId });
	check("C13 removed -> not-found", (await kindOf(() => T.artifact.execute("x", { action: "get", artifactId: artId }))) === "not-found");
}

section("D. checkpoint prune");
{
	const tid = await makeTask("PruneTask");
	for (let i = 0; i < 4; i++) await T.checkpoint.execute("x", { action: "create", taskId: tid, label: `ck${i}` });
	await T.checkpoint.execute("x", { action: "prune", taskId: tid, keepLatest: 2 });
	const l = await T.checkpoint.execute("x", { action: "list", taskId: tid });
	check("D1 prune keeps 2", l.details.items.length === 2, String(l.details.items.length));
	check("D2 keeps newest", l.details.items[l.details.items.length - 1].label === "ck3", JSON.stringify(l.details.items.map((i: { label: string }) => i.label)));
}

section("E. cross-restart: checkpoint 与恢复数据落盘");
{
	const store2 = createTaskStore({ dataDir, workspaceRoot: ws });
	const T2 = createTaskTools({ store: store2 });
	const anyCk = store2.docView.checkpoints.length > 0;
	check("E1 checkpoints persisted", anyCk, String(store2.docView.checkpoints.length));
	await store2.close();
}

await store.close();
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
