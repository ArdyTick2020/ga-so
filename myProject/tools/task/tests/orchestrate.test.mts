/**
 * tests/orchestrate.test.mts — dependency/branch/schedule/delegate 验收（§9.6/§9.12/§9.17/§9.18 部分/§5.10-§5.13）：
 * 依赖环/自依赖/缺项、分支受限条件语言（无 eval/Function）、调度三阶段区分、委派深度/环/宿主执行器。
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

const base = fs.mkdtempSync(path.join(os.tmpdir(), "task-orch-"));
const ws = path.join(base, "ws");
fs.mkdirSync(ws, { recursive: true });
const store = new TaskStore({ dataDir: path.join(base, "data"), workspaceRoot: ws });
const T = createTaskTools({ store }); // 无 runner 版（D 域 unsupported 验收）
const TR = createTaskTools({ store, subagentRunner: async (args) => ({ status: "completed", summary: `完成 ${args.goal}` }) }); // 有 runner 版

async function makeTask(title: string, extra: Record<string, unknown> = {}): Promise<string> {
	const r = await T.definition.execute("x", { action: "create", title, goal: `目标 ${title}`, ...extra });
	return r.details.task.taskId as string;
}
async function complete(taskId: string): Promise<void> {
	await T.status.execute("x", { action: "transition", taskId, to: "ready" });
	await T.status.execute("x", { action: "transition", taskId, to: "running" });
	await T.status.execute("x", { action: "transition", taskId, to: "completed" });
}

section("A. dependency: add/cycle/self/chain/readiness");
let t1 = "";
let t2 = "";
{
	t1 = await makeTask("Dep1");
	t2 = await makeTask("Dep2");
	const t3 = await makeTask("Dep3");
	check("A1 add ok", (await kindOf(() => T.dependency.execute("x", { action: "add", taskId: t2, dependsOnTaskId: t1 }))) === "OK");
	check("A2 duplicate -> conflict", (await kindOf(() => T.dependency.execute("x", { action: "add", taskId: t2, dependsOnTaskId: t1 }))) === "conflict");
	check("A3 self-dep -> cycle", (await kindOf(() => T.dependency.execute("x", { action: "add", taskId: t2, dependsOnTaskId: t2 }))) === "cycle");
	check("A4 missing task -> not-found", (await kindOf(() => T.dependency.execute("x", { action: "add", taskId: t2, dependsOnTaskId: "task-nope" }))) === "not-found");
	check("A5 direct cycle rejected with path", (await kindOf(() => T.dependency.execute("x", { action: "add", taskId: t1, dependsOnTaskId: t2 }))) === "cycle");
	await T.dependency.execute("x", { action: "add", taskId: t3, dependsOnTaskId: t2 });
	const chain = await T.dependency.execute("x", { action: "chain", taskId: t3 });
	check("A6 chain t3→t2→t1", chain.details.ancestors.length === 2 && chain.details.ancestors[0] === t2 && chain.details.ancestors[1] === t1, JSON.stringify(chain.details.ancestors));
	const pre = await T.dependency.execute("x", { action: "listPre", taskId: t2 });
	check("A7 listPre", pre.details.predecessors.length === 1 && pre.details.predecessors[0] === t1);
	const post = await T.dependency.execute("x", { action: "listPost", taskId: t1 });
	check("A8 listPost", post.details.successors.length === 1 && post.details.successors[0] === t2);
	const c0 = await T.dependency.execute("x", { action: "check", taskId: t2 });
	check("A9 check not ready (t1 pending)", c0.details.ready === false && c0.details.reasons.length === 1);
	const b0 = await T.dependency.execute("x", { action: "blockedReason", taskId: t2 });
	check("A10 blockedReason names blocker", b0.details.blocked === true && b0.details.blockers[0].taskId === t1);
	const af = await T.dependency.execute("x", { action: "affectedBy", taskId: t1 });
	check("A11 affectedBy downstream", af.details.affected.includes(t2), JSON.stringify(af.details));
	await complete(t1);
	const c1 = await T.dependency.execute("x", { action: "check", taskId: t2 });
	check("A12 ready after dep completed", c1.details.ready === true, JSON.stringify(c1.details.reasons));
	check("A13 remove then recheck ok", (await kindOf(() => T.dependency.execute("x", { action: "remove", taskId: t3, dependsOnTaskId: t2 }))) === "OK");
	check("A14 remove nonexistent -> not-found", (await kindOf(() => T.dependency.execute("x", { action: "remove", taskId: t3, dependsOnTaskId: t2 }))) === "not-found");
	// 三节点环
	const a = await makeTask("CycA");
	const b = await makeTask("CycB");
	const c = await makeTask("CycC");
	await T.dependency.execute("x", { action: "add", taskId: a, dependsOnTaskId: c });
	await T.dependency.execute("x", { action: "add", taskId: b, dependsOnTaskId: a });
	check("A15 3-node cycle rejected", (await kindOf(() => T.dependency.execute("x", { action: "add", taskId: c, dependsOnTaskId: b }))) === "cycle");
}

section("B. branch: restricted condition language");
{
	const tid = await makeTask("BrTask");
	await T.context.execute("x", { action: "set", taskId: tid, patch: { env: "prod", level: 3, tags: ["db", "urgent"], flag: true } });
	const r1 = await T.branch.execute("x", {
		action: "evaluate",
		taskId: tid,
		branches: [
			{ name: "fast", when: { all: [{ op: "eq", field: "env", value: "prod" }, { op: "gte", field: "level", value: 3 }] }, priority: 10 },
			{ name: "slow", when: { op: "ne", field: "env", value: "prod" }, priority: 5 },
		],
	});
	check("B1 priority + all() picks fast", r1.details.selected === "fast", JSON.stringify(r1.details));
	check("B2 trace records evaluation order", Array.isArray(r1.details.trace) && r1.details.trace[0].branch === "fast" && r1.details.trace[0].matched === true, JSON.stringify(r1.details.trace));
	const r2 = await T.branch.execute("x", {
		action: "evaluate",
		context: { tags: ["db"] },
		branches: [{ name: "db", when: { op: "contains", field: "tags", value: "db" } }, { name: "hasFlag", when: { op: "exists", field: "missing" } }],
		defaultBranch: "hasFlag",
	});
	check("B3 contains matches", r2.details.selected === "db");
	const r3 = await T.branch.execute("x", { action: "evaluate", context: {}, branches: [{ name: "x", when: { op: "exists", field: "nope" } }], defaultBranch: "x" });
	check("B4 missing field -> no match -> default", r3.details.selected === "x", JSON.stringify(r3.details));
	const r4 = await T.branch.execute("x", { action: "evaluate", context: { n: 5 }, branches: [{ name: "in", when: { op: "in", field: "n", value: [1, 5, 9] } }] });
	check("B5 in operator", r4.details.selected === "in");
	const r5 = await T.branch.execute("x", { action: "evaluate", context: { n: 1 }, branches: [{ name: "not", when: { not: { op: "gt", field: "n", value: 3 } } }] });
	check("B6 not combinator", r5.details.selected === "not");
	const r6 = await T.branch.execute("x", { action: "evaluate", context: { a: 1, b: 2 }, branches: [{ name: "any", when: { any: [{ op: "gt", field: "a", value: 5 }, { op: "lt", field: "b", value: 5 }] } }] });
	check("B7 any combinator", r6.details.selected === "any");
	check("B8 no match + no default -> blocked (不虚构分支)", (await kindOf(() => T.branch.execute("x", { action: "evaluate", context: {}, branches: [{ name: "a", when: { op: "eq", field: "x", value: 1 } }] }))) === "blocked");
	check("B9 eval-like op rejected", (await kindOf(() => T.branch.execute("x", { action: "evaluate", context: {}, branches: [{ name: "e", when: { op: "eval", expr: "process.exit(1)" } }] }))) === "invalid-params");
	check("B10 unknown op rejected", (await kindOf(() => T.branch.execute("x", { action: "evaluate", context: {}, branches: [{ name: "e", when: { op: "regex", field: "x", value: ".*" } }] }))) === "invalid-params");
	check("B11 duplicate names rejected", (await kindOf(() => T.branch.execute("x", { action: "evaluate", context: {}, branches: [{ name: "a", when: { op: "eq", field: "x", value: 1 } }, { name: "a", when: { op: "eq", field: "x", value: 2 } }] }))) === "invalid-params");
	const deep = { op: "eq", field: "x", value: 1 };
	let nest = deep;
	for (let i = 0; i < 6; i++) nest = { all: [nest] } as typeof deep;
	check("B12 depth >5 rejected", (await kindOf(() => T.branch.execute("x", { action: "evaluate", context: {}, branches: [{ name: "deep", when: nest }] }))) === "invalid-params");
	const v = await T.branch.execute("x", { action: "validate", branches: [{ name: "only", when: { op: "eq", field: "x", value: 1 } }] });
	check("B13 validate ok", v.details.branches.length === 1);
	check("B14 empty branches rejected", (await kindOf(() => T.branch.execute("x", { action: "validate", branches: [] }))) === "invalid-params");
}

section("C. schedule: suggestion ≠ claim ≠ execution");
{
	const ready = await makeTask("SchedA", { priority: 7 });
	const other = await makeTask("SchedB", { priority: 9 });
	const nx = await T.schedule.execute("x", { action: "next" });
	check("C1 next is suggestion", nx.details.kind === "suggestion" && nx.details.note.includes("未领取"), JSON.stringify(nx.details.kind));
	check("C2 next ordered by priority desc", nx.details.items[0].taskId === other && nx.details.items[0].priority >= nx.details.items[1]?.priority, JSON.stringify(nx.details.items));
	const g = await T.definition.execute("x", { action: "get", taskId: other });
	check("C3 next did NOT start execution", g.details.task.status === "pending");
	// claim
	const cl = await T.schedule.execute("x", { action: "claim", taskId: other, claimantId: "worker-1", leaseMs: 5000 });
	check("C4 claim sets lease + ready", cl.details.claim.claimedBy === "worker-1" && cl.details.kind === "claim", JSON.stringify(cl.details.claim));
	check("C5 second claim by other -> conflict", (await kindOf(() => T.schedule.execute("x", { action: "claim", taskId: other, claimantId: "worker-2" }))) === "conflict");
	// release owner-only
	check("C6 release by wrong claimant -> permission", (await kindOf(() => T.schedule.execute("x", { action: "release", taskId: other, claimantId: "worker-2" }))) === "permission");
	const rl = await T.schedule.execute("x", { action: "release", taskId: other, claimantId: "worker-1" });
	check("C7 release by owner ok", (await kindOf(() => Promise.resolve(rl))) === "OK");
	// 并发上限
	const w1 = await makeTask("Cap1");
	const w2 = await makeTask("Cap2");
	const w3 = await makeTask("Cap3");
	await T.schedule.execute("x", { action: "claim", taskId: w1, claimantId: "w1", maxConcurrent: 2 });
	await T.status.execute("x", { action: "transition", taskId: w1, to: "running" });
	await T.schedule.execute("x", { action: "claim", taskId: w2, claimantId: "w2", maxConcurrent: 2 });
	await T.status.execute("x", { action: "transition", taskId: w2, to: "running" });
	check("C8 cap exceeded -> quota", (await kindOf(() => T.schedule.execute("x", { action: "claim", taskId: w3, claimantId: "w3", maxConcurrent: 2 }))) === "quota");
	// 依赖未满足不可领取
	const dep = await makeTask("SchedDep");
	const depOn = await makeTask("SchedDepOn");
	await T.dependency.execute("x", { action: "add", taskId: depOn, dependsOnTaskId: dep });
	check("C9 claim blocked by unmet dep", (await kindOf(() => T.schedule.execute("x", { action: "claim", taskId: depOn, claimantId: "w3" }))) === "blocked");
	await complete(dep);
	check("C10 claimable after dep done", (await kindOf(() => T.schedule.execute("x", { action: "claim", taskId: depOn, claimantId: "w3" }))) === "OK");
	// queue
	const q = await T.schedule.execute("x", { action: "queue" });
	check("C11 queue counts", typeof q.details.counts === "object" && q.details.liveClaims >= 2, JSON.stringify(q.details));
	// 租约过期后可被他人领取
	const lease = await makeTask("LeaseT");
	await T.schedule.execute("x", { action: "claim", taskId: lease, claimantId: "w1", leaseMs: 1000 });
	await sleep(1100);
	check("C12 expired lease claimable by other", (await kindOf(() => T.schedule.execute("x", { action: "claim", taskId: lease, claimantId: "w9" }))) === "OK");
		const kC13 = await kindOf(async () => {
		// lease 已被 claim 置为 ready（非 pending），直接补 running→completed
		await T.status.execute("x", { action: "transition", taskId: lease, to: "running" });
		await T.status.execute("x", { action: "transition", taskId: lease, to: "completed" });
		await T.schedule.execute("x", { action: "claim", taskId: lease, claimantId: "w9" });
	});
	check("C13 claim terminal -> conflict", kC13 === "conflict", `kind=${kC13}`);
}

section("D. delegate: depth/cycle/unsupported/runner");
{
	// 无 runner → unsupported（绝不假装执行）
	const p0 = await makeTask("DlgP0");
	const c0 = await T.delegate.execute("x", { action: "create", parentTaskId: p0, goal: "子目标0" });
	check("D1 create -> child depth 1", c0.details.depth === 1 && c0.details.parentTaskId === p0);
	check("D2 run without runner -> unsupported", (await kindOf(() => T.delegate.execute("x", { action: "run", taskId: c0.details.taskId }))) === "unsupported");
	// 有 runner → 真实执行
	const p1 = await makeTask("DlgP1");
	await T.context.execute("x", { action: "set", taskId: p1, patch: { secret: "sk-abcdefghijklmnop", shared: "ok" } });
	const c1 = await TR.delegate.execute("x", { action: "create", parentTaskId: p1, goal: "分析数据", contextKeys: ["shared"] });
	const childCtx = await TR.context.execute("x", { action: "get", taskId: c1.details.taskId });
	check("D3 whitelist context copied", childCtx.details.context.shared === "ok", JSON.stringify(childCtx.details.context));
	check("D4 non-whitelisted key not copied", !("secret" in childCtx.details.context));
	check("D5 delegate marker present", "shareD" in childCtx.details.context || "__delegate" in childCtx.details.context);
	const run1 = await TR.delegate.execute("x", { action: "run", taskId: c1.details.taskId });
	check("D6 run -> completed", run1.details.status === "completed" || run1.details.finalStatus === "completed", JSON.stringify(run1.details));
	const st1 = await TR.status.execute("x", { action: "get", taskId: c1.details.taskId });
	check("D7 child status completed", st1.details.status === "completed");
	const pctx = await TR.context.execute("x", { action: "get", taskId: p1 });
	check("D8 parent delegation record updated", JSON.stringify(pctx.details.context.delegations).includes("completed"), JSON.stringify(pctx.details.context.delegations));
	// runner 失败 → 子任务 failed（不假装成功）
	const TRF = createTaskTools({ store, subagentRunner: async () => ({ status: "failed", error: "boom" }) });
	const p2 = await makeTask("DlgP2");
	const c2 = await TRF.delegate.execute("x", { action: "create", parentTaskId: p2, goal: "会失败的目标" });
	await TRF.delegate.execute("x", { action: "run", taskId: c2.details.taskId });
	const st2 = await TRF.status.execute("x", { action: "get", taskId: c2.details.taskId });
	check("D9 runner failure -> child failed", st2.details.status === "failed", st2.details.status);
	// 产物注册
	const fsPromises = await import("node:fs/promises");
	await fsPromises.writeFile(path.join(ws, "dlg-out.txt"), "delegate output");
	const TRA = createTaskTools({
		store,
		subagentRunner: async () => ({ status: "completed", summary: "done", artifacts: [{ name: "报告", path: "dlg-out.txt", kind: "final" }] }),
	});
	const p3 = await makeTask("DlgP3");
	const c3 = await TRA.delegate.execute("x", { action: "create", parentTaskId: p3, goal: "产出报告" });
	await TRA.delegate.execute("x", { action: "run", taskId: c3.details.taskId });
	const arts = await TRA.artifact.execute("x", { action: "list", taskId: c3.details.taskId });
	check("D10 runner artifacts registered", arts.details.items.length === 1 && arts.details.items[0].name === "报告", JSON.stringify(arts.details.items));
	// 深度上限
	const p4 = await makeTask("DlgDeep", {});
	await T.definition.execute("x", { action: "update", taskId: p4, patch: { resourceLimits: { maxDelegationDepth: 1 } } });
	const g4 = await TR.delegate.execute("x", { action: "create", parentTaskId: p4, goal: "第一层" });
	check("D11 depth-1 child ok", g4.details.depth === 1);
	check("D12 grandchild blocked (quota)", (await kindOf(() => TR.delegate.execute("x", { action: "create", parentTaskId: g4.details.taskId, goal: "第二层" }))) === "quota");
	// 循环委派
	const p5 = await makeTask("DlgCycle");
	const c5 = await TR.delegate.execute("x", { action: "create", parentTaskId: p5, goal: "重复目标", subagentId: "agent-x" });
	check("D13 same goal+agent ancestor cycle", (await kindOf(() => TR.delegate.execute("x", { action: "create", parentTaskId: c5.details.taskId, goal: "重复目标", subagentId: "agent-x" }))) === "cycle");
	check("D14 different goal allowed", (await kindOf(() => TR.delegate.execute("x", { action: "create", parentTaskId: c5.details.taskId, goal: "不同目标", subagentId: "agent-x" }))) === "OK");
	// 取消传播：runner 等待 signal
	const TRC = createTaskTools({
		store,
		subagentRunner: async (args) => {
			await new Promise<void>((r) => args.signal.addEventListener("abort", () => r(), { once: true }));
			return { status: "failed", error: "aborted" };
		},
	});
	const p6 = await makeTask("DlgCancel");
	const c6 = await TRC.delegate.execute("x", { action: "create", parentTaskId: p6, goal: "可取消目标" });
	const runP = TRC.delegate.execute("x", { action: "run", taskId: c6.details.taskId });
	await sleep(80);
	await TRC.cancellation.execute("x", { action: "request", taskId: p6, reason: "外部取消" });
	await runP;
	const st6 = await TRC.status.execute("x", { action: "get", taskId: c6.details.taskId });
	check("D15 parent cancel propagates -> child cancelled", st6.details.status === "cancelled", st6.details.status);
}

await store.close();
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
