/**
 * A2 批次编排器测试（propmt-10 §9）——调度模式、终止聚合、中止占位、协议拒绝
 * 全总性、钩子/更新透传。单次执行语义（校验/门禁/更新）在 executeToolCall 内，
 * 由 protocol.test.ts 与 tool-hooks-updates.test.ts 覆盖。
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { ToolCall, ToolExecutionUpdate, ToolResult } from "../../../framework2/index.ts";
import { ToolRegistry, runToolBatch, type ToolEntrypoint } from "../../protocol/index.ts";

const call = (name: string, callId = `c_${name}`, args: Record<string, unknown> = {}): ToolCall => ({ callId, name, arguments: args as never });

function fixtureTool(name: string, overrides: Partial<ToolEntrypoint> = {}): ToolEntrypoint {
	return {
		name,
		description: `fixture ${name}`,
		parameters: { type: "object", properties: {} },
		...overrides,
		execute: overrides.execute ?? (async () => ({ content: [{ type: "text", text: `ran ${name}` }], details: null })),
	} as ToolEntrypoint;
}

const statuses = (results: readonly ToolResult[]) => results.map((r) => r.status);

test("A2 sequential：严格按请求顺序执行，结果一一对应", async () => {
	const registry = new ToolRegistry();
	const order: string[] = [];
	for (const name of ["a", "b", "c"]) {
		registry.register(
			fixtureTool(name, {
				execute: async () => {
					order.push(`start:${name}`);
					await new Promise((resolve) => setTimeout(resolve, 5));
					order.push(`end:${name}`);
					return { content: [{ type: "text", text: name }], details: null };
				},
			} as Partial<ToolEntrypoint>),
		);
	}
	const outcome = await runToolBatch(registry, [call("a"), call("b"), call("c")], { mode: "sequential" });
	assert.deepEqual(order, ["start:a", "end:a", "start:b", "end:b", "start:c", "end:c"]);
	assert.deepEqual(statuses(outcome.results), ["success", "success", "success"]);
	assert.deepEqual(outcome.results.map((r) => r.callId), ["c_a", "c_b", "c_c"]);
	assert.equal(outcome.terminated, false);
	assert.deepEqual(outcome.cancelledCallIds, []);
});

test("A2 parallel 缺省：并发执行（重叠窗口），结果仍按请求顺序排列", async () => {
	const registry = new ToolRegistry();
	let inflight = 0;
	let maxInflight = 0;
	for (const name of ["a", "b", "c"]) {
		registry.register(
			fixtureTool(name, {
				execute: async () => {
					inflight++;
					maxInflight = Math.max(maxInflight, inflight);
					await new Promise((resolve) => setTimeout(resolve, 15));
					inflight--;
					return { content: [{ type: "text", text: name }], details: null };
				},
			} as Partial<ToolEntrypoint>),
		);
	}
	const outcome = await runToolBatch(registry, [call("a"), call("b"), call("c")]);
	assert.equal(maxInflight >= 2, true, `期望并发 ≥2，实测 ${maxInflight}`);
	assert.deepEqual(outcome.results.map((r) => (r.content?.[0].type === "text" ? r.content[0].text : "")), ["a", "b", "c"]);
});

test("A2 maxConcurrency=1：并行退化为串行（inflight 上限 1）", async () => {
	const registry = new ToolRegistry();
	let inflight = 0;
	let maxInflight = 0;
	for (const name of ["a", "b"]) {
		registry.register(
			fixtureTool(name, {
				execute: async () => {
					inflight++;
					maxInflight = Math.max(maxInflight, inflight);
					await new Promise((resolve) => setTimeout(resolve, 5));
					inflight--;
					return { content: [{ type: "text", text: name }], details: null };
				},
			} as Partial<ToolEntrypoint>),
		);
	}
	await runToolBatch(registry, [call("a"), call("b")], { mode: "parallel", maxConcurrency: 1 });
	assert.equal(maxInflight, 1);
});

test("A2 终止聚合：全部结果请求终止才 terminated（every 语义，对齐 Pi）", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("t1"));
	registry.register(fixtureTool("t2"));
	registry.register(fixtureTool("m1"));
	// 谓词按 callId 判定（终止语义由消费方谓词表达；fw2 不扩展 ToolResult.terminate）：
	// c_t1/c_t2 请求终止、c_m1 不请求
	const requestTerminate = (r: ToolResult): boolean => r.callId !== "c_m1";
	const allTerminate = await runToolBatch(registry, [call("t1"), call("t2")], { shouldTerminate: requestTerminate });
	assert.equal(allTerminate.terminated, true);
	const mixed = await runToolBatch(registry, [call("t1"), call("m1")], { shouldTerminate: requestTerminate });
	assert.equal(mixed.terminated, false); // 一个不请求终止 → 整批不终止
	const singleton = await runToolBatch(registry, [call("m1")], { shouldTerminate: requestTerminate });
	assert.equal(singleton.terminated, false);
	const empty = await runToolBatch(registry, []);
	assert.equal(empty.terminated, false);
	assert.deepEqual(empty.results, []);
});

test("A2 缺省终止谓词：providerExtra.terminate === true（约定承载）", async () => {
	const registry = new ToolRegistry();
	registry.register(
		fixtureTool("flag", {
			execute: async () => ({ content: [{ type: "text", text: "done" }], details: { terminate: true } }),
		} as Partial<ToolEntrypoint>),
	);
	// details 不等于 providerExtra.terminate——缺省谓词只认 providerExtra 约定
	const noFlag = await runToolBatch(registry, [call("flag")]);
	assert.equal(noFlag.terminated, false);
});

test("A2 中止：预中止 signal → 未执行调用以失败占位并计入 cancelledCallIds", async () => {
	const registry = new ToolRegistry();
	let executed = 0;
	registry.register(
		fixtureTool("a", {
			execute: async () => {
				executed++;
				return { content: [{ type: "text", text: "ran" }], details: null };
			},
		} as Partial<ToolEntrypoint>),
	);
	registry.register(fixtureTool("b"));
	const controller = new AbortController();
	controller.abort();
	const outcome = await runToolBatch(registry, [call("a"), call("b")], { mode: "sequential" }, { signal: controller.signal });
	assert.equal(executed, 0);
	assert.equal(outcome.results.length, 2);
	assert.deepEqual(statuses(outcome.results), ["failure", "failure"]);
	if (outcome.results[0].status === "failure") {
		assert.equal(outcome.results[0].error.details && typeof outcome.results[0].error.details === "object" && (outcome.results[0].error.details as Record<string, unknown>)["aborted"], true);
	}
	assert.deepEqual(outcome.cancelledCallIds, ["c_a", "c_b"]);
});

test("A2 协议拒绝全总性：未知工具占位失败（protocolError 标记），批内其余照常执行", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("known"));
	const outcome = await runToolBatch(registry, [call("known"), call("ghost"), call("known", "c_known2")]);
	assert.equal(outcome.results.length, 3);
	assert.deepEqual(statuses(outcome.results), ["success", "failure", "success"]);
	const ghost = outcome.results[1];
	if (ghost.status === "failure") {
		assert.equal(ghost.providerExtra?.["protocolError"], true);
		assert.match(ghost.error.message, /ghost/);
	} else assert.fail("未知工具应占位失败");
});

test("A2 批内单点失败是结果不是异常：其余调用照常完成", async () => {
	const registry = new ToolRegistry();
	registry.register(
		fixtureTool("bad", {
			execute: async () => {
				throw new Error("工具崩溃");
			},
		} as Partial<ToolEntrypoint>),
	);
	registry.register(fixtureTool("good"));
	const outcome = await runToolBatch(registry, [call("bad"), call("good")]);
	assert.deepEqual(statuses(outcome.results), ["failure", "success"]);
});

test("A2 钩子与更新透传：每次调用经过门禁，更新按 callId 区分", async () => {
	const registry = new ToolRegistry();
	let gateCount = 0;
	for (const name of ["a", "b"]) {
		registry.register(
			fixtureTool(name, {
				execute: async (_id, _params, _signal, onUpdate) => {
					onUpdate?.({ content: [{ type: "text", text: `进度-${name}` }] });
					return { content: [{ type: "text", text: name }], details: null };
				},
			} as Partial<ToolEntrypoint>),
		);
	}
	const updates: ToolExecutionUpdate[] = [];
	const outcome = await runToolBatch(registry, [call("a"), call("b")], {}, {
		hooks: {
			beforeToolCall: () => {
				gateCount++;
				return undefined;
			},
		},
		onUpdate: (u) => updates.push(u),
	});
	assert.equal(gateCount, 2);
	assert.deepEqual(updates.map((u) => u.callId).sort(), ["c_a", "c_b"]);
	assert.equal(outcome.results.length, 2);
});
