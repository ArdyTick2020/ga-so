/**
 * runtime/protocol/adapters/openai-chat.ts —— Chat Completions wire 方言适配器。
 *
 * 服务厂商：openai（原生）、deepseek（OpenAI 兼容端点，含 reasoning_content）。
 * 研究依据（framework2/docs/research.md §1.1/§1.5）：Chat Completions 的消息结构、
 * tool_calls/finish_reason/usage 明细、流式 delta 语义（usage 仅末块）、
 * DeepSeek reasoning_content 回传约束（工具链必须回传，否则 400）。
 *
 * 适配规则（不可归一差异在本层消化，原始信息 providerExtra 保留）：
 * - developer 角色：openai 原生支持；其他兼容端点降级映射为 system；
 * - maxOutputTokens：openai → max_completion_tokens；deepseek → max_tokens；
 * - reasoning：assistant.reasoning → deepseek wire 的 reasoning_content
 *   （工具链回传必需）；openai 侧不映射；
 * - 工具参数：内部已解析对象 → wire JSON 字符串（JSON.stringify）；
 *   响应方向 wire 字符串 → 解析对象；解析失败 → arguments 置空对象 + 原始串
 *   保留在 providerExtra（OpenAI 官方要求"执行前自行校验参数"，空对象将在
 *   工具边界因 Schema 校验失败产生 invalid_arguments 结果，形成自纠正闭环）；
 * - providerExtra：request/message/toolDefinition.providerExtra[provider] 为
 *   厂商扩展通道（如 deepseek thinking 开关、openai strict 标志）——顶层合并
 *   进 wire 对应对象。
 */

import type { Conversation, Message, MessageContentPart, UserMessage } from "../../../framework2/kernel/message-protocol.ts";
import type {
	ModelRequest,
	ModelResponse,
	ModelResponseFinished,
	ModelStreamEvent,
	TokenUsage,
} from "../../../framework2/kernel/model-protocol.ts";
import type { JsonValue } from "../../../framework2/foundation/json.ts";
import type { ToolCall } from "../../../framework2/kernel/tool-protocol.ts";
import { fatal } from "../../../shares/errors.ts";
import {
	asJsonObject,
	jsonValue,
	newMessageId,
	newResponseId,
	wireObject,
	type ProviderAdapter,
	type StreamAssembler,
	type WireCallContext,
} from "../adapter.ts";
/* ---------- 内部协议 → wire 请求 ---------- */

/** 拼接纯文本内容（所有 text 部件相连）。 */
function joinText(parts: readonly MessageContentPart[]): string {
	return parts
		.filter((p): p is { type: "text"; text: string } => p.type === "text")
		.map((p) => p.text)
		.join("");
}

/** 用户消息内容：纯文本 → 字符串；含图片 → content parts 数组。 */
function toWireUserContent(msg: UserMessage): string | Record<string, unknown>[] {
	const hasImage = msg.content.some((p) => p.type === "image");
	if (!hasImage) return joinText(msg.content);
	return msg.content.map((p) => {
		if (p.type === "text") return { type: "text", text: p.text };
		if (p.source.kind === "base64") {
			return { type: "image_url", image_url: { url: `data:${p.source.mediaType};base64,${p.source.data}` } };
		}
		return { type: "image_url", image_url: { url: p.source.url } };
	});
}

/** 助手消息 → wire（tool_calls 序列化 + deepseek reasoning_content 回传）。 */
function toWireAssistant(msg: Message & { role: "assistant" }, provider: string): Record<string, unknown> {
	const wire: Record<string, unknown> = { role: "assistant" };
	const text = joinText(msg.content);
	if (msg.toolCalls !== undefined && msg.toolCalls.length > 0) {
		wire.content = text.length > 0 ? text : null;
		wire.tool_calls = msg.toolCalls.map((tc) => ({
			id: tc.callId,
			type: "function",
			function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
		}));
	} else {
		wire.content = text;
	}
	if (provider === "deepseek" && msg.reasoning !== undefined) {
		wire.reasoning_content = msg.reasoning; // DeepSeek 工具链回传约束（research §1.5）
	}
	const extra = msg.providerExtra?.[provider];
	if (extra !== undefined && typeof extra === "object" && !Array.isArray(extra) && extra !== null) {
		Object.assign(wire, extra); // 厂商扩展字段透传（顶层合并）
	}
	return wire;
}

