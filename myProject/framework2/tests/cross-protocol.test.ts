/**
 * 跨协议契约测试（规格 §12.5）：验证三协议之间的契约兼容性，不实现 Agent Loop。
 *
 * 核心链路：模型响应含工具调用 → 可由 Message Protocol 表示 → 工具调用映射到
 * Tool Protocol 调用契约 → 工具执行结果映射回合法消息表示 → 模型交互契约
 * 能以结果消息序列继续（会话续传）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { ToolCall, ToolDefinition, ToolResult, ToolResultFailure, ToolResultSuccess } from "../kernel/tool-protocol.ts";
import type {
	AssistantMessage,
	Conversation,
	ToolResultMessage,
	UserMessage,
} from "../kernel/message-protocol.ts";
import type { ModelRequest, ModelResponse, ModelResponseFinished } from "../kernel/model-protocol.ts";

/** 天气查询的端到端契约夹具：定义 → 调用 → 结果 → 续传。 */
const weatherTool: ToolDefinition = {
	name: "get_weather",
	description: "查询城市天气",
	inputSchema: {
		type: "object",
		properties: { city: { type: "string", description: "城市名" } },
		required: ["city"],
		additionalProperties: false,
	},
	outputSchema: {
		type: "object",
		properties: { temperatureC: { type: "number" }, condition: { type: "string" } },
		required: ["temperatureC"],
	},
};

test("链路 1: 模型响应的工具调用可由 Message Protocol 完整表示", () => {
	const response: ModelResponseFinished = {
		responseId: "resp_1",
		requestId: "req_1",
		status: "completed",
		finishReason: "tool_call",
		output: [
			{
				id: "msg_a",
				role: "assistant",
				content: [{ type: "text", text: "我来查一下。" }],
				toolCalls: [{ callId: "call_1", name: "get_weather", arguments: { city: "北京" } }],
			},
		],
		usage: { inputTokens: 88, outputTokens: 21 },
	};
	const assistantMsg = response.output[0] as AssistantMessage;
	assert.equal(assistantMsg.role, "assistant");
	assert.equal(assistantMsg.toolCalls?.length, 1);
	// 调用名能回指已注册工具定义
	assert.equal(assistantMsg.toolCalls?.[0].name, weatherTool.name);
});

test("链路 2: 消息中的工具调用满足 Tool Protocol 调用契约（callId/name/arguments）", () => {
	const call: ToolCall = { callId: "call_1", name: "get_weather", arguments: { city: "北京" } };
	// 调用参数是 JSON 对象，且 required 参数存在（结构性核对由执行边界负责，这里验证契约形态）
	assert.equal(typeof call.arguments.city, "string");
	assert.deepEqual((weatherTool.inputSchema.required ?? []).every((k) => k in call.arguments), true);
});

test("链路 3: ToolResult（成功/失败）映射回合法的 tool 消息表示", () => {
	const success: ToolResultSuccess = {
		callId: "call_1",
		status: "success",
		completion: "complete",
		content: [{ type: "text", text: "25°C，晴" }],
		structured: { temperatureC: 25, condition: "晴" },
	};
	const failure: ToolResultFailure = {
		callId: "call_2",
		status: "failure",
		completion: "complete",
		content: [{ type: "text", text: "city 必须为字符串" }],
		error: { code: "invalid_arguments", message: "参数类型错误" },
	};
	// 映射规则（适配器职责的契约验证）：文本块同构；图片块 ToolResultContent{mediaType,data}
	// → ImagePart{source:{kind:"base64",...}}，非同构、需显式转换。
	const toParts = (content: ToolResult["content"] extends readonly (infer T)[] ? readonly T[] : never) =>
		content.map((c) =>
			c.type === "text"
				? { type: "text", text: c.text } as const
				: { type: "image", source: { kind: "base64", mediaType: c.mediaType, data: c.data } } as const,
		);
	const toMessage = (r: ToolResult): ToolResultMessage => ({
		id: `msg_r_${r.callId}`,
		role: "tool",
		toolCallId: r.callId,
		content: toParts(r.content),
		isError: r.status === "failure",
		structured: r.status === "success" ? r.structured : undefined,
	});
	const m1 = toMessage(success);
	const m2 = toMessage(failure);
	assert.equal(m1.isError, false);
	assert.deepEqual(m1.structured, { temperatureC: 25, condition: "晴" });
	assert.equal(m2.isError, true);
	assert.equal(m2.structured, undefined);
});

test("链路 4: 会话续传 —— 结果消息序列可合法接续到下一次模型请求", () => {
	const history: Conversation = [
		{ id: "msg_u", role: "user", content: [{ type: "text", text: "北京和上海天气？" }] },
		{
			id: "msg_a",
			role: "assistant",
			content: [{ type: "text", text: "查询中。" }],
			toolCalls: [
				{ callId: "call_1", name: "get_weather", arguments: { city: "北京" } },
				{ callId: "call_2", name: "get_weather", arguments: { city: "上海" } },
			],
		},
		{ id: "msg_r1", role: "tool", toolCallId: "call_1", toolName: "get_weather", content: [{ type: "text", text: "25°C" }], isError: false },
		{ id: "msg_r2", role: "tool", toolCallId: "call_2", toolName: "get_weather", content: [{ type: "text", text: "28°C" }], isError: false },
	];
	// 语义规则：每条 tool 消息回指同一 assistant 输出中的调用
	const assistant = history[1] as AssistantMessage;
	const callIds = new Set(assistant.toolCalls?.map((c) => c.callId));
	for (const m of history) {
		if (m.role === "tool") assert.equal(callIds.has((m as ToolResultMessage).toolCallId), true);
	}
	// 下一次请求以该会话为输入，tools 保持注册（Anthropic 研究：结果轮需重复发送 tools）
	const next: ModelRequest = {
		requestId: "req_2",
		model: { provider: "anthropic", id: "claude-sonnet" },
		input: history,
		tools: [weatherTool],
	};
	assert.equal(next.input.length, 4);
	assert.equal(next.tools?.length, 1);
});

test("链路 5: 流式事件拼装结果与终态权威输出一致（不信任 delta 的契约验证）", () => {
	// 终态响应（权威事实源）
	const response: ModelResponseFinished = {
		responseId: "resp_2",
		status: "completed",
		finishReason: "stop",
		output: [{ id: "msg_x", role: "assistant", content: [{ type: "text", text: "你好，世界" }] }],
		usage: { inputTokens: 5, outputTokens: 4 },
	};
	// 从增量事件拼装（测试内拼装逻辑 = 契约验证，非生产实现）
	const deltas = ["你好", "，", "世界"];
	const assembled = deltas.join("");
	const authoritative = (response.output[0] as AssistantMessage).content[0];
	assert.equal(authoritative.type, "text");
	if (authoritative.type === "text") assert.equal(assembled, authoritative.text);
});

test("链路 6: 失败响应不进入会话续传链路（failed 变体与完成链路正交）", () => {
	const failed: ModelResponse = {
		responseId: "resp_3",
		requestId: "req_3",
		status: "failed",
		finishReason: "other",
		error: { code: "provider_error", message: "529 overloaded" },
	};
	if (failed.status === "failed") {
		assert.equal(failed.output, undefined); // 无权威输出 → 不产生可续传消息
	}
});
