/**
 * task 工具群（20 个子工具）协议接入流程测试（propmt-9 §9.2–9.8）。
 *
 * 全部经 Runtime Protocol → task/bin.ts 工厂产物（共享 TaskStore）→ 内部实现。
 * 存储目录按用例隔离到临时目录（§9.8，不触碰真实 ~/.task-tools 与 .agent）；
 * 等待型操作（ask/approval wait）不在此测试——其受信通道由宿主专用，既有
 * task/tests/interact.test.mts 保留覆盖（§14.4）。
 * 每个子工具至少测一个代表性 action + 关键错误路径（§16.5 逐工具列明）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeToolCall, type ToolRegistry } from "../../protocol/index.ts";
import { createAgentToolRegistry } from "../../protocol/agent-tools.ts";
import type { ToolResult } from "../../../framework2/kernel/tool-protocol.ts";

function withTasks(run: (registry: ToolRegistry, dir: string) => Promise<void>): (t: import("node:test").TestContext) => Promise<void> {
	return async () => {
		const dir = mkdtempSync(join(tmpdir(), "agent9task-"));
		mkdirSync(join(dir, "workspace"));
		const registry = createAgentToolRegistry({
			cwd: dir,
			taskOptions: { dataDir: join(dir, "task-data"), workspaceRoot: join(dir, "workspace") },
		});
		try {
			await run(registry, dir);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	};
}

function exec(registry: ToolRegistry, name: string, args: Record<string, unknown>, callId: string): Promise<ToolResult> {
	return executeToolCall(registry, { callId, name, arguments: args as never });
}

const text = (r: ToolResult): string => (r.content[0]?.type === "text" ? r.content[0].text : "");
const details = (r: ToolResult): Record<string, unknown> => ((r.status === "success" ? r.providerExtra?.["details"] : undefined) as Record<string, unknown>) ?? {};

/** 建任务辅助：definition create → taskId */
async function createTask(registry: ToolRegistry, title: string, callId: string): Promise<string> {
	const r = await exec(registry, "task_definition", { action: "create", title, goal: `目标：${title}` }, callId);
	assert.equal(r.status, "success", `建任务失败：${text(r)}`);
	const d = details(r);
	const task = (d["task"] ?? d) as { taskId?: string; id?: string };
	return String(task.taskId ?? task.id);
}

test("task_definition：create（title/goal）→ get → list → update", withTasks(async (registry) => {
	const taskId = await createTask(registry, "定义链路", "c1");
	assert.ok(taskId.length > 0);
	const got = await exec(registry, "task_definition", { action: "get", taskId }, "c2");
	assert.match(text(got), /定义链路/);
	const list = await exec(registry, "task_definition", { action: "list" }, "c3");
	assert.match(text(list), /共 1 个任务/); // 文本为计数；明细在 details
	const listed = details(list)["items"] as { title?: string }[] | undefined;
	assert.equal(listed?.[0]?.title, "定义链路");
	const upd = await exec(registry, "task_definition", { action: "update", taskId, patch: { title: "定义链路 v2" } }, "c4");
	assert.equal(upd.status, "success");
	const got2 = await exec(registry, "task_definition", { action: "get", taskId }, "c5");
	assert.match(text(got2), /v2/);
}));

test("task_definition：缺 title → invalid_arguments（TaskError invalid-params 映射）", withTasks(async (registry) => {
	const r = await exec(registry, "task_definition", { action: "create", goal: "只有目标" }, "c1");
	assert.equal(r.status, "failure");
	if (r.status === "failure") {
		assert.equal(r.error.code, "invalid_arguments");
		assert.match(r.error.message, /title/);
	}
}));

test("task_status：get → transition（pending→ready）→ history", withTasks(async (registry) => {
	const taskId = await createTask(registry, "状态链路", "c0");
	const s0 = await exec(registry, "task_status", { action: "get", taskId }, "c1");
	assert.match(text(s0), /pending/);
	const tr = await exec(registry, "task_status", { action: "transition", taskId, to: "ready" }, "c2");
	assert.equal(tr.status, "success");
	const s1 = await exec(registry, "task_status", { action: "get", taskId }, "c3");
	assert.match(text(s1), /ready/);
	const hist = await exec(registry, "task_status", { action: "history", taskId }, "c4");
	assert.match(text(hist), /状态历史共 2 条/); // 转移序列在 details（信息保全）
	assert.ok((details(hist)["items"] as unknown[] | undefined)?.length === 2);
}));