/** 会话 → wire messages。 */
function toWireMessages(input: Conversation, provider: string): Record<string, unknown>[] {
	const out: Record<string, unknown>[] = [];
	for (const msg of input) {
		switch (msg.role) {
			case "system":
				out.push({ role: "system", content: joinText(msg.content) });
				break;
			case "developer":
				// 不可归一差异：developer 角色仅 OpenAI 原生支持；兼容端点降级为 system（research §2）
				out.push({ role: provider === "openai" ? "developer" : "system", content: joinText(msg.content) });
				break;
			case "user":
				out.push({ role: "user", content: toWireUserContent(msg) });
				break;
			case "assistant":
				out.push(toWireAssistant(msg, provider));
				break;
			case "tool":
				out.push({ role: "tool", tool_call_id: msg.toolCallId, content: joinText(msg.content) });
				break;
		}
	}
	return out;
}

/** 工具定义 → wire tools（providerExtra 透传 strict 等厂商标志）。 */
function toWireTools(request: ModelRequest, provider: string): Record<string, unknown>[] | undefined {
	if (request.tools === undefined) return undefined;
	return request.tools.map((t) => {
		const fn: Record<string, unknown> = { name: t.name, description: t.description, parameters: t.inputSchema };
		const extra = t.providerExtra?.[provider];
		if (extra !== undefined && typeof extra === "object" && !Array.isArray(extra) && extra !== null) {
			Object.assign(fn, extra);
		}
		return { type: "function", function: fn };
	});
}

/** 统一 toolChoice → wire tool_choice。 */
function toWireToolChoice(request: ModelRequest): unknown {
	const choice = request.toolChoice;
	if (choice === undefined) return undefined;
	if (choice === "auto" || choice === "none" || choice === "required") return choice;
	return { type: "function", function: { name: choice.name } };
}

function toWireRequest(request: ModelRequest, ctx: WireCallContext): Record<string, unknown> {
	const wire: Record<string, unknown> = {
		model: ctx.modelId,
		messages: toWireMessages(request.input, ctx.provider),
	};
	const tools = toWireTools(request, ctx.provider);
	if (tools !== undefined) wire.tools = tools;
	const toolChoice = toWireToolChoice(request);
	if (toolChoice !== undefined && request.tools !== undefined) wire.tool_choice = toolChoice;
	const g = request.generation;
	if (g !== undefined) {
		if (g.temperature !== undefined) wire.temperature = g.temperature;
		if (g.topP !== undefined) wire.top_p = g.topP;
		if (g.maxOutputTokens !== undefined) {
			// 不可归一差异：openai 用 max_completion_tokens，deepseek 兼容端点用 max_tokens
			wire[ctx.provider === "deepseek" ? "max_tokens" : "max_completion_tokens"] = g.maxOutputTokens;
		}
		if (g.stopSequences !== undefined) wire.stop = [...g.stopSequences];
	}
	if (request.structuredOutput !== undefined) {
		wire.response_format = { type: "json_schema", json_schema: { name: "response", schema: request.structuredOutput, strict: true } };
	}
	if (request.reasoningEffort !== undefined && ctx.provider === "openai") {
		wire.reasoning_effort = request.reasoningEffort; // deepseek 的 effort 语义不同，不映射（providerExtra 通道）
	}
	const streaming = request.stream === true;
	wire.stream = streaming;
	if (streaming) {
		wire.stream_options = { include_usage: true }; // 研究：usage 仅随末块返回，需显式开启
	}
	const extra = request.providerExtra?.[ctx.provider];
	if (extra !== undefined && typeof extra === "object" && !Array.isArray(extra) && extra !== null) {
		Object.assign(wire, extra); // 厂商扩展参数（如 deepseek thinking）
	}
	return wire;
}

/* ---------- wire 响应 → 内部协议 ---------- */

/** finish_reason → 内部 FinishReason/状态（表见 framework2/docs/model-protocol.md §5）。 */
function mapFinishReason(wire: string | undefined, providerExtra: Record<string, JsonValue>): { reason: string; status: "completed" | "incomplete" } {
	switch (wire) {
		case "stop":
			return { reason: "stop", status: "completed" };
		case "length":
			return { reason: "max_output_tokens", status: "incomplete" };
		case "tool_calls":
		case "function_call": // deprecated 别名，语义相同
			return { reason: "tool_call", status: "completed" };
		case "content_filter":
			return { reason: "content_filter", status: "completed" };
		default:
			providerExtra["finish_reason_original"] = wire ?? null;
			return { reason: "other", status: "completed" };
	}
}

