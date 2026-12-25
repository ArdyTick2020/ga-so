/**
 * tests/state.test.mts — definition/todo/status/context 验收（§9.2/9.5/9.6/9.10/9.18）。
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

const base = fs.mkdtempSync(path.join(os.tmpdir(), "task-state-"));
const ws = path.join(base, "ws");
fs.mkdirSync(ws, { recursive: true });
const dataDir = path.join(base, "data");
const store = new TaskStore({ dataDir, workspaceRoot: ws });
const T = createTaskTools({ store });

async function makeTask(title = "T1"): Promise<string> {
	const r = await T.definition.execute("x", { action: "create", title, goal: `目标 ${title}` });
	return r.details.task.taskId as string;
}

section("A. definition CRUD + validation");
{
	const t1 = await makeTask("Alpha");
	check("A1 create returns task pending", typeof t1 === "string" && t1.startsWith("task-"));
	const got = await T.definition.execute("x", { action: "get", taskId: t1 });
	check("A2 get definition v1", got.details.definition.version === 1 && got.details.definition.title === "Alpha");
	const upd = await T.definition.execute("x", { action: "update", taskId: t1, patch: { goal: "新目标", completionCriteria: ["c1"] } });
	check("A3 update bumps version", upd.details.definition.version === 2 && upd.details.definition.goal === "新目标");
	check("A4 invalid: missing goal", (await kindOf(() => T.definition.execute("x", { action: "create", title: "x" }))) === "invalid-params");
	check("A5 invalid: missing taskId on get", (await kindOf(() => T.definition.execute("x", { action: "get" }))) === "invalid-params");
	check("A6 not-found task", (await kindOf(() => T.definition.execute("x", { action: "get", taskId: "task-nope" }))) === "not-found");
	const list = await T.definition.execute("x", { action: "list", status: "pending" });
	check("A7 list pending", list.details.total === 1);
}

section("B. todo CRUD/batch/order/dedupe");
{
	const tid = await makeTask("TodoTask");
	const c1 = await T.todo.execute("x", { action: "create", taskId: tid, title: "First", priority: 5, weight: 2 });
	check("B1 create", c1.details.todo.title === "First" && c1.details.todo.status === "pending");
	check("B2 duplicate rejected", (await kindOf(() => T.todo.execute("x", { action: "create", taskId: tid, title: "first" }))) === "conflict");
	check("B3 duplicate allowed with flag", (await kindOf(() => T.todo.execute("x", { action: "create", taskId: tid, title: "First", allowDuplicate: true }))) === "OK");
	const dupAfter = (await T.todo.execute("x", { action: "list", taskId: tid })).details.items;
	const firstId = dupAfter[0].todoId;
	const st = await T.todo.execute("x", { action: "setStatus", todoId: firstId, status: "completed" });
	check("B4 setStatus + history", st.details.todo.status === "completed" && st.details.todo.version === 2);
	const hist = (await T.todo.execute("x", { action: "get", todoId: firstId })).details.history;
	check("B5 history entries", hist.length >= 2 && hist[hist.length - 1].detail === "completed");
	const batch = await T.todo.execute("x", { action: "batch", taskId: tid, items: [{ title: "B1" }, { title: "B2" }, { title: "B3" }] });
	check("B6 batch create 3", batch.details.items.length === 3);
	const ids = batch.details.items.map((i: { todoId: string }) => i.todoId);
	await T.todo.execute("x", { action: "reorder", taskId: tid, orderedTodoIds: [ids[2], ids[0]] });
	const ordered = (await T.todo.execute("x", { action: "list", taskId: tid })).details.items;
	const pos2 = ordered.findIndex((i: { todoId: string }) => i.todoId === ids[2]);
	const pos0 = ordered.findIndex((i: { todoId: string }) => i.todoId === ids[0]);
	check("B7 reorder respected", pos2 < pos0 && pos2 === 0, `pos2=${pos2} pos0=${pos0}`);
	const updBatch = await T.todo.execute("x", { action: "batch", taskId: tid, updates: [{ todoId: ids[0], status: "in_progress" }, { todoId: ids[1], status: "blocked" }] });
	check("B8 batch updates", updBatch.details.items.every((i: { status: string }) => i.status === "in_progress" || i.status === "blocked"));
	await T.todo.execute("x", { action: "remove", todoId: ids[1] });
	check("B9 remove then not-found", (await kindOf(() => T.todo.execute("x", { action: "get", todoId: ids[1] }))) === "not-found");
	check("B10 bad status rejected", (await kindOf(() => T.todo.execute("x", { action: "setStatus", todoId: ids[0], status: "doing" }))) === "invalid-params");
	check("B11 empty title rejected", (await kindOf(() => T.todo.execute("x", { action: "create", taskId: tid, title: "  " }))) === "invalid-params");
}

section("C. status machine");
{
	const tid = await makeTask("StatusTask");
	check("C1 pending->running illegal (must ready)", (await kindOf(() => T.status.execute("x", { action: "transition", taskId: tid, to: "running" }))) === "invalid-transition");
	await T.status.execute("x", { action: "transition", taskId: tid, to: "ready" });
	await T.status.execute("x", { action: "transition", taskId: tid, to: "running" });
	const cur = await T.status.execute("x", { action: "get", taskId: tid });
	check("C2 version increments", cur.details.statusVersion === 3);
	check("C3 stale version conflict", (await kindOf(() => T.status.execute("x", { action: "transition", taskId: tid, to: "waiting", expectedVersion: 1 }))) === "conflict");
	await T.status.execute("x", { action: "transition", taskId: tid, to: "completed" });
	check("C4 terminal protection", (await kindOf(() => T.status.execute("x", { action: "transition", taskId: tid, to: "pending" }))) === "invalid-transition");
	check("C5 cannot revive failed via status tool", (await kindOf(() => T.status.execute("x", { action: "transition", taskId: tid, to: "failed" }))) === "invalid-transition");
	const hist = await T.status.execute("x", { action: "history", taskId: tid });
	check("C6 history recorded", hist.details.total >= 4);
	// definition update while running blocked
	const tid2 = await makeTask("RunDef");
	await T.status.execute("x", { action: "transition", taskId: tid2, to: "ready" });
	await T.status.execute("x", { action: "transition", taskId: tid2, to: "running" });
	check("C7 definition update while running blocked", (await kindOf(() => T.definition.execute("x", { action: "update", taskId: tid2, patch: { goal: "改" } }))) === "conflict");
	check("C8 allowWhileRunning explicit ok", (await kindOf(() => T.definition.execute("x", { action: "update", taskId: tid2, patch: { goal: "改" }, allowWhileRunning: true }))) === "OK");
}

section("D. context");
{
	const tid = await makeTask("CtxTask");
	await T.context.execute("x", { action: "set", taskId: tid, patch: { a: 1, b: { nested: true }, apiKey: "sk-secret-123" } });
	const got = await T.context.execute("x", { action: "get", taskId: tid });
	check("D1 secret redacted on write", got.details.context.apiKey === "[REDACTED]", JSON.stringify(got.details.context));
	check("D2 version bumped", got.details.contextVersion === 2);
	check("D3 stale expectedVersion conflict", (await kindOf(() => T.context.execute("x", { action: "set", taskId: tid, patch: { a: 2 }, expectedVersion: 1 }))) === "conflict");
	await T.context.execute("x", { action: "set", taskId: tid, patch: { a: 5 }, unset: ["b"] });
	const got2 = await T.context.execute("x", { action: "get", taskId: tid });
	check("D4 unset removes field", !("b" in got2.details.context) && got2.details.context.a === 5);
	check("D5 deleteField missing -> not-found", (await kindOf(() => T.context.execute("x", { action: "deleteField", taskId: tid, key: "b" }))) === "not-found");
	// parent inheritance
	const child = await T.definition.execute("x", { action: "create", title: "Child", goal: "g", parentTaskId: tid });
	const childId = child.details.task.taskId;
	await T.context.execute("x", { action: "set", taskId: childId, patch: { own: 1 } });
	await T.context.execute("x", { action: "inheritFromParent", taskId: childId });
	const cg = await T.context.execute("x", { action: "get", taskId: childId });
	check("D6 inherit merges parent, own wins", cg.details.context.a === 5 && cg.details.context.own === 1);
}

section("E. cross-restart persistence (same dataDir, new store)");
{
	const ubId = store.docView.tasks[0]!.taskId;
	const store2 = new TaskStore({ dataDir, workspaceRoot: ws });
	const T2 = createTaskTools({ store: store2 });
	const got = await T2.definition.execute("x", { action: "get", taskId: ubId });
	check("E1 task survives reopen", got.details.task.title === store.requireTask(ubId, "t").definition.title);
	const todos = await T2.todo.execute("x", { action: "list", taskId: ubId });
	check("E2 todos survive reopen", Array.isArray(todos.details.items));
	await store2.close();
}

await store.close();
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