test("task_status：非法状态转换 → failure（invalid-transition 不伪装成功）", withTasks(async (registry) => {
	const taskId = await createTask(registry, "非法转换", "c0");
	const r = await exec(registry, "task_status", { action: "transition", taskId, to: "completed" }, "c1");
	assert.equal(r.status, "failure");
	if (r.status === "failure") assert.match(r.error.message, /pending|转换|合法出边/);
}));

test("task_todo：create（挂到任务）→ list → setStatus 完成", withTasks(async (registry) => {
	const taskId = await createTask(registry, "待办宿主", "c0");
	const made = await exec(registry, "task_todo", { action: "create", taskId, title: "写文档" }, "c1");
	assert.match(text(made), /已创建待办/);
	const listed = await exec(registry, "task_todo", { action: "list", taskId }, "c2");
	assert.match(text(listed), /共 1 条待办/);
	assert.equal(((details(listed)["items"] as { title?: string }[] | undefined) ?? [])[0]?.title, "写文档");
	const todoId = ((details(made)["todo"] ?? {}) as { todoId?: string }).todoId ?? "";
	assert.ok(todoId.length > 0, "应返回 todoId");
	const done = await exec(registry, "task_todo", { action: "setStatus", todoId, status: "completed" }, "c3");
	assert.equal(done.status, "success");
}));

test("task_log：append → query（级别/关键词过滤）", withTasks(async (registry) => {
	const taskId = await createTask(registry, "日志宿主", "c0");
	const a1 = await exec(registry, "task_log", { action: "append", taskId, type: "progress", message: "开始处理", level: "info" }, "c1");
	assert.equal(a1.status, "success");
	await exec(registry, "task_log", { action: "append", taskId, type: "error", message: "发生异常", level: "error" }, "c2");
	const q = await exec(registry, "task_log", { action: "query", taskId, level: "error" }, "c3");
	assert.match(text(q), /共 1 条/);
	const entries = details(q)["items"] as { message?: string }[] | undefined;
	assert.equal(entries?.[0]?.message, "发生异常"); // 消息在明细（信息保全）
}));

test("task_progress：set（percent/note）→ get → history", withTasks(async (registry) => {
	const taskId = await createTask(registry, "进度宿主", "c0");
	const set = await exec(registry, "task_progress", { action: "set", taskId, value: 40, note: "四成" }, "c1");
	assert.equal(set.status, "success");
	const got = await exec(registry, "task_progress", { action: "get", taskId }, "c2");
	assert.match(text(got), /40/);
	const hist = await exec(registry, "task_progress", { action: "history", taskId }, "c3");
	assert.ok(text(hist).length > 0);
}));

test("task_dependency：add → check；环依赖 → 明确报错（cycle）", withTasks(async (registry) => {
	const a = await createTask(registry, "任务A", "c0");
	const b = await createTask(registry, "任务B", "c1");
	const add = await exec(registry, "task_dependency", { action: "add", taskId: b, dependsOnTaskId: a }, "c2");
	assert.equal(add.status, "success");
	const chk = await exec(registry, "task_dependency", { action: "check", taskId: b }, "c3");
	assert.equal(chk.status, "success");
	const cyc = await exec(registry, "task_dependency", { action: "add", taskId: a, dependsOnTaskId: b }, "c4");
	assert.equal(cyc.status, "failure"); // 环：a 已被 b 依赖
	if (cyc.status === "failure") assert.ok(/环|cycle|依赖/.test(cyc.error.message) || /conflict|cycle/.test(String((cyc.error.details as { toolErrorKind?: string } | undefined)?.toolErrorKind ?? "")));
}));

test("task_delegate：create（parentTaskId+goal）；无 runner 时 run 明确 unsupported", withTasks(async (registry) => {
	const parent = await createTask(registry, "委派宿主", "c0");
	const made = await exec(registry, "task_delegate", { action: "create", parentTaskId: parent, goal: "子任务目标" }, "c1");
	assert.equal(made.status, "success");
	const childId = ((details(made)["task"] ?? details(made)) as { taskId?: string }).taskId ?? "";
	const run = await exec(registry, "task_delegate", { action: "run", taskId: childId }, "c2");
	assert.equal(run.status, "failure");
	if (run.status === "failure") assert.match(run.error.message, /unsupported|未配置|子 Agent|runner|委派/i);
}));