/** wire usage → TokenUsage（明细缺省省略，不虚构）。 */
function mapUsage(wire: unknown): TokenUsage | undefined {
	const u = wireObject(wire);
	if (u === undefined) return undefined;
	const input = u["prompt_tokens"];
	const output = u["completion_tokens"];
	if (typeof input !== "number" || typeof output !== "number") return undefined;
	const promptDetails = wireObject(u["prompt_tokens_details"]);
	const completionDetails = wireObject(u["completion_tokens_details"]);
	return {
		inputTokens: input,
		outputTokens: output,
		...(typeof completionDetails?.["reasoning_tokens"] === "number" ? { reasoningTokens: completionDetails["reasoning_tokens"] as number } : {}),
		...(typeof promptDetails?.["cached_tokens"] === "number" ? { cacheReadTokens: promptDetails["cached_tokens"] as number } : {}),
		...(typeof promptDetails?.["cache_write_tokens"] === "number" ? { cacheWriteTokens: promptDetails["cache_write_tokens"] as number } : {}),
	};
}

/** wire tool_calls → 内部 ToolCall[]（arguments 解析失败 → 空对象 + 原始串保留）。 */
function mapWireToolCalls(wire: unknown): { calls: ToolCall[]; parseNotes: Record<string, unknown> } {
	const calls: ToolCall[] = [];
	const parseNotes: Record<string, unknown> = {};
	const arr = Array.isArray(wire) ? wire : [];
	for (let i = 0; i < arr.length; i++) {
		const tc = wireObject(arr[i]);
		if (tc === undefined) continue;
		const fn = wireObject(tc["function"]);
		const callId = typeof tc["id"] === "string" ? tc["id"] : undefined;
		const name = typeof fn?.["name"] === "string" ? fn["name"] : undefined;
		if (callId === undefined || name === undefined || fn === undefined) {
			throw fatal("protocol", "PROTOCOL_WIRE_INVALID", `OpenAI 响应 tool_calls[${i}] 缺少 id 或 function.name。`);
		}
		const rawArgs = typeof fn["arguments"] === "string" ? fn["arguments"] : "";
		let args: Record<string, unknown> = {};
		if (rawArgs !== "") {
			try {
				const parsed = JSON.parse(rawArgs) as unknown;
				if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
					args = parsed as Record<string, unknown>;
				} else {
					parseNotes[`argumentsParseError:${callId}`] = { error: "arguments 不是 JSON 对象", raw: rawArgs };
				}
			} catch (err) {
				parseNotes[`argumentsParseError:${callId}`] = { error: err instanceof Error ? err.message : String(err), raw: rawArgs };
			}
		}
		calls.push({ callId, name, arguments: asJsonObject(args) });
	}
	return { calls, parseNotes };
}

function fromWireResponse(wire: unknown, ctx: WireCallContext): ModelResponse {
	const obj = wireObject(wire);
	if (obj === undefined) {
		throw fatal("protocol", "PROTOCOL_WIRE_INVALID", "OpenAI Chat Completions 响应不是 JSON 对象。");
	}
	const choices = obj["choices"];
	if (!Array.isArray(choices) || choices.length < 1) {
		throw fatal("protocol", "PROTOCOL_WIRE_INVALID", "OpenAI Chat Completions 响应缺少 choices。");
	}
	const choice = wireObject(choices[0]);
	const message = choice !== undefined ? wireObject(choice["message"]) : undefined;
	if (choice === undefined || message === undefined) {
		throw fatal("protocol", "PROTOCOL_WIRE_INVALID", "OpenAI Chat Completions 响应 choices[0].message 结构非法。");
	}

	const providerExtra: Record<string, JsonValue> = {};
	const mapped = mapFinishReason(typeof choice["finish_reason"] === "string" ? (choice["finish_reason"] as string) : undefined, providerExtra);
	const usage = mapUsage(obj["usage"]);
	const text = typeof message["content"] === "string" ? (message["content"] as string) : "";
	const reasoning = typeof message["reasoning_content"] === "string" ? (message["reasoning_content"] as string) : undefined;
	const toolResult = mapWireToolCalls(message["tool_calls"]);
	Object.assign(providerExtra, toolResult.parseNotes);
	providerExtra["finish_reason"] = jsonValue(choice["finish_reason"] ?? null);
	if (obj["usage"] !== undefined) providerExtra["usage"] = jsonValue(obj["usage"]);

	const assistant: Message = {
		id: newMessageId(),
		role: "assistant",
		content: text.length > 0 ? [{ type: "text", text }] : [],
		...(toolResult.calls.length > 0 ? { toolCalls: toolResult.calls } : {}),
		...(reasoning !== undefined ? { reasoning } : {}),
		...(reasoning !== undefined ? { providerExtra: { [ctx.provider]: { reasoning_content: reasoning } } } : {}),
	};

	const responseId = typeof obj["id"] === "string" ? (obj["id"] as string) : newResponseId();
	const base = {
		responseId,
		...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
		finishReason: mapped.reason,
		output: [assistant],
		...(usage !== undefined ? { usage } : {}),
		providerExtra: { [ctx.provider]: providerExtra },
	};
	return mapped.status === "completed"
		? ({ ...base, status: "completed" } as ModelResponseFinished)
		: ({ ...base, status: "incomplete" } as ModelResponseFinished);
}

