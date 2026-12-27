/**
 * Tool Protocol 执行边界——机制层契约测试（propmt-9 §9.1/§14.3）。
 *
 * 覆盖：注册表（识别/定义/重复/非法入口）、参数校验（coerce 管线与 vendor
 * agent-loop 同款）、错误分类（invalid_arguments/execution_failed/internal_error/
 * aborted）、completion 策略、信息保全（details → providerExtra）、
 * ToolResult → ToolResultMessage、调用标识关联、与 Model/Message 协议适配器
 * 的跨模块一致性（§12.5）。
 * 工具行为级测试（真实 bin.ts）见 fs-tools/pfetch/task-tools 套件。
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { Conversation } from "../../../framework2/kernel/message-protocol.ts";
import type { ModelRequest } from "../../../framework2/kernel/model-protocol.ts";
import type { ToolCall } from "../../../framework2/kernel/tool-protocol.ts";
import {
	createAgentToolRegistry,
	executeToolCall,
	toolResultToMessage,
	ToolRegistry,
	type CompletionDecision,
	type ToolEntrypoint,
} from "../../protocol/index.ts";
import { openaiChatAdapter } from "../../protocol/adapters/openai-chat.ts";
import { anthropicMessagesAdapter } from "../../protocol/adapters/anthropic-messages.ts";
import { isAgentError } from "../../../shares/errors.ts";

const CTX = { provider: "openai", modelId: "gpt-4o" };

/** 固定 schema/执行的夹具工具。 */
function fixtureTool(name: string, overrides: Partial<ToolEntrypoint> & { schema?: unknown } = {}): ToolEntrypoint {
	return {
		name,
		label: `L-${name}`,
		description: `fixture ${name}`,
		parameters: overrides.schema ?? { type: "object", properties: { x: { type: "number" } }, required: ["x"] },
		...overrides,
		execute: overrides.execute ?? (async (id: string, params: Record<string, unknown>) => ({
			content: [{ type: "text", text: `ran ${name} id=${id} x=${String(params["x"])}` }],
			details: { n: params["x"] },
		})),
	} as ToolEntrypoint;
}

const call = (name: string, args: Record<string, unknown>, callId = "call_t"): ToolCall => ({ callId, name, arguments: args as never });

test("注册表：注册/查找/列表/定义映射（label→title、inputSchema 透传）", () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("alpha"));
	registry.register({ ...fixtureTool("beta", { label: undefined }) });
	assert.deepEqual(registry.names(), ["alpha", "beta"]);
	assert.equal(registry.get("alpha")?.name, "alpha");
	assert.equal(registry.get("missing"), undefined);
	const [d1, d2] = registry.definitions();
	assert.equal(d1.name, "alpha");
	assert.equal(d1.title, "L-alpha");
	assert.equal(d1.description, "fixture alpha");
	assert.deepEqual(d1.inputSchema.required, ["x"]);
	assert.equal(d2.title, undefined); // 无 label 不虚构
});

test("注册表：重复注册抛阻断错误；非法入口抛错", () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("dupe"));
	assert.throws(() => registry.register(fixtureTool("dupe")), (err: unknown) => {
		assert.equal(isAgentError(err), true);
		if (isAgentError(err)) {
			assert.equal(err.code, "TOOL_DUPLICATE_NAME");
			assert.equal(err.severity, "fatal");
		}
		return true;
	});
	assert.throws(() => registry.register({ name: "broken", description: "d", parameters: {} } as ToolEntrypoint), (err: unknown) => {
		assert.equal(isAgentError(err), true);
		if (isAgentError(err)) assert.equal(err.code, "TOOL_INVALID_ENTRYPOINT");
		return true;
	});
});

