/**
 * 编译期类型测试（规格 §12.1：compile-time type tests where appropriate）。
 *
 * 本文件只含类型层断言：负例用 @ts-expect-error 声明——若契约意外放宽，
 * 这些行会因"未使用的 @ts-expect-error"而编译失败，测试即失败；
 * 正例用赋值表达式证明结构可满足。运行时无行为，由 tsc 全量编译驱动。
 */

import type {
	AssistantMessage,
	Message,
	SystemMessage,
	ToolResultMessage,
	UserMessage,
} from "../kernel/message-protocol.ts";
import type {
	ToolCall,
	ToolDefinition,
	ToolResult,
	ToolResultFailure,
	ToolResultSuccess,
} from "../kernel/tool-protocol.ts";
import type {
	ModelCapabilities,
	ModelRequest,
	ModelResponse,
	ModelResponseFailed,
	ModelResponseFinished,
	ModelStreamEvent,
} from "../kernel/model-protocol.ts";

/* ---------- Tool Protocol ---------- */

// 负例：ToolDefinition 缺少必填的 description（本协议收紧于 MCP 的 optional）
// @ts-expect-error —— description 为必填
const _badDef: ToolDefinition = {
	name: "t",
	inputSchema: { type: "object" },
};

// 负例：ToolCall 缺少 callId
// @ts-expect-error —— callId 必填
const _badCall: ToolCall = {
	name: "t",
	arguments: {},
};

// 负例：失败结果缺 error
// @ts-expect-error —— status: "failure" 时 error 为必填（判别联合不变量）
const _badFailure: ToolResult = {
	callId: "c",
	status: "failure",
	completion: "complete",
	content: [],
};

// 正例：失败结果带 error 通过
const _okFailure: ToolResultFailure = {
	callId: "c",
	status: "failure",
	completion: "complete",
	content: [],
	error: { code: "execution_failed", message: "x" },
};

// 正例：成功结果可带 structured
const _okSuccess: ToolResultSuccess = {
	callId: "c",
	status: "success",
	completion: "truncated",
	content: [{ type: "text", text: "…" }],
	structured: { any: [1, "two", null] },
};

/* ---------- Message Protocol ---------- */

// 负例：非法角色字面量
const _badRole: Message = {
	id: "m",
	// @ts-expect-error —— 角色是封闭枚举，不存在 "function" 角色（统一为 tool）
	role: "function",
	content: [],
};

// 负例：tool 消息缺 isError
// @ts-expect-error —— isError 必填（§6.7 显式结果语义）
const _badToolMsg: ToolResultMessage = {
	id: "m",
	role: "tool",
	toolCallId: "c",
	content: [],
};

// 负例：system 消息不接受图片部件（研究：系统指令位仅文本）
const _badSystem: SystemMessage = {
	id: "m",
	role: "system",
	// @ts-expect-error —— SystemMessage.content 仅 TextPart
	content: [{ type: "image", source: { kind: "url", url: "https://x" } }],
};

// 正例：system / developer 双角色
const _okSystem: SystemMessage = { id: "m", role: "system", content: [{ type: "text", text: "s" }] };
const _okDev: SystemMessage = { id: "m", role: "developer", content: [{ type: "text", text: "d" }] };
const _okUser: UserMessage = {
	id: "m",
	role: "user",
	content: [{ type: "text", text: "u" }, { type: "image", source: { kind: "base64", mediaType: "image/png", data: "" } }],
};
const _okAssistant: AssistantMessage = {
	id: "m",
	role: "assistant",
	content: [],
	toolCalls: [{ callId: "c", name: "n", arguments: { a: 1 } }],
	reasoning: "r",
};

/* ---------- Model Protocol ---------- */

// 负例：能力布尔缺省（必填显式声明，禁止缺省假定）
// @ts-expect-error —— supportsToolCalling 必填（禁止缺省假定）
const _badCaps: ModelCapabilities = {
	supportsStreaming: true,
	supportsStructuredOutput: false,
	supportsImageInput: false,
};

// 正例：能力显式 false
const _okCaps: ModelCapabilities = {
	supportsToolCalling: false,
	supportsStreaming: false,
	supportsStructuredOutput: false,
	supportsImageInput: false,
};

// 负例：失败响应缺 error
// @ts-expect-error —— status: "failed" 时 error 为必填（判别联合不变量）
const _badFailed: ModelResponse = {
	responseId: "r",
	status: "failed",
	finishReason: "other",
};

// 正例：失败响应
const _okFailed: ModelResponseFailed = {
	responseId: "r",
	status: "failed",
	finishReason: "other",
	error: { code: "network", message: "ECONNRESET" },
};

// 正例：完成响应（finishReason 必填）
const _okDone: ModelResponseFinished = {
	responseId: "r",
	status: "completed",
	finishReason: "tool_call",
	output: [],
};

// 负例：流事件缺判别字段
// @ts-expect-error —— type 是必填判别字段
const _badEvent: ModelStreamEvent = {
	responseId: "r",
};

// 正例：全部 10 种事件类型可构造
const _events: ModelStreamEvent[] = [
	{ type: "response_started", responseId: "r" },
	{ type: "output_started", responseId: "r", outputIndex: 0, kind: "tool_call" },
	{ type: "text_delta", responseId: "r", outputIndex: 0, delta: "t" },
	{ type: "reasoning_delta", responseId: "r", outputIndex: 1, delta: "r" },
	{ type: "tool_call_started", responseId: "r", outputIndex: 2, callId: "c", name: "n" },
	{ type: "tool_call_arguments_delta", responseId: "r", outputIndex: 2, callId: "c", delta: "{}" },
	{ type: "tool_call_arguments_done", responseId: "r", outputIndex: 2, callId: "c", arguments: {} },
	{
		type: "response_completed",
		response: { responseId: "r", status: "completed", finishReason: "stop", output: [] },
	},
	{
		type: "response_incomplete",
		response: { responseId: "r", status: "incomplete", finishReason: "interrupted", output: [] },
	},
	{ type: "response_failed", responseId: "r", error: { code: "aborted", message: "x" } },
];

// 负例：请求缺 model / input
// @ts-expect-error —— model 与 input 均为必填
const _badReq: ModelRequest = {
	requestId: "q",
};

// 导出一个引用以避免"声明未使用"提示（类型测试文件由 tsc 驱动）
export const TYPE_TEST_EXPORTS = [
	_badDef,
	_badCall,
	_badFailure,
	_okFailure,
	_okSuccess,
	_badRole,
	_badToolMsg,
	_badSystem,
	_okSystem,
	_okDev,
	_okUser,
	_okAssistant,
	_badCaps,
	_okCaps,
	_badFailed,
	_okFailed,
	_okDone,
	_badEvent,
	_events,
	_badReq,
];