/* ---------- 流式装配器 ---------- */

/** 工具调用累积槽（按 wire 的 index 关联）。 */
interface ToolCallSlot {
	readonly wireIndex: number;
	readonly outputIndex: number;
	callId: string | undefined;
	name: string | undefined;
	rawArguments: string;
}

class OpenAIChatStreamAssembler implements StreamAssembler {
	private responseId: string | undefined;
	private messageStarted = false;
	private readonly textParts: string[] = [];
	private readonly reasoningParts: string[] = [];
	private readonly toolSlots = new Map<number, ToolCallSlot>();
	private finishWire: string | undefined;
	private usage: TokenUsage | undefined;
	private readonly parseNotes: Record<string, JsonValue> = {};

	constructor(private readonly ctx: WireCallContext) {}

	push(wireEvent: unknown): readonly ModelStreamEvent[] {
		const obj = wireObject(wireEvent);
		if (obj === undefined) return [];
		const events: ModelStreamEvent[] = [];
		if (this.responseId === undefined && typeof obj["id"] === "string") {
			this.responseId = obj["id"] as string;
			events.push({
				type: "response_started",
				responseId: this.responseId,
				...(this.ctx.requestId !== undefined ? { requestId: this.ctx.requestId } : {}),
			});
		}
		const choices = obj["choices"];
		const choice = Array.isArray(choices) && choices.length > 0 ? wireObject(choices[0]) : undefined;
		const delta = choice !== undefined ? wireObject(choice["delta"]) : undefined;
		if (delta !== undefined) {
			const content = delta["content"];
			if (typeof content === "string" && content.length > 0) {
				if (!this.messageStarted) {
					this.messageStarted = true;
					events.push({ type: "output_started", responseId: this.responseId ?? newResponseId(), outputIndex: 0, kind: "message" });
				}
				this.textParts.push(content);
				events.push({ type: "text_delta", responseId: this.responseId ?? newResponseId(), outputIndex: 0, delta: content });
			}
			const reasoning = delta["reasoning_content"];
			if (typeof reasoning === "string" && reasoning.length > 0) {
				if (!this.messageStarted) {
					this.messageStarted = true;
					events.push({ type: "output_started", responseId: this.responseId ?? newResponseId(), outputIndex: 0, kind: "message" });
				}
				this.reasoningParts.push(reasoning);
				// 本方言推理文本与正文同属助手输出项（research：deepseek reasoning_content 与 content 平级）
				events.push({ type: "reasoning_delta", responseId: this.responseId ?? newResponseId(), outputIndex: 0, delta: reasoning });
			}
			const wireTools = delta["tool_calls"];
			if (Array.isArray(wireTools)) {
				for (const wt of wireTools) {
					const tc = wireObject(wt);
					if (tc === undefined) continue;
					const wireIndex = typeof tc["index"] === "number" ? (tc["index"] as number) : 0;
					const fn = wireObject(tc["function"]);
					let slot = this.toolSlots.get(wireIndex);
					if (slot === undefined) {
						slot = { wireIndex, outputIndex: wireIndex + 1, callId: undefined, name: undefined, rawArguments: "" };
						this.toolSlots.set(wireIndex, slot);
					}
					if (slot.callId === undefined) {
						const id = typeof tc["id"] === "string" ? (tc["id"] as string) : undefined;
						const name = typeof fn?.["name"] === "string" ? (fn["name"] as string) : undefined;
						if (id !== undefined && name !== undefined) {
							slot.callId = id;
							slot.name = name;
							events.push({ type: "output_started", responseId: this.responseId ?? newResponseId(), outputIndex: slot.outputIndex, kind: "tool_call" });
							events.push({ type: "tool_call_started", responseId: this.responseId ?? newResponseId(), outputIndex: slot.outputIndex, callId: id, name });
						}
					}
					const fragment = fn?.["arguments"];
					if (slot.callId !== undefined && typeof fragment === "string" && fragment.length > 0) {
						slot.rawArguments += fragment;
						events.push({
							type: "tool_call_arguments_delta",
							responseId: this.responseId ?? newResponseId(),
							outputIndex: slot.outputIndex,
							callId: slot.callId,
							delta: fragment,
						});
					}
				}
			}
		}
		if (choice !== undefined && typeof choice["finish_reason"] === "string") {
			this.finishWire = choice["finish_reason"] as string;
		}
		if (obj["usage"] !== undefined) {
			this.usage = mapUsage(obj["usage"]) ?? this.usage;
		}
		return events;
	}