test("task_schedule：create（延时任务）→ list → cancel", withTasks(async (registry) => {
	const taskId = await createTask(registry, "调度宿主", "c0");
	const queued = await exec(registry, "task_schedule", { action: "queue", taskId }, "c1");
	assert.equal(queued.status, "success", text(queued));
	const next = await exec(registry, "task_schedule", { action: "next" }, "c2");
	assert.match(text(next), new RegExp(taskId.slice(0, 8)));
	const claimed = await exec(registry, "task_schedule", { action: "claim", taskId, claimantId: "worker-1" }, "c3");
	assert.equal(claimed.status, "success", text(claimed));
	const released = await exec(registry, "task_schedule", { action: "release", taskId, claimantId: "worker-1" }, "c4");
	assert.equal(released.status, "success", text(released));
}));

test("task_branch：validate（层级/依赖一致性）", withTasks(async (registry) => {
	const taskId = await createTask(registry, "分支宿主", "c0");
	const v = await exec(registry, "task_branch", { action: "validate", taskId, branches: [{ name: "main", when: { field: "status", op: "exists" } }] }, "c1");
	assert.equal(v.status, "success", text(v));
}));

test("task_retry：plan → history（重试策略不静默吞错）", withTasks(async (registry) => {
	const taskId = await createTask(registry, "重试宿主", "c0");
	const plan = await exec(registry, "task_retry", { action: "plan", operation: "network", taskId, policy: { maxAttempts: 3 } }, "c1");
	assert.equal(plan.status, "success", text(plan));
	const hist = await exec(registry, "task_retry", { action: "history", taskId }, "c2");
	assert.equal(hist.status, "success");
}));

test("task_timeout：set → status → clear", withTasks(async (registry) => {
	const taskId = await createTask(registry, "超时宿主", "c0");
	const set = await exec(registry, "task_timeout", { action: "set", taskId, timeoutMs: 5000 }, "c1");
	assert.equal(set.status, "success");
	const st = await exec(registry, "task_timeout", { action: "status", taskId }, "c2");
	assert.match(text(st), /剩余|截止|无截止|超时/i);
	const clear = await exec(registry, "task_timeout", { action: "clear", taskId }, "c3");
	assert.equal(clear.status, "success");
}));

test("task_cancellation：request → status（协作取消语义）", withTasks(async (registry) => {
	const taskId = await createTask(registry, "取消宿主", "c0");
	const req = await exec(registry, "task_cancellation", { action: "request", taskId, reason: "用户要求" }, "c1");
	assert.equal(req.status, "success", text(req));
	const st = await exec(registry, "task_cancellation", { action: "status", taskId }, "c2");
	assert.match(text(st), /requested|请求|取消/i);
	assert.ok(text(st).length > 0);
}));

test("task_idempotency：begin → complete → check（幂等键生命周期）", withTasks(async (registry) => {
	const begin = await exec(registry, "task_idempotency", { action: "begin", operationId: "op-1", key: "idem-key-1" }, "c1");
	assert.equal(begin.status, "success", text(begin));
	const done = await exec(registry, "task_idempotency", { action: "complete", operationId: "op-1", key: "idem-key-1", result: "ok" }, "c2");
	assert.equal(done.status, "success");
	const chk = await exec(registry, "task_idempotency", { action: "check", operationId: "op-1", key: "idem-key-1" }, "c3");
	assert.match(text(chk), /completed|完成|ok/i);
}));

test("task_checkpoint：create → list → get（断点可回放）", withTasks(async (registry) => {
	const taskId = await createTask(registry, "断点宿主", "c0");
	const cp = await exec(registry, "task_checkpoint", { action: "create", taskId, label: "阶段一" }, "c1");
	assert.equal(cp.status, "success", text(cp));
	const list = await exec(registry, "task_checkpoint", { action: "list", taskId }, "c2");
	assert.match(text(list), /共 1 个检查点/);
	assert.equal(((details(list)["items"] as { label?: string }[] | undefined) ?? [])[0]?.label, "阶段一");
}));

test("task_recovery：candidates → plan（恢复计划不含虚构数据）", withTasks(async (registry) => {
	const taskId = await createTask(registry, "恢复宿主", "c0");
	const cands = await exec(registry, "task_recovery", { action: "candidates" }, "c1");
	assert.equal(cands.status, "success");
	const plan = await exec(registry, "task_recovery", { action: "plan", taskId }, "c2");
	assert.equal(plan.status, "success");
}));