test("注册期 fail-fast：工具名不符合 framework2 ToolName 规范即拒绝（不再等首次调用）", () => {
	const registry = new ToolRegistry();
	for (const bad of ["1abc", "bad name", "工具", "a".repeat(65)]) {
		assert.throws(() => registry.register(fixtureTool(bad)), (err: unknown) => {
			assert.equal(isAgentError(err), true);
			if (isAgentError(err)) {
				assert.equal(err.code, "TOOL_INVALID_ENTRYPOINT");
				assert.match(err.message, /规范|ToolName/);
			}
			return true;
		});
	}
	// 合法边界（fw2 规范：点号/连字符/数字允许；64 字符上限）
	const ok = new ToolRegistry();
	ok.register(fixtureTool("a.b-c_d9"));
	ok.register(fixtureTool("x".repeat(64)));
	assert.deepEqual(ok.names().length, 2);
});

test("注册期 fail-fast：参数 Schema 无法编译即拒绝（TOOL_SCHEMA_INVALID 提前到装配期）", () => {
	const registry = new ToolRegistry();
	assert.throws(() => registry.register(fixtureTool("badSchema", { schema: 42 })), (err: unknown) => {
		assert.equal(isAgentError(err), true);
		if (isAgentError(err)) {
			assert.equal(err.code, "TOOL_SCHEMA_INVALID");
			assert.match(err.message, /无法编译/);
		}
		return true;
	});
});

test("outputSchema 定义透传（B1）：声明 → definitions 携带；未声明 → 不虚构", () => {
	const registry = new ToolRegistry();
	registry.register(
		fixtureTool("withOut", { schema: { type: "object", properties: { x: { type: "number" } }, required: ["x"] }, outputSchema: { type: "object", properties: { total: { type: "number" } } } }),
	);
	registry.register(fixtureTool("noOut"));
	const defs = registry.definitions();
	const withDef = defs.find((d) => d.name === "withOut");
	assert.deepEqual(withDef?.outputSchema, { type: "object", properties: { total: { type: "number" } } });
	assert.equal(defs.find((d) => d.name === "noOut")?.outputSchema, undefined);
});

test("失败路径 details 保全（B2）：isError 自声明的 details 经 providerExtra 保留（vendor「details kept」语义）", async () => {
	const registry = new ToolRegistry();
	registry.register(
		fixtureTool("selffail2", { execute: async () => ({ content: [{ type: "text", text: "目标只读" }], details: { path: "/etc/hosts", attempted: true }, isError: true }) }),
	);
	const result = await executeToolCall(registry, call("selffail2", { x: 1 }));
	assert.equal(result.status, "failure");
	if (result.status === "failure") {
		assert.equal(result.error.code, "execution_failed");
		assert.deepEqual(result.providerExtra?.["details"], { path: "/etc/hosts", attempted: true });
		assert.equal("structured" in result, false); // fw2/MCP：failure 不携带 structured
	}
});

test("durationMs 观测（B4）：成功/抛错路径均记录耗时（数值毫秒）；校验失败不计时", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("timing", { execute: async () => { await new Promise((r) => setTimeout(r, 25)); return { content: [{ type: "text", text: "ok" }] }; } }));
	registry.register(fixtureTool("boomTiming", { execute: async () => { throw new Error("x"); } }));
	const okResult = await executeToolCall(registry, call("timing", { x: 1 }, "c1"));
	assert.equal(okResult.status, "success");
	if (okResult.status === "success") {
		const d = okResult.providerExtra?.["durationMs"];
		assert.equal(typeof d, "number");
		assert.ok((d as number) >= 20, `耗时记录异常：${String(d)}`);
	}
	const boom = await executeToolCall(registry, call("boomTiming", { x: 1 }, "c2"));
	assert.equal(boom.status, "failure");
	if (boom.status === "failure") {
		assert.equal(typeof boom.providerExtra?.["durationMs"], "number");
	}
	const invalid = await executeToolCall(registry, call("timing", {}, "c3")); // 缺必填 → 校验失败
	assert.equal(invalid.status, "failure");
	assert.equal(invalid.providerExtra, undefined); // 工具未运行，无耗时
});