	finish(): ModelResponse {
		const responseId = this.responseId ?? newResponseId();
		const providerExtra: Record<string, JsonValue> = {};
		const mapped = mapFinishReason(this.finishWire, providerExtra);
		if (this.finishWire === undefined) {
			// wire 流结束但无 finish_reason：视为被切断（framework2 interrupted 语义）
			providerExtra["finish_reason_original"] = null;
		}
		Object.assign(providerExtra, this.parseNotes);
		providerExtra["finish_reason"] = this.finishWire ?? null;
		if (this.usage !== undefined) providerExtra["usage_wire_present"] = true;

		const text = this.textParts.join("");
		const reasoning = this.reasoningParts.length > 0 ? this.reasoningParts.join("") : undefined;
		const calls: ToolCall[] = [];
		for (const slot of [...this.toolSlots.values()].sort((a, b) => a.wireIndex - b.wireIndex)) {
			if (slot.callId === undefined || slot.name === undefined) continue;
			let args: Record<string, unknown> = {};
			if (slot.rawArguments !== "") {
				try {
					const parsed = JSON.parse(slot.rawArguments) as unknown;
					if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
					else this.parseNotes[`argumentsParseError:${slot.callId}`] = { error: "arguments 不是 JSON 对象", raw: slot.rawArguments };
				} catch (err) {
					this.parseNotes[`argumentsParseError:${slot.callId}`] = { error: err instanceof Error ? err.message : String(err), raw: slot.rawArguments };
				}
			}
			calls.push({ callId: slot.callId, name: slot.name, arguments: asJsonObject(args) });
		}
		Object.assign(providerExtra, this.parseNotes);
		const assistant: Message = {
			id: newMessageId(),
			role: "assistant",
			content: text.length > 0 ? [{ type: "text", text }] : [],
			...(calls.length > 0 ? { toolCalls: calls } : {}),
			...(reasoning !== undefined ? { reasoning } : {}),
		};
		const base = {
			responseId,
			...(this.ctx.requestId !== undefined ? { requestId: this.ctx.requestId } : {}),
			finishReason: this.finishWire === undefined ? "interrupted" : mapped.reason,
			output: [assistant],
			...(this.usage !== undefined ? { usage: this.usage } : {}),
			providerExtra: { [this.ctx.provider]: providerExtra },
		};
		const status = this.finishWire === undefined ? "incomplete" : mapped.status;
		return status === "completed" ? ({ ...base, status: "completed" } as ModelResponseFinished) : ({ ...base, status: "incomplete" } as ModelResponseFinished);
	}
}

/* ---------- 适配器实例 ---------- */

/**
 * openai-chat 方言适配器（服务 openai 与 deepseek）。
 * 唯一实例复用：适配器是纯转换、无状态（流式状态在 Assembler 实例内）。
 */
export const openaiChatAdapter: ProviderAdapter = {
	dialect: "openai-chat",
	toWireRequest,
	fromWireResponse,
	createStreamAssembler: (ctx: WireCallContext): StreamAssembler => new OpenAIChatStreamAssembler(ctx),
};
