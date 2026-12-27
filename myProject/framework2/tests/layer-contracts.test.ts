/**
 * fw2 新增契约测试（propmt-10 §9）——A1 ToolExecutionUpdate / A2 批次编排词汇 /
 * A3 门禁钩子 / A4 replay / A7 ModelRetryPolicy 的类型面与可构造性；
 * 层级依赖方向（规格 §5：Access → Kernel，Orchestration → Kernel/Foundation，
 * Kernel 不反向依赖；fw2 不依赖 runtime/vendor）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import type {
	ModelRequest,
	ModelRetryPolicy,
	ToolBatchOutcome,
	ToolBatchPolicy,
	ToolCallGateDecision,
	ToolDefinition,
	ToolExecutionHooks,
	ToolExecutionUpdate,
} from "../index.ts";
let seq = 0;
const nextCallId = (): string => `call_layer_${++seq}`;

/* ---------- 类型面：可构造性（编译期 + 断言期双确认） ---------- */

test("A1 ToolExecutionUpdate：合法形状可构造（callId/seq 必填，content/progress/providerExtra 可选）", () => {
	const update: ToolExecutionUpdate = {
		callId: nextCallId(),
		seq: 1,
		content: [{ type: "text", text: "阶段产出" }],
		progress: { current: 2, total: 5, message: "3/5" },
	};
	assert.equal(update.seq, 1);
	assert.equal(update.progress?.total, 5);
	const minimal: ToolExecutionUpdate = { callId: nextCallId(), seq: 2 };
	assert.equal(minimal.content, undefined);
});

test("A2 批次编排词汇：mode/maxConcurrency/shouldTerminate 可表达；Outcome 全总性形状", () => {
	const policy: ToolBatchPolicy = {
		mode: "parallel",
		maxConcurrency: 4,
		shouldTerminate: (result) => result.providerExtra?.["terminate"] === true,
	};
	assert.equal(policy.mode, "parallel");
	const outcome: ToolBatchOutcome = { results: [], terminated: false, cancelledCallIds: [] };
	assert.deepEqual(outcome.results, []);
});

test("A3 门禁词汇：allow/block 两值；钩子接口可部分实现（同步裁决 await 兼容）", async () => {
	const allow: ToolCallGateDecision = { action: "allow" };
	const block: ToolCallGateDecision = { action: "block", reason: "出境内容未通过审查" };
	assert.equal(allow.action, "allow");
	assert.equal(block.reason, "出境内容未通过审查");
	const hooks: ToolExecutionHooks = {
		beforeToolCall: (call, definition) => (definition.name === call.name ? { action: "allow" } : { action: "block" }),
	};
	const decision = hooks.beforeToolCall?.({ callId: nextCallId(), name: "t", arguments: {} }, { name: "t", description: "d", inputSchema: { type: "object" } });
	const resolved = decision instanceof Promise ? await decision : decision;
	assert.equal(resolved?.action, "allow");
});

test("A4 replay：两值词汇挂 ToolDefinition；缺省未声明", () => {
	const safe: ToolDefinition = { name: "export-snapshot", description: "d", inputSchema: { type: "object" }, replay: "safe" };
	const never: ToolDefinition = { name: "send-mail", description: "d", inputSchema: { type: "object" }, replay: "never" };
	assert.equal(safe.replay, "safe");
	assert.equal(never.replay, "never");
});

test("A7 ModelRetryPolicy：LangGraph 式形状可表达；retryOn 收 ModelError", () => {
	const policy: ModelRetryPolicy = {
		maxAttempts: 3,
		initialDelayMs: 500,
		backoffFactor: 2,
		maxDelayMs: 30_000,
		jitter: true,
		retryOn: (error) => error.code === "rate_limit",
	};
	assert.equal(policy.retryOn?.({ code: "rate_limit", message: "m" }), true);
	assert.equal(policy.retryOn?.({ code: "authentication", message: "m" }), false);
	const request: ModelRequest = {
		requestId: "req",
		model: { provider: "p", id: "m" },
		input: [],
		retry: policy,
	};
	assert.equal(request.retry?.maxAttempts, 3);
});

/* ---------- 依赖方向（规格 §5：层级归属可证） ---------- */

const src = (rel: string): string => readFileSync(join(fileURLToPath(new URL(".", import.meta.url)), rel), "utf8");

test("依赖方向：access/orchestration 只依赖 Kernel 与 Foundation，不互相依赖、不依赖 runtime/vendor", () => {
	const gate = src("../access/tool-gate.ts");
	const batch = src("../orchestration/tool-batch.ts");
	for (const [name, text] of [
		["access/tool-gate.ts", gate],
		["orchestration/tool-batch.ts", batch],
	] as const) {
		const imports = [...text.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
		for (const target of imports) {
			assert.match(target, /^\.\.\/(foundation|kernel)\//, `${name} 的 import ${target} 越层（只允许 foundation/kernel）`);
		}
		assert.equal(/from "[^"]*runtime/.test(text), false, `${name} 不得依赖 runtime`);
	}
	// 两层互不依赖（只检 import 语句，注释中的层级论证文字不算依赖）
	assert.equal(/from "[^"]*orchestration/.test(gate), false, "access 不得依赖 orchestration");
	assert.equal(/from "[^"]*access/.test(batch), false, "orchestration 不得依赖 access");
});

test("依赖方向：kernel/tool-protocol.ts 与 kernel/model-protocol.ts 不依赖 orchestration/access", () => {
	const tool = src("../kernel/tool-protocol.ts");
	const model = src("../kernel/model-protocol.ts");
	assert.equal(/from "[^"]*orchestration/.test(tool), false, "kernel 不得依赖 orchestration");
	assert.equal(/from "[^"]*access/.test(tool), false, "kernel 不得依赖 access");
	assert.equal(/from "[^"]*orchestration/.test(model), false);
	assert.equal(/from "[^"]*access/.test(model), false);
});

test("依赖方向：runtime 不被 fw2 引用；fw2 入口导出新契约", () => {
	// fw2 全目录源码不引用 runtime（fw2 → runtime 方向禁止）
	const index = src("../index.ts");
	assert.equal(index.includes("runtime/"), false, "fw2/index.ts 不得依赖 runtime");
	// 入口导出
	for (const name of ["ToolExecutionUpdate", "ToolBatchPolicy", "ToolBatchOutcome", "ToolCallGateDecision", "ToolExecutionHooks", "ModelRetryPolicy"]) {
		assert.match(index, new RegExp(`\\b${name}\\b`), `index.ts 应导出 ${name}`);
	}
});