test("默认装配：8 包 26 工具全部注册，定义完整（read 的 path Schema 在位）", () => {
	const dir = mkdtemp();
	try {
		const registry = createAgentToolRegistry({ cwd: dir, taskOptions: { dataDir: join(dir, "td") } });
		assert.equal(registry.names().length, 26);
		for (const expected of ["read", "write", "grep", "glob", "listf", "pfetch", "task_todo", "task_approval", "task_observability"]) {
			assert.ok(registry.names().includes(expected), `缺少工具 ${expected}`);
		}
		const read = registry.definitions().find((d) => d.name === "read");
		assert.ok(read);
		assert.equal(read.title, "Read");
		assert.equal((read.inputSchema.properties?.["path"] as { type?: string } | undefined)?.type, "string");
		const grep = registry.definitions().find((d) => d.name === "grep");
		assert.ok(grep);
		// fw2 JsonSchema.type 数组扩展（本轮协议扩展）真实承载 grep include/exclude
		assert.deepEqual((grep.inputSchema.properties?.["include"] as { type?: unknown } | undefined)?.type, ["string", "array"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("未知工具：协议层拒绝（AgentError，不产生 ToolResult）", async () => {
	const registry = new ToolRegistry();
	await assert.rejects(executeToolCall(registry, call("ghost", {})), (err: unknown) => {
		assert.equal(isAgentError(err), true);
		if (isAgentError(err)) {
			assert.equal(err.code, "TOOL_UNKNOWN_TOOL");
			assert.equal(err.severity, "recoverable");
		}
		return true;
	});
});

test("缺失 callId：阻断错误（关联标识必填）", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("x"));
	await assert.rejects(executeToolCall(registry, { callId: "", name: "x", arguments: { x: 1 } }), (err: unknown) => {
		assert.equal(isAgentError(err), true);
		if (isAgentError(err)) assert.equal(err.code, "TOOL_CALL_ID_MISSING");
		return true;
	});
});

test("参数校验：必填缺失/不可纠正类型/枚举违规 → failure(invalid_arguments) 且逐字段定位", async () => {
	const registry = new ToolRegistry();
	registry.register(
		fixtureTool("e", { schema: { type: "object", properties: { mode: { type: "string", enum: ["a", "b"] }, n: { type: "number" } }, required: ["n"] } }),
	);
	const missing = await executeToolCall(registry, call("e", {}));
	assert.equal(missing.status, "failure");
	if (missing.status === "failure") {
		assert.equal(missing.error.code, "invalid_arguments");
		assert.match(missing.error.message, /n/);
		assert.equal(missing.callId, "call_t");
	}
	const badType = await executeToolCall(registry, call("e", { n: "abc" }, "c2"));
	assert.equal(badType.status === "failure" ? badType.error.code : "", "invalid_arguments");
	const badEnum = await executeToolCall(registry, call("e", { n: 1, mode: "bogus" }, "c3"));
	assert.equal(badEnum.status === "failure" ? badEnum.error.code : "", "invalid_arguments");
});

test("参数 coerce：字符串数字按 vendor 管线纠正（仓库既有工具调用约定）", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("coerce"));
	const result = await executeToolCall(registry, call("coerce", { x: "42" }));
	assert.equal(result.status, "success");
	if (result.status === "success") assert.match(result.content[0].type === "text" ? result.content[0].text : "", /x=42/);
});

test("错误分类：throw Error → execution_failed；{kind:invalid-params} → invalid_arguments；非 Error → internal_error", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("boom", { execute: async () => { throw new Error("磁盘写入失败"); } }));
	registry.register(fixtureTool("badp", { execute: async () => { throw Object.assign(new Error("参数越界"), { kind: "invalid-params" }); } }));
	registry.register(fixtureTool("weird", { execute: async () => { throw "字符串异常"; } }));
	const r1 = await executeToolCall(registry, call("boom", { x: 1 }, "c1"));
	assert.equal(r1.status === "failure" ? r1.error.code : "", "execution_failed");
	if (r1.status === "failure") assert.match(r1.error.message, /磁盘写入失败/); // 原因不丢失
	const r2 = await executeToolCall(registry, call("badp", { x: 1 }, "c2"));
	assert.equal(r2.status === "failure" ? r2.error.code : "", "invalid_arguments");
	if (r2.status === "failure") assert.deepEqual((r2.error.details as { toolErrorKind?: string } | undefined)?.toolErrorKind, "invalid-params");
	const r3 = await executeToolCall(registry, call("weird", { x: 1 }, "c3"));
	assert.equal(r3.status === "failure" ? r3.error.code : "", "internal_error");
});

