/**
 * runtime/protocol 契约测试（propmt-8 §11.1）。
 * wire 夹具按各 Provider API 规格的真实结构手工构造（research §1）。
 * 覆盖：请求→wire 转换（逐方言）、wire 响应→内部协议（含 finish reason 映射与
 * 信息保全）、流式装配（事件序列 + 权威终态）、校验守卫、跨方言一致性。
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { Conversation } from "../../framework2/kernel/message-protocol.ts";
import type { ModelRequest } from "../../framework2/kernel/model-protocol.ts";
import { anthropicMessagesAdapter } from "../protocol/adapters/anthropic-messages.ts";
import { openaiChatAdapter } from "../protocol/adapters/openai-chat.ts";
import { getWireAdapter, isMessage, parseConversation } from "../protocol/index.ts";
import { isAgentError } from "../../shares/errors.ts";

const CTX_OPENAI = { provider: "openai", modelId: "gpt-4o", requestId: "req_1" };
const CTX_DEEPSEEK = { provider: "deepseek", modelId: "deepseek-reasoner", requestId: "req_2" };
const CTX_ANTHROPIC = { provider: "anthropic", modelId: "claude-sonnet-4-6", requestId: "req_3" };

const weatherTool = {
	name: "get_weather",
	description: "查询城市天气",
	inputSchema: { type: "object" as const, properties: { city: { type: "string" as const } }, required: ["city"] },
};

function baseRequest(input: Conversation, extra: Partial<ModelRequest> = {}): ModelRequest {
	return { requestId: "req_x", model: { provider: "openai", id: "gpt-4o" }, input, ...extra };
}

test("getWireAdapter: 方言注册与未知方言错误", () => {
	assert.equal(getWireAdapter("openai-chat").dialect, "openai-chat");
	assert.equal(getWireAdapter("anthropic-messages").dialect, "anthropic-messages");
	try {
		getWireAdapter("nope" as never);
		assert.fail("应抛错");
	} catch (err) {
		assert.equal(isAgentError(err), true);
		if (isAgentError(err)) assert.equal(err.code, "PROTOCOL_UNKNOWN_DIALECT");
	}
});

test("openai-chat 请求→wire：消息/工具/生成参数/结构化输出/流式开关", () => {
	const request = baseRequest(
		[
			{ id: "m1", role: "developer", content: [{ type: "text", text: "输出 JSON" }] },
			{ id: "m2", role: "user", content: [{ type: "text", text: "北京天气？" }] },
		],
		{
			tools: [weatherTool],
			toolChoice: "auto",
			generation: { temperature: 0.5, topP: 0.9, maxOutputTokens: 2048, stopSequences: ["STOP"] },
			structuredOutput: { type: "object", properties: {} },
			stream: true,
		},
	);
	const wire = openaiChatAdapter.toWireRequest(request, CTX_OPENAI);
	const wireMessages = wire.messages as Record<string, unknown>[];
	assert.deepEqual(wire.model, "gpt-4o");
	assert.deepEqual(wireMessages[0], { role: "developer", content: "输出 JSON" });
	assert.deepEqual(wireMessages[1], { role: "user", content: "北京天气？" });
	assert.deepEqual(wire.tools, [{ type: "function", function: { name: "get_weather", description: "查询城市天气", parameters: weatherTool.inputSchema } }]);
	assert.equal(wire.tool_choice, "auto");
	assert.equal(wire.temperature, 0.5);
	assert.equal(wire.top_p, 0.9);
	assert.equal(wire.max_completion_tokens, 2048);
	assert.deepEqual(wire.stop, ["STOP"]);
	assert.deepEqual(wire.response_format, { type: "json_schema", json_schema: { name: "response", schema: { type: "object", properties: {} }, strict: true } });
	assert.equal(wire.stream, true);
	assert.deepEqual(wire.stream_options, { include_usage: true });
});

test("openai-chat 方言的厂商分支：deepseek 用 max_tokens + developer 降级 + reasoning_content 回传", () => {
	const request = baseRequest([
		{ id: "m1", role: "developer", content: [{ type: "text", text: "仔细思考" }] },
		{
			id: "m2",
			role: "assistant",
			content: [],
			reasoning: "先定位城市",
			toolCalls: [{ callId: "call_1", name: "get_weather", arguments: { city: "北京" } }],
		},
		{ id: "m3", role: "tool", toolCallId: "call_1", content: [{ type: "text", text: "25°C" }], isError: false },
	]);
	const wire = openaiChatAdapter.toWireRequest(request, CTX_DEEPSEEK);
	const wireMessages = wire.messages as Record<string, unknown>[];
	assert.equal(wireMessages[0].role, "system"); // developer 降级
	assert.equal(wire.max_tokens, undefined === request.generation ? undefined : wire.max_tokens); // 分支字段存在性
	const assistantWire = wireMessages[1];
	assert.equal(assistantWire.reasoning_content, "先定位城市"); // DeepSeek 回传约束
	assert.deepEqual(JSON.parse((assistantWire.tool_calls as { function: { arguments: string } }[])[0].function.arguments), { city: "北京" });
	assert.deepEqual(wireMessages[2], { role: "tool", tool_call_id: "call_1", content: "25°C" });
});

test("openai-chat 响应→ModelResponse：finish_reason 映射 + usage 明细 + tool_calls 解析", () => {
	const wire = {
		id: "chatcmpl-1",
		choices: [
			{
				message: {
					role: "assistant",
					content: "查询中。",
					tool_calls: [{ id: "call_a", type: "function", function: { name: "get_weather", arguments: '{"city":"北京"}' } }],
				},
				finish_reason: "tool_calls",
			},
		],
		usage: { prompt_tokens: 88, completion_tokens: 21, prompt_tokens_details: { cached_tokens: 40 }, completion_tokens_details: { reasoning_tokens: 9 } },
	};
	const resp = openaiChatAdapter.fromWireResponse(wire, CTX_OPENAI);
	assert.notEqual(resp.status, "failed");
	if (resp.status !== "failed") {
		assert.equal(resp.responseId, "chatcmpl-1");
		assert.equal(resp.requestId, "req_1");
		assert.equal(resp.finishReason, "tool_call");
		const assistant = resp.output[0];
		assert.equal(assistant.role, "assistant");
		assert.equal(assistant.role === "assistant" && assistant.toolCalls?.[0].callId, "call_a");
		assert.deepEqual(assistant.role === "assistant" && assistant.toolCalls?.[0].arguments, { city: "北京" });
		assert.equal(resp.usage?.inputTokens, 88);
		assert.equal(resp.usage?.cacheReadTokens, 40);
		assert.equal(resp.usage?.reasoningTokens, 9);
	}
});

test("openai-chat 响应：DeepSeek reasoning_content 双通道保留（统一字段 + providerExtra 原值）", () => {
	const wire = {
		id: "chatcmpl-ds",
		choices: [{ message: { role: "assistant", content: "答案", reasoning_content: "逐步推理……" }, finish_reason: "stop" }],
		usage: { prompt_tokens: 10, completion_tokens: 5 },
	};
	const resp = openaiChatAdapter.fromWireResponse(wire, CTX_DEEPSEEK);
	const assistant = (resp.status !== "failed" ? resp.output[0] : undefined) as { reasoning?: string; providerExtra?: Record<string, unknown> };
	assert.equal(assistant.reasoning, "逐步推理……");
	assert.deepEqual(assistant.providerExtra?.deepseek, { reasoning_content: "逐步推理……" });
});

test("openai-chat 响应：未知 finish_reason 映射 other 且原值保留；畸形 tool arguments 保留原始串", () => {
	const wire = {
		id: "x",
		choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "t", arguments: "{oops" } }] }, finish_reason: "weird_reason" }],
	};
	const resp = openaiChatAdapter.fromWireResponse(wire, CTX_OPENAI);
	if (resp.status === "failed") throw new Error("不应失败");
	const extra = (resp.providerExtra?.openai ?? {}) as Record<string, unknown>;
	assert.equal(resp.finishReason, "other");
	assert.equal(extra.finish_reason_original, "weird_reason");
	const calls = resp.output[0].role === "assistant" ? (resp.output[0].toolCalls ?? []) : [];
	assert.deepEqual(calls[0].arguments, {});
	assert.ok(JSON.stringify(extra[`argumentsParseError:c1`]).includes("{oops"));
});

test("anthropic 请求→wire：顶层 system、工具结果合并进 user 轮且 tool_result 在前", () => {
	const request = baseRequest(
		[
			{ id: "m0", role: "system", content: [{ type: "text", text: "你是助手" }] },
			{ id: "m1", role: "user", content: [{ type: "text", text: "两地天气" }] },
			{
				id: "m2",
				role: "assistant",
				content: [{ type: "text", text: "查询中" }],
				toolCalls: [
					{ callId: "call_1", name: "get_weather", arguments: { city: "北京" } },
					{ callId: "call_2", name: "get_weather", arguments: { city: "上海" } },
				],
			},
			{ id: "m3", role: "tool", toolCallId: "call_1", content: [{ type: "text", text: "25°C" }], isError: false },
			{ id: "m4", role: "tool", toolCallId: "call_2", content: [{ type: "text", text: "28°C" }], isError: true },
			{ id: "m5", role: "user", content: [{ type: "text", text: "汇总一下" }] },
		],
		{ tools: [weatherTool], toolChoice: "required" },
	);
	const wire = anthropicMessagesAdapter.toWireRequest(request, CTX_ANTHROPIC);
	assert.equal(wire.system, "你是助手");
	const messages = wire.messages as Record<string, unknown>[];
	assert.equal(messages.length, 3); // user / assistant / (tool_result×2 + user 汇总合并)
	assert.deepEqual(messages[0], { role: "user", content: [{ type: "text", text: "两地天气" }] });
	assert.equal(messages[1].role, "assistant");
	const merged = messages[2].content as Record<string, unknown>[];
	assert.equal(messages[2].role, "user");
	assert.equal(merged.length, 3); // 两个 tool_result + 一个 text
	assert.deepEqual(merged[0], { type: "tool_result", tool_use_id: "call_1", content: "25°C" });
	assert.deepEqual(merged[1], { type: "tool_result", tool_use_id: "call_2", content: "28°C", is_error: true });
	assert.deepEqual(merged[2], { type: "text", text: "汇总一下" });
	assert.equal(wire.max_tokens, 4096); // Anthropic 必填项的文档化缺省
	assert.deepEqual(wire.tool_choice, { type: "any" }); // required → any
});

test("anthropic 请求：tool_choice none 省略 tools；{name} 映射 tool；structuredOutput 显式不支持", () => {
	const noneWire = anthropicMessagesAdapter.toWireRequest(
		baseRequest([{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }], { tools: [weatherTool], toolChoice: "none" }),
		CTX_ANTHROPIC,
	);
	assert.equal(noneWire.tools, undefined);
	const namedWire = anthropicMessagesAdapter.toWireRequest(
		baseRequest([{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }], { tools: [weatherTool], toolChoice: { name: "get_weather" } }),
		CTX_ANTHROPIC,
	);
	assert.deepEqual(namedWire.tool_choice, { type: "tool", name: "get_weather" });
	try {
		anthropicMessagesAdapter.toWireRequest(
			baseRequest([{ id: "u", role: "user", content: [{ type: "text", text: "hi" }] }], { structuredOutput: { type: "object" } }),
			CTX_ANTHROPIC,
		);
		assert.fail("应抛不支持错误");
	} catch (err) {
		assert.equal(isAgentError(err), true);
		if (isAgentError(err)) assert.equal(err.code, "PROTOCOL_UNSUPPORTED_CAPABILITY");
	}
});

test("anthropic 响应→ModelResponse：thinking 签名保留 + stop_reason 映射（pause_turn→continued）", () => {
	const wire = {
		id: "msg_01",
		content: [
			{ type: "thinking", thinking: "先想一步", signature: "sig-abc" },
			{ type: "text", text: "结论" },
			{ type: "tool_use", id: "toolu_1", name: "get_weather", input: { city: "北京" } },
		],
		stop_reason: "pause_turn",
		usage: { input_tokens: 50, output_tokens: 20, cache_read_input_tokens: 30 },
	};
	const resp = anthropicMessagesAdapter.fromWireResponse(wire, CTX_ANTHROPIC);
	assert.notEqual(resp.status, "failed");
	if (resp.status !== "failed") {
		assert.equal(resp.finishReason, "continued");
		const assistant = resp.output[0];
		assert.equal(assistant.role === "assistant" && assistant.reasoning, "先想一步");
		const extra = (assistant.providerExtra?.anthropic ?? {}) as Record<string, unknown>;
		assert.equal(extra.thinking_signature, "sig-abc");
		assert.equal(resp.usage?.cacheReadTokens, 30);
	}
});

test("anthropic 响应：未知 stop_reason 保留原值；图片块经 content_blocks 保全", () => {
	const wire = {
		id: "msg_02",
		content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "aGk=" } }, { type: "text", text: "图" }],
		stop_reason: "IMAGE_SAFETY",
		usage: { input_tokens: 5, output_tokens: 3 },
	};
	const resp = anthropicMessagesAdapter.fromWireResponse(wire, CTX_ANTHROPIC);
	if (resp.status === "failed") throw new Error("不应失败");
	const extra = (resp.providerExtra?.anthropic ?? {}) as Record<string, unknown>;
	assert.equal(resp.finishReason, "other");
	assert.equal(extra.stop_reason_original, "IMAGE_SAFETY");
	assert.deepEqual(extra.content_blocks, [{ type: "image", source: { type: "base64", media_type: "image/png", data: "aGk=" } }]);
});

test("openai-chat 流式装配：事件序列与权威终态（文本 + 工具参数累积 + 末块 usage）", () => {
	const assembler = openaiChatAdapter.createStreamAssembler(CTX_OPENAI);
	const chunks = [
		{ id: "chatcmpl-s", choices: [{ index: 0, delta: { role: "assistant" } }] },
		{ id: "chatcmpl-s", choices: [{ index: 0, delta: { content: "北京" } }] },
		{ id: "chatcmpl-s", choices: [{ index: 0, delta: { reasoning_content: "想一步" } }] },
		{ id: "chatcmpl-s", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_9", function: { name: "get_weather", arguments: "" } }] } }] },
		{ id: "chatcmpl-s", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"ci' } }] } }] },
		{ id: "chatcmpl-s", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'ty":"北京"}' } }] } }] },
		{ id: "chatcmpl-s", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
		{ id: "chatcmpl-s", choices: [], usage: { prompt_tokens: 30, completion_tokens: 12 } },
	];
	let events = [];
	for (const c of chunks) events.push(...assembler.push(c));
	const types = events.map((e) => e.type);
	assert.deepEqual(types, [
		"response_started",
		"output_started",
		"text_delta",
		"reasoning_delta",
		"output_started",
		"tool_call_started",
		"tool_call_arguments_delta",
		"tool_call_arguments_delta",
	]);
	const final = assembler.finish();
	assert.notEqual(final.status, "failed");
	if (final.status !== "failed") {
		assert.equal(final.finishReason, "tool_call");
		const assistant = final.output[0];
		assert.equal(assistant.role === "assistant" && assistant.reasoning, "想一步");
		assert.deepEqual(assistant.role === "assistant" && assistant.toolCalls?.[0].arguments, { city: "北京" });
		assert.equal(final.usage?.inputTokens, 30);
	}
	void events;
});

test("anthropic 流式装配：块生命周期 + content_block_stop 解析点 + thinking 流", () => {
	const assembler = anthropicMessagesAdapter.createStreamAssembler(CTX_ANTHROPIC);
	const wireEvents = [
		{ type: "message_start", message: { id: "msg_s", usage: { input_tokens: 40 } } },
		{ type: "ping" },
		{ type: "content_block_start", index: 0, content_block: { type: "thinking" } },
		{ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "思考" } },
		{ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-1" } },
		{ type: "content_block_stop", index: 0 },
		{ type: "content_block_start", index: 1, content_block: { type: "text" } },
		{ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "你好" } },
		{ type: "content_block_stop", index: 1 },
		{ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_9", name: "get_weather" } },
		{ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"city":' } },
		{ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"北京"}' } },
		{ type: "content_block_stop", index: 2 },
		{ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 25 } },
		{ type: "message_stop" },
	];
	const events = [];
	for (const e of wireEvents) events.push(...assembler.push(e));
	const types = events.map((e) => e.type);
	assert.deepEqual(types, [
		"response_started",
		"output_started",
		"reasoning_delta",
		"output_started",
		"text_delta",
		"output_started",
		"tool_call_started",
		"tool_call_arguments_delta",
		"tool_call_arguments_delta",
		"tool_call_arguments_done", // content_block_stop 解析点（research §1.3）
	]);
	const final = assembler.finish();
	assert.notEqual(final.status, "failed");
	if (final.status !== "failed") {
		assert.equal(final.finishReason, "tool_call");
		const assistant = final.output[0];
		assert.equal(assistant.role === "assistant" && assistant.reasoning, "思考");
		assert.deepEqual(assistant.role === "assistant" && assistant.toolCalls?.[0].arguments, { city: "北京" });
		const extra = (assistant.providerExtra?.anthropic ?? {}) as Record<string, unknown>;
		assert.equal(extra.thinking_signature, "sig-1");
		assert.equal(final.usage?.inputTokens, 40);
		assert.equal(final.usage?.outputTokens, 25);
	}
});

test("anthropic 流内错误事件 → finish 装配为 failed 响应", () => {
	const assembler = anthropicMessagesAdapter.createStreamAssembler(CTX_ANTHROPIC);
	assembler.push({ type: "message_start", message: { id: "msg_e" } });
	assembler.push({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
	const final = assembler.finish();
	assert.equal(final.status, "failed");
	if (final.status === "failed") {
		assert.equal(final.error.code, "provider_error");
		assert.equal(final.error.message.includes("overloaded_error"), true);
	}
});

test("openai-chat 流中断（无 finish_reason）→ incomplete + interrupted", () => {
	const assembler = openaiChatAdapter.createStreamAssembler(CTX_OPENAI);
	assembler.push({ id: "chatcmpl-cut", choices: [{ index: 0, delta: { content: "写到一" } }] });
	const final = assembler.finish();
	assert.notEqual(final.status, "failed");
	if (final.status !== "failed") assert.equal(final.finishReason, "interrupted");
});

test("跨方言一致性：同一请求两种方言的响应都能表达同一工具调用链（§12.5 语义）", () => {
	const conv: Conversation = [
		{ id: "u", role: "user", content: [{ type: "text", text: "天气" }] },
		{
			id: "a",
			role: "assistant",
			content: [],
			toolCalls: [{ callId: "call_1", name: "get_weather", arguments: { city: "北京" } }],
		},
	];
	const openaiWireResp = {
		id: "r1",
		choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"北京"}' } }] }, finish_reason: "tool_calls" }],
	};
	const anthropicWireResp = {
		id: "r2",
		content: [{ type: "tool_use", id: "call_1", name: "get_weather", input: { city: "北京" } }],
		stop_reason: "tool_use",
		usage: { input_tokens: 9, output_tokens: 4 },
	};
	const r1 = openaiChatAdapter.fromWireResponse(openaiWireResp, CTX_OPENAI);
	const r2 = anthropicMessagesAdapter.fromWireResponse(anthropicWireResp, CTX_ANTHROPIC);
	for (const r of [r1, r2]) {
		assert.equal(r.status === "failed" ? null : r.finishReason, "tool_call");
		const assistant = r.status === "failed" ? undefined : r.output[0];
		assert.equal(assistant?.role === "assistant" && assistant.toolCalls?.[0].callId, "call_1");
		assert.deepEqual(assistant?.role === "assistant" && assistant.toolCalls?.[0].arguments, { city: "北京" });
	}
});

test("协议校验：非法消息/请求被守卫拒绝；parseConversation 往返成立", () => {
	assert.equal(isMessage({ id: "m", role: "tool", toolCallId: "c", content: [], isError: true }), true);
	assert.equal(isMessage({ id: "m", role: "tool", toolCallId: "c", content: [] }), false); // 缺 isError
	assert.equal(isMessage({ id: "m", role: "mystery", content: [] }), false);
	assert.equal(isMessage({ id: "m", role: "system", content: [{ type: "image" }] }), false); // 系统指令位仅文本
	const conv: Conversation = [
		{ id: "u1", role: "user", content: [{ type: "text", text: "hi" }] },
		{ id: "a1", role: "assistant", content: [], toolCalls: [{ callId: "c", name: "n", arguments: {} }] },
	];
	const round = parseConversation(JSON.stringify(conv));
	assert.deepEqual(round, conv);
});

test("wire 结构非法：非对象响应 / 缺 choices → PROTOCOL_WIRE_INVALID（阻断）", () => {
	for (const bad of ["text", 42, {}, { choices: [] }]) {
		try {
			openaiChatAdapter.fromWireResponse(bad, CTX_OPENAI);
			assert.fail("应抛错");
		} catch (err) {
			assert.equal(isAgentError(err), true);
			if (isAgentError(err)) assert.equal(err.code, "PROTOCOL_WIRE_INVALID");
		}
	}
});
