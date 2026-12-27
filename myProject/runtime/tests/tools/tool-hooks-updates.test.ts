/**
 * A1/A3/A4 运行时机制测试（propmt-10 §9）——执行边界的治理钩子、进度更新通道、
 * 重放声明透传。工具行为级（真实 bin.ts）测试见 fs-tools/pfetch/task-tools 套件；
 * 批次编排见 tool-batch.test.ts。
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { ToolCall, ToolResult, ToolExecutionUpdate } from "../../../framework2/index.ts";
import { ToolRegistry, executeToolCall, type ToolEntrypoint } from "../../protocol/index.ts";

const call = (name: string, args: Record<string, unknown>, callId = "call_t"): ToolCall => ({ callId, name, arguments: args as never });

function fixtureTool(name: string, overrides: Partial<ToolEntrypoint> = {}): ToolEntrypoint {
	return {
		name,
		description: `fixture ${name}`,
		parameters: { type: "object", properties: { x: { type: "number" } }, required: ["x"] },
		...overrides,
		execute:
			overrides.execute ??
			(async () => ({
				content: [{ type: "text", text: `ran ${name}` }],
				details: { ran: name },
			})),
	} as ToolEntrypoint;
}

/* ---------- A3：执行钩子 ---------- */

test("A3 before 钩子 allow：不干预时正常执行", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("alpha"));
	let before = 0;
	let after = 0;
	const result = await executeToolCall(registry, call("alpha", { x: 1 }), {
		hooks: {
			beforeToolCall: () => {
				before++;
				return undefined;
			},
			afterToolCall: (call, result) => {
				after++;
				return undefined;
			},
		},
	});
	assert.equal(before, 1);
	assert.equal(after, 1);
	assert.equal(result.status, "success");
});

test("A3 before 钩子 block：不执行工具，直接失败结果（providerExtra.blocked）", async () => {
	const registry = new ToolRegistry();
	let executed = 0;
	registry.register(
		fixtureTool("alpha", {
			execute: async () => {
				executed++;
				return { content: [{ type: "text", text: "should not run" }], details: null };
			},
		}),
	);
	const result = await executeToolCall(registry, call("alpha", { x: 1 }), {
		hooks: { beforeToolCall: () => ({ action: "block", reason: "敏感目录禁止读取" }) },
	});
	assert.equal(executed, 0);
	assert.equal(result.status, "failure");
	if (result.status === "failure") {
		assert.equal(result.error.code, "execution_failed");
		assert.match(result.error.message, /敏感目录禁止读取/);
		assert.equal(result.providerExtra?.["blocked"], true);
	}
});

test("A3 before 钩子异常：按契约视为阻止（不放行失控调用）", async () => {
	const registry = new ToolRegistry();
	let executed = 0;
	registry.register(
		fixtureTool("alpha", {
			execute: async () => {
				executed++;
				return { content: [{ type: "text", text: "nope" }], details: null };
			},
		}),
	);
	const result = await executeToolCall(registry, call("alpha", { x: 1 }), {
		hooks: {
			beforeToolCall: () => {
				throw new Error("钩子崩溃");
			},
		},
	});
	assert.equal(executed, 0);
	assert.equal(result.status, "failure");
	if (result.status === "failure") assert.match(result.error.message, /钩子崩溃/);
});

test("A3 after 钩子替换：浅替换生效（结果改写）", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("alpha"));
	const result = await executeToolCall(registry, call("alpha", { x: 1 }), {
		hooks: {
			afterToolCall: (call, result) => ({
				...result,
				status: "success" as const,
				completion: "complete" as const,
				content: [{ type: "text" as const, text: "改写后的内容" }],
				providerExtra: { ...(result.status === "success" ? result.providerExtra : {}), audited: true },
			}),
		},
	});
	assert.equal(result.status, "success");
	assert.deepEqual(result.content, [{ type: "text", text: "改写后的内容" }]);
	assert.equal(result.providerExtra?.["audited"], true);
});

test("A3 after 钩子异常：保留原结果（钩子缺陷不吞既成事实）", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("alpha"));
	const result = await executeToolCall(registry, call("alpha", { x: 1 }), {
		hooks: {
			afterToolCall: () => {
				throw new Error("after 崩溃");
			},
		},
	});
	assert.equal(result.status, "success");
	assert.deepEqual(result.content, [{ type: "text", text: "ran alpha" }]);
});

test("A3 生命周期：参数校验失败不触发 before/after（immediate outcome）", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("alpha"));
	let before = 0;
	let after = 0;
	const result = await executeToolCall(registry, call("alpha", { x: "not-a-number-or-coercible" }), {
		hooks: {
			beforeToolCall: () => {
				before++;
				return undefined;
			},
			afterToolCall: () => {
				after++;
				return undefined;
			},
		},
	});
	assert.equal(result.status, "failure");
	if (result.status === "failure") assert.equal(result.error.code, "invalid_arguments");
	assert.equal(before, 0);
	assert.equal(after, 0);
});