test("中止信号：透传给工具；AbortError → failure 且 details 标注 aborted", async () => {
	const registry = new ToolRegistry();
	let received: AbortSignal | undefined;
	registry.register(
		fixtureTool("slow", {
			execute: async (_id: string, _p: Record<string, unknown>, signal?: AbortSignal) => {
				received = signal;
				await new Promise((r) => setTimeout(r, 30));
				if (signal?.aborted) throw Object.assign(new Error("Operation aborted"), { name: "AbortError" });
				return { content: [{ type: "text", text: "done" }] };
			},
		}),
	);
	const controller = new AbortController();
	const pending = executeToolCall(registry, call("slow", { x: 1 }, "c_abort"), { signal: controller.signal });
	controller.abort();
	const result = await pending;
	assert.equal(received?.aborted, true); // 信号已透传
	assert.equal(result.status, "failure");
	if (result.status === "failure") {
		assert.equal(result.error.code, "execution_failed");
		assert.equal((result.error.details as { aborted?: boolean } | undefined)?.aborted, true);
	}
});

test("isError 自声明 → failure（不伪装成功）；content 保留为面向模型的说明", async () => {
	const registry = new ToolRegistry();
	registry.register(
		fixtureTool("selffail", { execute: async () => ({ content: [{ type: "text", text: "目标只读" }], isError: true }) }),
	);
	const result = await executeToolCall(registry, call("selffail", { x: 1 }));
	assert.equal(result.status, "failure");
	if (result.status === "failure") {
		assert.equal(result.error.code, "execution_failed");
		assert.match(result.content[0].type === "text" ? result.content[0].text : "", /目标只读/);
	}
});

test("completion 策略：注册方声明 partial/continuation；缺省 complete", async () => {
	const registry = new ToolRegistry();
	const policy = (details: unknown): CompletionDecision => {
		const d = details as { n?: number };
		return d.n !== undefined && d.n > 10 ? { completion: "partial", moreAvailable: true, continuation: "token-1" } : { completion: "complete" };
	};
	registry.register(fixtureTool("paged"), { completionPolicy: policy });
	const complete = await executeToolCall(registry, call("paged", { x: 5 }, "c1"));
	assert.equal(complete.status === "success" ? complete.completion : "", "complete");
	const partial = await executeToolCall(registry, call("paged", { x: 99 }, "c2"));
	assert.equal(partial.status, "success");
	if (partial.status === "success") {
		assert.equal(partial.completion, "partial");
		assert.equal(partial.moreAvailable, true);
		assert.equal(partial.continuation, "token-1");
	}
});

test("信息保全：details → providerExtra.details；不可序列化明细降级字符串；structuredContent → structured", async () => {
	const registry = new ToolRegistry();
	registry.register(
		fixtureTool("rich", {
			execute: async () => ({ content: [{ type: "text", text: "ok" }], details: { matches: [1, 2], flag: true }, structuredContent: { total: 2 } }),
		}),
	);
	const result = await executeToolCall(registry, call("rich", { x: 1 }));
	assert.equal(result.status, "success");
	if (result.status === "success") {
		assert.deepEqual(result.providerExtra?.["details"], { matches: [1, 2], flag: true });
		assert.deepEqual(result.structured, { total: 2 });
	}
});

test("调用标识关联：并行多调用结果各自携带正确 callId（不混淆）", async () => {
	const registry = new ToolRegistry();
	registry.register(fixtureTool("idc", { execute: async (id: string) => ({ content: [{ type: "text", text: `id=${id}` }] }) }));
	const [a, b, c] = await Promise.all([
		executeToolCall(registry, call("idc", { x: 1 }, "call_a")),
		executeToolCall(registry, call("idc", { x: 2 }, "call_b")),
		executeToolCall(registry, call("idc", { x: 3 }, "call_c")),
	]);
	assert.deepEqual(
		[a, b, c].map((r) => r.callId),
		["call_a", "call_b", "call_c"],
	);
	const firstText = a.status === "success" && a.content[0].type === "text" ? a.content[0].text : "";
	assert.match(firstText, /call_a/);
});

