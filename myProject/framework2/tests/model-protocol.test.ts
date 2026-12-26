/**
 * Model Protocol 契约测试（规格 §12.1 / §12.2）。
 * 覆盖：代表性能力组合、可选能力显式声明、Provider 扩展保留、
 * 请求/响应契约一致性、流式与非流式可区分、错误与终止原因表示。
 * 不假装测试真实 Provider 通信（无 Provider 实现——规格 §12.2）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import type {
	FinishReason,
	ModelCapabilities,
	ModelDescriptor,
	ModelRequest,
	ModelResponse,
	ModelResponseFailed,
	ModelResponseFinished,
	ModelStreamEvent,
	TokenUsage,
} from "../kernel/model-protocol.ts";
import type { Conversation, Message, UserMessage, AssistantMessage, ToolResultMessage } from "../kernel/message-protocol.ts";

/** 研究得出的代表性能力组合（docs/model-protocol.md §4 模型画像）。 */
const archetypes: readonly ModelDescriptor[] = [
	{
		provider: "deepseek",
		id: "deepseek-chat",
		capabilities: {
			contextWindowTokens: 131072,
			maxOutputTokens: 8192,
			supportsToolCalling: true,
			supportsStreaming: true,
			supportsStructuredOutput: true,
			supportsImageInput: false,
			reasoningOutput: "none",
		},
	},
	{
		provider: "deepseek",
		id: "deepseek-reasoner",
		capabilities: {
			supportsToolCalling: true,
			supportsStreaming: true,
			supportsStructuredOutput: false,
			supportsImageInput: false,
			supportsReasoningControl: true,
			reasoningOutput: "separate",
		},
	},
	{
		provider: "anthropic",
		id: "claude-sonnet",
		capabilities: {
			contextWindowTokens: 200000,
			maxOutputTokens: 64000,
			supportsToolCalling: true,
			supportsStreaming: true,
			supportsStructuredOutput: false,
			supportsImageInput: true,
			reasoningOutput: "inline",
		},
	},
	{
		provider: "google",
		id: "gemini-flash",
		capabilities: {
			contextWindowTokens: 1048576,
			supportsToolCalling: true,
			supportsStreaming: true,
			supportsStructuredOutput: true,
			supportsImageInput: true,
		},
	},
];

test("能力组合：必填布尔全部显式声明，禁止缺省假定（§12.2 / CPUID 式能力发现）", () => {
	for (const m of archetypes) {
		const caps: ModelCapabilities = m.capabilities;
		for (const flag of ["supportsToolCalling", "supportsStreaming", "supportsStructuredOutput", "supportsImageInput"] as const) {
			assert.equal(typeof caps[flag], "boolean", `${m.id}.${flag} 必须显式声明`);
		}
	}
	assert.equal(archetypes[0].capabilities.supportsImageInput, false); // 显式 false，非缺省
	assert.equal("reasoningOutput" in archetypes[3].capabilities, false); // 可选字段可省略
});

test("能力组合：未知数值省略而非虚构（确定性接口设计）", () => {
	const gemini = archetypes[3];
	assert.equal(gemini.capabilities.maxOutputTokens, undefined);
	assert.equal(gemini.capabilities.contextWindowTokens, 1048576);
});

function user(text: string): UserMessage {
	return { id: `msg_u_${text.length}`, role: "user", content: [{ type: "text", text }] };
}

test("请求契约：完整字段（工具 + 结构化输出 + 生成参数 + Provider 扩展）", () => {
	const req: ModelRequest = {
		requestId: "req_001",
		model: { provider: "openai", id: "gpt-4o" },
		input: [
			{ id: "msg_s", role: "system", content: [{ type: "text", text: "你是助手" }] },
			user("北京天气？"),
		] as Conversation,
		tools: [
			{
				name: "get_weather",
				description: "查询城市天气",
				inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
			},
		],
		toolChoice: "auto",
		generation: { temperature: 0.7, topP: 0.9, maxOutputTokens: 1024, stopSequences: ["\nObservation:"] },
		reasoningEffort: "medium",
		stream: false,
		providerExtra: { openai: { seed: 42 } },
	};
	assert.equal(req.generation?.maxOutputTokens, 1024);
	assert.deepEqual(req.providerExtra, { openai: { seed: 42 } });
	assert.equal(req.input[0].role, "system"); // 系统指令走 input，无独立 instructions 字段
});

test("请求契约：最小请求（全部可选字段省略）", () => {
	const req: ModelRequest = {
		requestId: "req_002",
		model: { provider: "deepseek", id: "deepseek-chat" },
		input: [user("hi")],
	};
	assert.equal(req.tools, undefined);
	assert.equal(req.stream, undefined); // 省略 = false（确定性缺省，文档化）
});

test("响应契约：completed 变体（finishReason tool_call + usage + 关联 requestId）", () => {
	const resp: ModelResponseFinished = {
		responseId: "resp_001",
		requestId: "req_001",
		status: "completed",
		finishReason: "tool_call",
		output: [
			{
				id: "msg_a",
				role: "assistant",
				content: [],
				toolCalls: [{ callId: "call_1", name: "get_weather", arguments: { city: "北京" } }],
			},
		],
		usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 60 },
	};
	assert.equal(resp.finishReason, "tool_call");
	assert.equal(resp.usage?.inputTokens, 120);
});

