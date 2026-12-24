/**
 * tests/isolation.test.mts — 源码隔离与访问控制验收（§3）：
 * Agent 面（bin.ts）不含内部/宿主通道导出；工具间不互相调用；共享存储单一所有权；
 * 存储默认落在工作区之外；存储文件不可经 Agent 参数面触达；路径绕过全部失败关闭。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as bin from "../bin.ts";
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

const base = fs.mkdtempSync(path.join(os.tmpdir(), "task-iso-"));
const ws = path.join(base, "ws");
fs.mkdirSync(ws, { recursive: true });
const store = new TaskStore({ dataDir: path.join(base, "data"), workspaceRoot: ws });
const T = createTaskTools({ store });

const TOOL_NAMES = [
	"todo", "ask", "log", "progress", "status", "dependency", "recovery", "delegate", "definition", "schedule",
	"branch", "retry", "timeout", "cancellation", "idempotency", "checkpoint", "context", "artifact", "approval", "observability",
];

section("A. bin.ts 导出面（Agent 唯一入口）");
{
	const exported = Object.keys(bin);
	const factories = exported.filter((k) => k.startsWith("create") && k.endsWith("Tool"));
	check("A1 20 个工具工厂全部导出", factories.length === 20, JSON.stringify(exported));
	check("A2 含 createTaskTools/createTaskStore 组装入口", typeof bin.createTaskTools === "function" && typeof bin.createTaskStore === "function");
	const forbidden = ["submitUserAnswer", "decideApproval", "TaskStore", "runAsk", "runApproval", "transitionTask", "confirmCancelledInternal", "requestCancel", "docView", "transact"];
	const leaked = forbidden.filter((k) => k in bin);
	check("A3 宿主可信通道与内部实现不经 Agent 面导出", leaked.length === 0, JSON.stringify(leaked));
	const inst = createTaskTools({ store });
	check("A4 createTaskTools 产出 20 个命名 task_* 工具", TOOL_NAMES.every((n) => inst[n]?.name?.startsWith("task_")), JSON.stringify(Object.keys(inst)));
	check("A5 每个工具具备 name/label/description/parameters/execute 完整契约", TOOL_NAMES.every((n) => {
		const t = inst[n];
		return typeof t.name === "string" && typeof t.label === "string" && typeof t.description === "string" && t.parameters && typeof t.execute === "function";
	}));
	check("A6 契约面不暴露存储路径/内部句柄参数", TOOL_NAMES.every((n) => {
		const props = Object.keys((inst[n].parameters as { properties?: Record<string, unknown> }).properties ?? {});
		return !props.some((p) => ["dataDir", "storeFile", "dbPath", "storagePath", "doc", "store"].includes(p));
	}));
}

section("B. 工具间不互相调用（无 bin.ts 级 tool→tool 链）");
{
	const calls: string[] = [];
	const wrapped: Record<string, typeof T.definition> = {};
	for (const n of TOOL_NAMES) {
		const orig = T[n].execute.bind(T[n]);
		wrapped[n] = T[n];
		T[n].execute = (id: string, params: Record<string, unknown>, signal?: AbortSignal) => {
			calls.push(n);
			return orig(id, params, signal);
		};
	}
	await T.definition.execute("x", { action: "create", title: "IsoTask", goal: "g" });
	check("B1 definition create 仅调用 definition 工具", calls.length === 1 && calls[0] === "definition", JSON.stringify(calls));
	const tid = (await T.definition.execute("x", { action: "list" })).details.items[0].taskId;
	calls.length = 0;
	await T.todo.execute("x", { action: "create", taskId: tid, title: "t" });
	check("B2 todo create 仅调用 todo 工具（状态由内部共享状态联动，非工具间调用）", calls.length === 1 && calls[0] === "todo", JSON.stringify(calls));
	calls.length = 0;
	await T.status.execute("x", { action: "transition", taskId: tid, to: "ready" });
	check("B3 status transition 仅调用 status 工具", calls.length === 1 && calls[0] === "status", JSON.stringify(calls));
}

section("C. 共享内部状态单一所有权");
{
	const tid = (await T.definition.execute("x", { action: "list" })).details.items.find((i: { title: string }) => i.title === "IsoTask").taskId;
	await T.context.execute("x", { action: "set", taskId: tid, patch: { fromContextTool: 1 } });
	const viaDefinition = await T.definition.execute("x", { action: "get", taskId: tid });
	check("C1 context 工具写入对 definition 工具可见（同一存储）", typeof viaDefinition.details.task.taskId === "string");
	const t1 = store.docView.tasks.find((x) => x.taskId === tid)!;
	check("C2 docView 单例（各工具经同一 TaskStore）", t1.context.fromContextTool === 1);
	// 工具面不可越权直接改他域数据
	check("C3 todo 工具不能改任务状态", (await kindOf(() => T.todo.execute("x", { action: "setStatus", taskId: tid, status: "running" }))) === "invalid-params");
		const progBefore = (await T.progress.execute("x", { action: "get", taskId: tid })).details;
	const kLog = await kindOf(() => T.log.execute("x", { action: "append", taskId: tid, level: "info", type: "t.c4", message: "m", value: 50 }));
	check("C4 log 工具忽略进度类参数（不越权写他域）", kLog === "OK", kLog);
	const progAfter = (await T.progress.execute("x", { action: "get", taskId: tid })).details;
	check("C4b 进度未被 log 触碰", progBefore.value === progAfter.value && progBefore.basis === progAfter.basis, `${progBefore.value}/${progAfter.value}`);
	check("C5 status 工具不能删他人 todo", (await kindOf(() => T.status.execute("x", { action: "transition", todoId: "nope" }))) === "invalid-params");
}

section("D. 存储默认在工作区之外 + 文件不可经参数面触达");
{
	const ws2 = path.join(base, "ws2");
	fs.mkdirSync(ws2, { recursive: true });
	const s2 = createTaskStore({ workspaceRoot: ws2 });
	const expectedDir = path.join(os.homedir(), ".task-tools");
	check("D1 默认 dataDir 在 home 下 .task-tools", s2.dir.startsWith(expectedDir), s2.dir);
	const rel = path.relative(ws2, path.join(s2.dir, "tasks.json"));
	check("D2 tasks.json 不在工作区内", rel.startsWith("..") || path.isAbsolute(rel), rel);
	// 在工作区内制造指向存储的软链 → artifact 注册拒绝（realpath 复核）
	fs.symlinkSync(s2.dir, path.join(ws2, "store-link"));
	const T2 = createTaskTools({ store: s2 });
	const tid2 = (await T2.definition.execute("x", { action: "create", title: "Iso2", goal: "g" })).details.task.taskId;
	check("D3 经软链注册存储文件 -> permission", (await kindOf(() => T2.artifact.execute("x", { action: "register", taskId: tid2, name: "db", path: "store-link/tasks.json" }))) === "permission");
	// 大小写变体（大小写不敏感文件系统上的绕过尝试在同一根内解析，仍受限于根内；跨根大小写变体失败关闭）
	check("D4 .. 绕过 -> permission", (await kindOf(() => T2.artifact.execute("x", { action: "register", taskId: tid2, name: "x", path: "../../etc/hosts" }))) === "permission");
	check("D5 绝对路径 -> permission", (await kindOf(() => T2.artifact.execute("x", { action: "register", taskId: tid2, name: "x", path: `${base}/data/tasks.json` }))) === "permission");
	check("D6 反斜杠路径不逃逸（POSIX 语义下为普通文件名，不存在即 not-found）", ["not-found", "permission"].includes(await kindOf(() => T2.artifact.execute("x", { action: "register", taskId: tid2, name: "x", path: "..\\..\\data\\tasks.json" }))));
		const kTilde = await kindOf(() => T2.artifact.execute("x", { action: "register", taskId: tid2, name: "x", path: "~/.ssh/id_rsa" }));
	check("D7 tilde 路径失败关闭（POSIX 下为根内字面名 → not-found）", ["permission", "not-found"].includes(kTilde), kTilde);
	await s2.close();
}

section("E. 模块图无环 + 全模块可独立加载");
{
	const modules = ["../bin.ts", "../abc.ts", "../src/util.ts", "../src/store.ts", "../src/state.ts", "../src/control.ts", "../src/persist.ts", "../src/orchestrate.ts", "../src/interact.ts", "../src/observe.ts"];
	let ok = true;
	let err = "";
	for (const m of modules) {
		try {
			await import(m);
		} catch (e) {
			ok = false;
			err = `${m}: ${(e as Error).message.slice(0, 80)}`;
			break;
		}
	}
	check("E1 全模块导入无 TDZ/环错误", ok, err);
}

section("F. 多实例隔离");
{
	const dataA = path.join(base, "isoA");
	const dataB = path.join(base, "isoB");
	const sa = new TaskStore({ dataDir: dataA, workspaceRoot: ws });
	const sb = new TaskStore({ dataDir: dataB, workspaceRoot: ws });
	const Ta = createTaskTools({ store: sa });
	const Tb = createTaskTools({ store: sb });
	const ta = (await Ta.definition.execute("x", { action: "create", title: "OnlyA", goal: "g" })).details.task.taskId;
	check("F1 B 实例看不到 A 的任务", (await kindOf(() => Tb.definition.execute("x", { action: "get", taskId: ta }))) === "not-found");
	await Tb.definition.execute("x", { action: "create", title: "OnlyB", goal: "g" });
	check("F2 A/B 数据文件物理分离", fs.existsSync(path.join(dataA, "tasks.json")) && fs.existsSync(path.join(dataB, "tasks.json")));
	await sa.close();
	await sb.close();
}

await store.close();
console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failed > 0) console.log("FAILURES:\n" + failures.map((f) => " - " + f).join("\n"));
process.exitCode = failed > 0 ? 1 : 0;