test("ToolResult → ToolResultMessage：isError/structured/图片映射/toolName 关联", () => {
	const registry = new ToolRegistry();
	registry.register(
		fixtureTool("img", {
			execute: async () => ({
				content: [{ type: "text", text: "图" }, { type: "image", data: "aGk=", mimeType: "image/png" }],
				structuredContent: { w: 1 },
			}),
		}),
	);
	registry.register(fixtureTool("f", { execute: async () => { throw new Error("x"); } }));
	return executeToolCall(registry, call("img", { x: 1 }, "ci")).then((success) => {
		const m1 = toolResultToMessage(success, { toolName: "img", id: "m-1" });
		assert.equal(m1.role, "tool");
		assert.equal(m1.toolCallId, "ci");
		assert.equal(m1.toolName, "img");
		assert.equal(m1.id, "m-1");
		assert.equal(m1.isError, false);
		assert.deepEqual(m1.content[1], { type: "image", source: { kind: "base64", mediaType: "image/png", data: "aGk=" } });
		assert.deepEqual(m1.structured, { w: 1 });
		return executeToolCall(registry, call("f", { x: 1 }, "cf")).then((failure) => {
			const m2 = toolResultToMessage(failure);
			assert.equal(m2.isError, true);
			assert.match(m2.content[0].type === "text" ? m2.content[0].text : "", /x/);
		});
	});
});

test("跨模块：注册表定义进 ModelRequest.tools → openai 适配器 wire 正确；结果消息回 anthro-pic tool_result 关联", async () => {
	const dir = mkdtemp();
	try {
		const registry = createAgentToolRegistry({ cwd: dir, taskOptions: { dataDir: join(dir, "td") } });
		const defs = registry.definitions();
		const request: ModelRequest = { requestId: "req_x", model: { provider: "openai", id: "gpt-4o" }, input: [], tools: defs.slice(0, 5), toolChoice: "auto" };
		const wire = openaiChatAdapter.toWireRequest(request, CTX);
		assert.equal((wire.tools as { function: { name: string } }[]).length, 5);
		assert.equal((wire.tools as { function: { name: string } }[])[0].function.name, defs[0].name);

		// 工具结果 → 消息 → 两方言回传（调用标识关联链）
		const result = await executeToolCall(registry, call("read", { path: "任何不存在的文件" }, "call_link"));
		assert.equal(result.status, "failure");
		const message = toolResultToMessage(result, { toolName: "read" });
		const conversation: Conversation = [
			{ id: "a1", role: "assistant", content: [], toolCalls: [{ callId: "call_link", name: "read", arguments: { path: "任何不存在的文件" } }] },
			message,
		];
		const openaiWire = openaiChatAdapter.toWireRequest({ requestId: "r", model: { provider: "openai", id: "gpt-4o" }, input: conversation }, CTX);
		assert.deepEqual((openaiWire.messages as Record<string, unknown>[])[1], { role: "tool", tool_call_id: "call_link", content: message.content[0].type === "text" ? message.content[0].text : "" });
		const anthroWire = anthropicMessagesAdapter.toWireRequest({ requestId: "r", model: { provider: "anthropic", id: "claude-sonnet-4-6" }, input: conversation }, { provider: "anthropic", modelId: "claude-sonnet-4-6" });
		const anthroMessages = anthroWire.messages as { role: string; content: { type: string; tool_use_id?: string; is_error?: boolean }[] }[];
		const toolResultBlock = anthroMessages.at(-1)?.content[0];
		assert.equal(toolResultBlock?.type, "tool_result");
		assert.equal(toolResultBlock?.tool_use_id, "call_link");
		assert.equal(toolResultBlock?.is_error, true);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

/* ---------- 临时目录助手（§9.8 隔离） ---------- */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
function mkdtemp(): string {
	return mkdtempSync(join(tmpdir(), "agent9-"));
}