test("响应契约：incomplete 变体（max_output_tokens + 部分输出）", () => {
	const resp: ModelResponseFinished = {
		responseId: "resp_002",
		status: "incomplete",
		finishReason: "max_output_tokens",
		output: [{ id: "msg_a2", role: "assistant", content: [{ type: "text", text: "写到一半" }] }],
		usage: { inputTokens: 10, outputTokens: 8192 },
	};
	assert.equal(resp.status, "incomplete");
	assert.equal(resp.finishReason, "max_output_tokens");
});

test("响应契约：failed 变体 —— error 必填（编译期不变量的运行时验证）", () => {
	const resp: ModelResponseFailed = {
		responseId: "resp_003",
		requestId: "req_003",
		status: "failed",
		finishReason: "other",
		error: { code: "rate_limit", message: "429 Too Many Requests", details: { retryAfterMs: 20000 } },
	};
	assert.equal(resp.error.code, "rate_limit");
	assert.equal(resp.output, undefined);
});

test("终止原因统一枚举覆盖研究映射表的全部类别", () => {
	const reasons: FinishReason[] = [
		"stop",
		"max_output_tokens",
		"tool_call",
		"content_filter",
		"continued",
		"interrupted",
		"other",
	];
	assert.equal(new Set(reasons).size, reasons.length);
});

test("用量：缓存与推理 token 为可选明细；总 token 不设字段（§6.5 无重复事实源）", () => {
	const u: TokenUsage = { inputTokens: 100, outputTokens: 50, reasoningTokens: 20, cacheReadTokens: 40, cacheWriteTokens: 0 };
	assert.equal(u.inputTokens + u.outputTokens, 150); // 总量可推导，不做第二个事实源
});

test("流式事件与非流式响应可区分（§12.2 / §8.4）", () => {
	const events: ModelStreamEvent[] = [
		{ type: "response_started", responseId: "resp_s", requestId: "req_s" },
		{ type: "output_started", responseId: "resp_s", outputIndex: 0, kind: "message" },
		{ type: "text_delta", responseId: "resp_s", outputIndex: 0, delta: "你好" },
		{ type: "output_started", responseId: "resp_s", outputIndex: 1, kind: "tool_call" },
		{ type: "tool_call_started", responseId: "resp_s", outputIndex: 1, callId: "call_9", name: "get_weather" },
		{ type: "tool_call_arguments_delta", responseId: "resp_s", outputIndex: 1, callId: "call_9", delta: '{"ci' },
		{ type: "tool_call_arguments_delta", responseId: "resp_s", outputIndex: 1, callId: "call_9", delta: 'ty":"北京"}' },
		{ type: "tool_call_arguments_done", responseId: "resp_s", outputIndex: 1, callId: "call_9", arguments: { city: "北京" } },
	];
	assert.equal(events[0].type, "response_started");
	assert.equal(events[2].type, "text_delta");
	assert.deepEqual(events[7].type === "tool_call_arguments_done" && events[7].arguments, { city: "北京" });
	// 增量是事件，不是消息：Message 联合中没有 delta 变体
	const m: Message = { id: "msg_x", role: "assistant", content: [{ type: "text", text: "你好" }] };
	assert.ok(!("delta" in m));
});

test("流式终态：completed/incomplete 携带完整权威响应，failed 携带 error", () => {
	const terminal: ModelStreamEvent[] = [
		{
			type: "response_completed",
			response: {
				responseId: "resp_s",
				requestId: "req_s",
				status: "completed",
				finishReason: "tool_call",
				output: [
					{
						id: "msg_s_a",
						role: "assistant",
						content: [{ type: "text", text: "你好" }],
						toolCalls: [{ callId: "call_9", name: "get_weather", arguments: { city: "北京" } }],
					},
				],
				usage: { inputTokens: 9, outputTokens: 7 },
			},
		},
	];
	const ev = terminal[0];
	assert.equal(ev.type, "response_completed");
	if (ev.type === "response_completed") {
		assert.ok(Array.isArray(ev.response.output));
		const r = ev.response;
		if (r.status !== "failed") {
			assert.equal(r.usage?.inputTokens, 9); // usage 在终态一次性给出（仅 finished 变体）
		}
	}
});

test("Provider 特有信息经 providerExtra 保全（归一不丢信息）", () => {
	const resp: ModelResponseFinished = {
		responseId: "resp_004",
		status: "completed",
		finishReason: "continued",
		output: [],
		providerExtra: {
			google: { continuationToken: "tok_123", finishMessage: "达到单请求输出上限" },
		},
	};
	assert.equal(resp.finishReason, "continued");
	assert.deepEqual(resp.providerExtra?.google, { continuationToken: "tok_123", finishMessage: "达到单请求输出上限" });
});

test("工具消息类型在会话续传中成立（Model→Message 依赖方向）", () => {
	const toolMsg: ToolResultMessage = {
		id: "msg_t",
		role: "tool",
		toolCallId: "call_1",
		content: [{ type: "text", text: "25°C" }],
		isError: false,
	};
	const msgs: Message[] = [toolMsg];
	assert.equal(msgs[0].role, "tool");
});