test("A3 生命周期：门禁阻止的定案不触发 after", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("alpha"));
	let after = 0;
	const result = await executeToolCall(registry, call("alpha", { x: 1 }), {
		hooks: {
			beforeToolCall: () => ({ action: "block" }),
			afterToolCall: () => {
				after++;
				return undefined;
			},
		},
	});
	assert.equal(result.status, "failure");
	assert.equal(after, 0);
});

test("A3 before 钩子收到 ToolDefinition（含 label→title 映射）", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("alpha"));
	let seen: { name: string; title?: string } | undefined;
	await executeToolCall(registry, call("alpha", { x: 1 }), {
		hooks: {
			beforeToolCall: (call, definition) => {
				seen = { name: definition.name, title: definition.title };
				return undefined;
			},
		},
	});
	assert.deepEqual(seen, { name: "alpha", title: undefined });
});

/* ---------- A1：进度更新通道 ---------- */

test("A1 更新通道：盖戳 callId/seq 顺序转发，content/details 映射", async () => {
	const registry = new ToolRegistry();
	registry.register(
		fixtureTool("progress", {
			execute: async (_id, _params, signal, onUpdate) => {
				onUpdate?.({ content: [{ type: "text", text: "阶段 1" }] });
				onUpdate?.({ content: [], details: { step: 2 } });
				onUpdate?.({ content: [{ type: "text", text: "阶段 3" }], details: { step: 3 } });
				onUpdate?.("垃圾载荷");
				return { content: [{ type: "text", text: "完成" }], details: null };
			},
		} as Partial<ToolEntrypoint>),
	);
	const updates: ToolExecutionUpdate[] = [];
	const result = await executeToolCall(registry, call("progress", { x: 1 }), { onUpdate: (u) => updates.push(u) });
	assert.equal(result.status, "success");
	// 空载荷（content 空 + 无 details）与垃圾载荷不转发；有效载荷盖戳后转发
	assert.deepEqual(
		updates.map((u) => ({ seq: u.seq, text: u.content?.[0].type === "text" ? u.content[0].text : undefined, details: u.providerExtra?.["details"] })),
		[
			{ seq: 1, text: "阶段 1", details: undefined },
			{ seq: 2, text: undefined, details: { step: 2 } },
			{ seq: 3, text: "阶段 3", details: { step: 3 } },
		],
	);
	assert.ok(updates.every((u) => u.callId === "call_t"));
	assert.ok(updates.every((u, i) => i === 0 || u.seq > updates[i - 1].seq));
});

test("A1 迟到更新：终态定案后到达的更新被丢弃（acceptingUpdates 语义）", async () => {
	const registry = new ToolRegistry();
	let late: ((partial: unknown) => void) | undefined;
	registry.register(
		fixtureTool("late", {
			execute: async (_id, _params, _signal, onUpdate) => {
				onUpdate?.({ content: [{ type: "text", text: "及时更新" }] });
				late = onUpdate; // 捕获发射器，execute 返回后再发
				return { content: [{ type: "text", text: "完成" }], details: null };
			},
		} as Partial<ToolEntrypoint>),
	);
	const updates: ToolExecutionUpdate[] = [];
	await executeToolCall(registry, call("late", { x: 1 }), { onUpdate: (u) => updates.push(u) });
	await new Promise((resolve) => setTimeout(resolve, 10));
	late?.({ content: [{ type: "text", text: "迟到的更新" }] });
	late?.({ details: { late: true } });
	assert.equal(updates.length, 1);
	assert.deepEqual(updates[0].content, [{ type: "text", text: "及时更新" }]);
});

test("A1 无观察者：工具缺省拿不到发射器（不得假设存在）", async () => {
	const registry = new ToolRegistry();
	let sawUpdate: unknown = "unset";
	registry.register(
		fixtureTool("noop", {
			execute: async (_id, _params, _signal, onUpdate) => {
				sawUpdate = onUpdate;
				return { content: [{ type: "text", text: "完成" }], details: null };
			},
		} as Partial<ToolEntrypoint>),
	);
	await executeToolCall(registry, call("noop", { x: 1 }));
	assert.equal(sawUpdate, undefined);
});

test("A1 抛错路径的更新仍然已转发（更新独立于终态成败）", async () => {
	const registry = new ToolRegistry();
	registry.register(
		fixtureTool("boom", {
			execute: async (_id, _params, _signal, onUpdate) => {
				onUpdate?.({ content: [{ type: "text", text: "崩溃前进度" }] });
				throw new Error("工具崩溃");
			},
		} as Partial<ToolEntrypoint>),
	);
	const updates: ToolExecutionUpdate[] = [];
	const result = await executeToolCall(registry, call("boom", { x: 1 }), { onUpdate: (u) => updates.push(u) });
	assert.equal(result.status, "failure");
	assert.equal(updates.length, 1);
	assert.deepEqual(updates[0].content, [{ type: "text", text: "崩溃前进度" }]);
});

/* ---------- A4：重放声明 ---------- */

test("A4 replay 声明：entrypoint 声明透传 definitions()；未声明不虚构", () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("safe-one", { replay: "safe" } as Partial<ToolEntrypoint>));
	registry.register(fixtureTool("undeclared"));
	const definitions = registry.definitions();
	assert.equal(definitions[0].replay, "safe");
	assert.equal(definitions[1].replay, undefined);
});