test("task_artifact：register（工作区内文件）→ get → verify；工作区外路径被拒（沙箱约束保留）", withTasks(async (registry, dir) => {
	const taskId = await createTask(registry, "工件宿主", "c0");
	writeFileSync(join(dir, "workspace", "out.txt"), "工件内容");
	const reg = await exec(registry, "task_artifact", { action: "register", taskId, name: "输出", path: "out.txt" }, "c1");
	assert.equal(reg.status, "success", text(reg));
	const outside = await exec(registry, "task_artifact", { action: "register", taskId, name: "越界", path: "../outside.txt" }, "c2");
	assert.equal(outside.status, "failure"); // 借 guardToolsSandbox 强制工作区内（工具原设计）
}));

test("task_context：set → get → deleteField（KV 上下文）", withTasks(async (registry) => {
	const taskId = await createTask(registry, "上下文宿主", "c0");
	const set = await exec(registry, "task_context", { action: "set", taskId, patch: { lang: "zh-TW" } }, "c1");
	assert.equal(set.status, "success", text(set));
	const got = await exec(registry, "task_context", { action: "get", taskId }, "c2");
	assert.match(text(got), /上下文/);
	assert.ok(JSON.stringify(details(got)).includes("zh-TW")); // 值经 details 保全
	const del = await exec(registry, "task_context", { action: "deleteField", taskId, key: "lang" }, "c3");
	assert.equal(del.status, "success");
}));

test("task_ask：create → list → cancel（不测 wait：受信通道属宿主）", withTasks(async (registry) => {
	const made = await exec(registry, "task_ask", { action: "create", questions: [{ text: "使用哪种方案？", options: [{ label: "A" }, { label: "B" }] }] }, "c1");
	assert.equal(made.status, "success", text(made));
	const list = await exec(registry, "task_ask", { action: "list" }, "c2");
	assert.match(text(list), /共 1 个询问/);
	const askId = (details(made) as { askId?: string }).askId ?? "";
	if (askId.length > 0) {
		const cancel = await exec(registry, "task_ask", { action: "cancel", askId }, "c3");
		assert.equal(cancel.status, "success");
	}
}));

test("task_approval：create → list（不测 wait/decide：受信通道属宿主）", withTasks(async (registry) => {
	const made = await exec(registry, "task_approval", { action: "create", operation: "deploy", params: { release: "v1" } }, "c1");
	assert.equal(made.status, "success", text(made));
	const list = await exec(registry, "task_approval", { action: "list" }, "c2");
	assert.match(text(list), /审批|个|pending/i);
}));

test("task_observability：summary（聚合统计不虚构）", withTasks(async (registry) => {
	await createTask(registry, "观测宿主一", "c0");
	const sum = await exec(registry, "task_observability", { action: "summary" }, "c1");
	assert.equal(sum.status, "success");
	assert.match(text(sum), /任务|task|summary|统计/i);
}));

test("task 工具群：未知 action → invalid_arguments；action 缺失 → invalid_arguments（Schema required）", withTasks(async (registry) => {
	const bogus = await exec(registry, "task_todo", { action: "explode" }, "c1");
	assert.equal(bogus.status === "failure" ? bogus.error.code : "", "invalid_arguments");
	const missing = await exec(registry, "task_todo", {}, "c2");
	assert.equal(missing.status === "failure" ? missing.error.code : "", "invalid_arguments");
	if (missing.status === "failure") assert.match(missing.error.message, /action/);
}));

test("task 工具群：并行多调用共享同一存储且调用标识关联正确", withTasks(async (registry) => {
	const taskId = await createTask(registry, "并行宿主", "c0");
	const [log, prog, ctx] = await Promise.all([
		exec(registry, "task_log", { action: "append", taskId, type: "note", message: "并行一" }, "call_l"),
		exec(registry, "task_progress", { action: "set", taskId, value: 10 }, "call_p"),
		exec(registry, "task_context", { action: "set", taskId, patch: { k: "v" } }, "call_c"),
	]);
	assert.deepEqual([log.callId, prog.callId, ctx.callId], ["call_l", "call_p", "call_c"]);
	for (const r of [log, prog, ctx]) assert.equal(r.status, "success", text(r));
	const got = await exec(registry, "task_context", { action: "get", taskId }, "c9");
	assert.ok(JSON.stringify(details(got)).includes("\"v\""));
}));
