/**
 * runtime/protocol/adapters/anthropic-messages.ts —— Anthropic Messages wire 方言适配器。
 *
 * 研究依据（framework2/docs/research.md §1.3）：Messages API 的顶层 system 参数
 * （角色仅 user/assistant）、content blocks（text/image/tool_use/tool_result/
 * thinking/redacted_thinking）、stop_reason 枚举、流式块生命周期
 * （content_block_start/delta/stop，工具参数为部分 JSON 串、content_block_stop
 * 才可安全解析）、thinking 签名回传保留要求。
 *
 * 适配规则（不可归一差异在本层消化）：
 * - 系统指令：内部 system/developer 消息 → 顶层 system 参数（developer 降级并入，
 *   Anthropic 无独立 developer 概念——framework2/docs/message-protocol.md §2）；
 * - 工具结果：内部 tool 角色消息 → 下一轮 user 消息内的 tool_result 块；连续多条
 *   结果合并进同一 user 消息，且 tool_result 块置于该轮 content 首位（Anthropic
 *   约束）；工具结果后紧跟 user 消息时合并为一轮；
 * - tool_choice：auto→{type:"auto"}，required→{type:"any"}（Anthropic 语义），
 *   none→省略 tools（Anthropic 无 none 值），{name}→{type:"tool",name}；
 * - max_tokens：Anthropic 请求级必填——缺省 4096（文档化缺省，Provider 默认）；
 * - 结构化输出：Anthropic 不支持 Schema 约束输出 → 显式抛不支持错误（不静默丢弃）；
 * - thinking：内部 reasoning → thinking 块，签名经 providerExtra.anthropic
 *   .thinking_signature 回传保留（工具链回放完整性，research §1.3）。
 */

import type { Conversation, Message, MessageContentPart } from "../../../framework2/kernel/message-protocol.ts";
import type {
	ModelRequest,
	ModelResponse,
	ModelResponseFailed,
	ModelResponseFinished,
	ModelStreamEvent,
	TokenUsage,
} from "../../../framework2/kernel/model-protocol.ts";
import type { ToolCall } from "../../../framework2/kernel/tool-protocol.ts";
import { fatal, recoverable } from "../../../shares/errors.ts";
import type { JsonValue } from "../../../framework2/foundation/json.ts";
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

/** ANTHROPIC 请求级 max_tokens 缺省（Anthropic 必填项的文档化缺省）。 */
const DEFAULT_MAX_TOKENS = 4096;

/* ---------- 内部协议 → wire 请求 ---------- */

function joinText(parts: readonly MessageContentPart[]): string {
	return parts
		.filter((p): p is { type: "text"; text: string } => p.type === "text")
		.map((p) => p.text)
		.join("");
}

function toWireImageSource(source: { kind: string; mediaType?: string; data?: string; url?: string }): Record<string, unknown> {
	if (source.kind === "base64") {
		return { type: "base64", media_type: source.mediaType, data: source.data };
	}
	return { type: "url", url: source.url };
}

function toWireUserBlocks(msg: Message & { role: "user" }): Record<string, unknown>[] {
	return msg.content.map((p) => {
		if (p.type === "text") return { type: "text", text: p.text };
		return { type: "image", source: toWireImageSource(p.source) };
	});
}

/** 工具结果消息内容：纯文本 → 字符串；含图片 → 块数组。 */
function toWireToolResultContent(parts: readonly MessageContentPart[]): string | Record<string, unknown>[] {
	const hasImage = parts.some((p) => p.type === "image");
	if (!hasImage) return joinText(parts);
	return parts.map((p) => {
		if (p.type === "text") return { type: "text", text: p.text };
		return { type: "image", source: toWireImageSource(p.source) };
	});
}

/** 助手消息 → wire content blocks（text/tool_use/thinking）。 */
function toWireAssistantBlocks(msg: Message & { role: "assistant" }, provider: string): Record<string, unknown>[] {
	const blocks: Record<string, unknown>[] = [];
	const text = joinText(msg.content);
	if (text.length > 0) blocks.push({ type: "text", text });
	if (msg.reasoning !== undefined) {
		const extra = msg.providerExtra?.[provider];
		const signature = extra !== null && typeof extra === "object" && !Array.isArray(extra) ? (extra as Record<string, unknown>)["thinking_signature"] : undefined;
		blocks.push({
			type: "thinking",
			thinking: msg.reasoning,
			...(typeof signature === "string" ? { signature } : {}),
		});
	}
	for (const tc of msg.toolCalls ?? []) {
		blocks.push({ type: "tool_use", id: tc.callId, name: tc.name, input: tc.arguments });
	}
	const extra = msg.providerExtra?.[provider];
	if (extra !== null && typeof extra === "object" && !Array.isArray(extra)) {
		const rawBlocks = (extra as Record<string, unknown>)["content_blocks"];
		if (Array.isArray(rawBlocks)) blocks.push(...(rawBlocks as Record<string, unknown>[])); // 厂商块透传（redacted_thinking 等）
	}
	return blocks;
}

/**
 * 会话 → wire messages。
 * 规则：tool 结果缓冲并在下一个非 tool 消息处落盘为 user 轮（tool_result 块在
 * content 首位）；工具结果后紧跟 assistant 时先补 user 轮；尾部悬挂结果补尾轮。
 */
function toWireMessages(input: Conversation, provider: string): Record<string, unknown>[] {
	const out: Record<string, unknown>[] = [];
	let pendingToolResults: Record<string, unknown>[] = [];
	for (const msg of input) {
		switch (msg.role) {
			case "tool":
				pendingToolResults.push({
					type: "tool_result",
					tool_use_id: msg.toolCallId,
					content: toWireToolResultContent(msg.content),
					...(msg.isError ? { is_error: true } : {}),
				});
				break;
			case "system":
			case "developer":
				break; // → 顶层 system 参数（在 toWireRequest 中落位）
			case "user":
				if (pendingToolResults.length > 0) {
					// tool_result 块置于该轮 content 首位（Anthropic 约束），随后是用户内容
					out.push({ role: "user", content: [...pendingToolResults, ...toWireUserBlocks(msg)] });
					pendingToolResults = [];
				} else {
					out.push({ role: "user", content: toWireUserBlocks(msg) });
				}
				break;
			case "assistant":
				if (pendingToolResults.length > 0) {
					// 工具结果后紧跟 assistant 输出 → 先补工具结果 user 轮
					out.push({ role: "user", content: pendingToolResults });
					pendingToolResults = [];
				}
				out.push({ role: "assistant", content: toWireAssistantBlocks(msg, provider) });
				break;
		}
	}
	if (pendingToolResults.length > 0) out.push({ role: "user", content: pendingToolResults });
	return out;
}

function toWireRequest(request: ModelRequest, ctx: WireCallContext): Record<string, unknown> {
	if (request.structuredOutput !== undefined) {
		// 方言边界：Anthropic 不支持 Schema 约束输出（framework2 能力位 supportsStructuredOutput=false）
		throw recoverable("protocol", "PROTOCOL_UNSUPPORTED_CAPABILITY", "anthropic-messages 方言不支持 structuredOutput（Schema 约束输出）。", {
			hint: "改用支持结构化输出的模型，或去掉请求中的 structuredOutput。",
		});
	}
	const wire: Record<string, unknown> = {
		model: ctx.modelId,
		max_tokens: request.generation?.maxOutputTokens ?? DEFAULT_MAX_TOKENS,
		messages: toWireMessages(request.input, ctx.provider),
	};
	const systemText = request.input
		.filter((m): m is Message & { role: "system" | "developer" } => m.role === "system" || m.role === "developer")
		.map((m) => joinText(m.content))
		.filter((t) => t.length > 0)
		.join("\n\n");
	if (systemText.length > 0) wire.system = systemText;
	if (request.tools !== undefined) {
		wire.tools = request.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
		const choice = request.toolChoice;
		if (choice === "auto") wire.tool_choice = { type: "auto" };
		else if (choice === "required") wire.tool_choice = { type: "any" };
		else if (choice !== "none" && choice !== undefined) wire.tool_choice = { type: "tool", name: choice.name };
		// choice === "none"：Anthropic 无 none 值 → 不提供 tools 即等效
		if (choice === "none") delete wire.tools;
	}
	const g = request.generation;
	if (g !== undefined) {
		if (g.temperature !== undefined) wire.temperature = g.temperature;
		if (g.topP !== undefined) wire.top_p = g.topP;
		if (g.stopSequences !== undefined) wire.stop_sequences = [...g.stopSequences];
	}
	const streaming = request.stream === true;
	wire.stream = streaming;
	const extra = request.providerExtra?.[ctx.provider];
	if (extra !== undefined && typeof extra === "object" && !Array.isArray(extra) && extra !== null) {
		Object.assign(wire, extra); // 厂商扩展参数（如 thinking 配置）
	}
	return wire;
}

/* ---------- wire 响应 → 内部协议 ---------- */

/** stop_reason → 内部 FinishReason/状态（framework2/docs/model-protocol.md §5 映射表）。 */
function mapStopReason(wire: string | undefined, providerExtra: Record<string, JsonValue>): { reason: string; status: "completed" | "incomplete" } {
	switch (wire) {
		case "end_turn":
		case "stop_sequence":
			return { reason: "stop", status: "completed" };
		case "max_tokens":
		case "model_context_window_exceeded":
			return { reason: "max_output_tokens", status: "incomplete" };
		case "tool_use":
			return { reason: "tool_call", status: "completed" };
		case "refusal":
		case "sensitive":
			return { reason: "content_filter", status: "completed" };
		case "pause_turn":
		case "compaction":
			return { reason: "continued", status: "incomplete" };
		default:
			providerExtra["stop_reason_original"] = wire ?? null;
			return { reason: "other", status: "completed" };
	}
}

function mapUsage(wire: unknown): TokenUsage | undefined {
	const u = wireObject(wire);
	if (u === undefined) return undefined;
	const input = u["input_tokens"];
	const output = u["output_tokens"];
	if (typeof input !== "number" || typeof output !== "number") return undefined;
	return {
		inputTokens: input,
		outputTokens: output,
		...(typeof u["cache_read_input_tokens"] === "number" ? { cacheReadTokens: u["cache_read_input_tokens"] as number } : {}),
		...(typeof u["cache_creation_input_tokens"] === "number" ? { cacheWriteTokens: u["cache_creation_input_tokens"] as number } : {}),
	};
}

/** wire content blocks → 消息部件/工具调用/推理（thinking 签名保留）。 */
function mapWireContent(wire: unknown, provider: string): {
	content: Message["content"];
	toolCalls: ToolCall[];
	reasoning: string | undefined;
	extra: Record<string, JsonValue>;
} {
	const arr = Array.isArray(wire) ? wire : [];
	const content: MessageContentPart[] = [];
	const toolCalls: ToolCall[] = [];
	const reasoningParts: string[] = [];
	const extra: Record<string, JsonValue> = {};
	for (const item of arr) {
		const block = wireObject(item);
		if (block === undefined) continue;
		switch (block["type"]) {
			case "text":
				if (typeof block["text"] === "string") content.push({ type: "text", text: block["text"] as string });
				break;
			case "image": {
				const rawBlocks: JsonValue[] = (extra["content_blocks"] as JsonValue[] | undefined) ?? [];
				rawBlocks.push(jsonValue(block)); // 原样保留（回放用）
				extra["content_blocks"] = rawBlocks;
				break;
			}
			case "tool_use": {
				const callId = typeof block["id"] === "string" ? (block["id"] as string) : undefined;
				const name = typeof block["name"] === "string" ? (block["name"] as string) : undefined;
				const input = wireObject(block["input"]);
				if (callId === undefined || name === undefined || input === undefined) {
					throw fatal("protocol", "PROTOCOL_WIRE_INVALID", "Anthropic 响应 tool_use 块缺少 id/name/input。");
				}
				toolCalls.push({ callId, name, arguments: asJsonObject(input) });
				break;
			}
			case "thinking":
				if (typeof block["thinking"] === "string") reasoningParts.push(block["thinking"] as string);
				if (typeof block["signature"] === "string") extra["thinking_signature"] = block["signature"];
				break;
			case "redacted_thinking": {
				const rawBlocks: JsonValue[] = (extra["content_blocks"] as JsonValue[] | undefined) ?? [];
				rawBlocks.push(jsonValue(block)); // 不透明块原样保留（research §1.3）
				extra["content_blocks"] = rawBlocks;
				break;
			}
			default:
				break; // 未知块类型：不猜语义；响应级 providerExtra 已保留原值通道
		}
	}
	return {
		content,
		toolCalls,
		reasoning: reasoningParts.length > 0 ? reasoningParts.join("") : undefined,
		extra,
	};
}

function fromWireResponse(wire: unknown, ctx: WireCallContext): ModelResponse {
	const obj = wireObject(wire);
	if (obj === undefined) {
		throw fatal("protocol", "PROTOCOL_WIRE_INVALID", "Anthropic Messages 响应不是 JSON 对象。");
	}
	const mappedContent = mapWireContent(obj["content"], ctx.provider);
	const providerExtra: Record<string, JsonValue> = { ...mappedContent.extra };
	const mapped = mapStopReason(typeof obj["stop_reason"] === "string" ? (obj["stop_reason"] as string) : undefined, providerExtra);
	const usage = mapUsage(obj["usage"]);
	providerExtra["stop_reason"] = jsonValue(obj["stop_reason"] ?? null);
	if (obj["usage"] !== undefined) providerExtra["usage"] = jsonValue(obj["usage"]);

	const assistant: Message = {
		id: newMessageId(),
		role: "assistant",
		content: mappedContent.content,
		...(mappedContent.toolCalls.length > 0 ? { toolCalls: mappedContent.toolCalls } : {}),
		...(mappedContent.reasoning !== undefined ? { reasoning: mappedContent.reasoning } : {}),
		// thinking 签名与不可归一块随消息回传保留（工具链回放完整性，research §1.3）
		...(Object.keys(mappedContent.extra).length > 0 ? { providerExtra: { [ctx.provider]: mappedContent.extra } } : {}),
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
	return mapped.status === "completed" ? ({ ...base, status: "completed" } as ModelResponseFinished) : ({ ...base, status: "incomplete" } as ModelResponseFinished);
}

/* ---------- 流式装配器 ---------- */

interface BlockSlot {
	readonly index: number;
	kind: "message" | "tool_call" | "reasoning" | undefined;
	started: boolean;
	callId: string | undefined;
	name: string | undefined;
	rawArguments: string;
}

class AnthropicStreamAssembler implements StreamAssembler {
	private responseId: string | undefined;
	private readonly slots = new Map<number, BlockSlot>();
	private readonly textParts: string[] = [];
	private readonly reasoningParts: string[] = [];
	private signature: string | undefined;
	private stopWire: string | undefined;
	private usage: TokenUsage | undefined;
	private errorInfo: { type: string; message: string } | undefined;
	private readonly parseNotes: Record<string, JsonValue> = {};

	constructor(private readonly ctx: WireCallContext) {}

	private slotFor(index: number): BlockSlot {
		let slot = this.slots.get(index);
		if (slot === undefined) {
			slot = { index, kind: undefined, started: false, callId: undefined, name: undefined, rawArguments: "" };
			this.slots.set(index, slot);
		}
		return slot;
	}

	push(wireEvent: unknown): readonly ModelStreamEvent[] {
		const obj = wireObject(wireEvent);
		if (obj === undefined) return [];
		const events: ModelStreamEvent[] = [];
		const eventType = obj["type"];
		const rid = (): string => this.responseId ?? newResponseId();
		if (eventType === "ping") return [];
		if (eventType === "error") {
			// 流内错误事件（如 overloaded_error）：记录并在 finish 装配为 failed 响应
			const err = wireObject(obj["error"]);
			this.errorInfo = {
				type: typeof err?.["type"] === "string" ? (err["type"] as string) : "api_error",
				message: typeof err?.["message"] === "string" ? (err["message"] as string) : "Provider 流内错误事件",
			};
			return [];
		}
		if (eventType === "message_start") {
			const message = wireObject(obj["message"]);
			if (message !== undefined && typeof message["id"] === "string") this.responseId = message["id"] as string;
			// message_start 仅携带 input_tokens（Anthropic 流式用量分两处到达）
			const startUsage = wireObject(message?.["usage"]);
			if (startUsage !== undefined && typeof startUsage["input_tokens"] === "number" && this.usage === undefined) {
				this.usage = { inputTokens: startUsage["input_tokens"] as number, outputTokens: 0 };
			}
			events.push({ type: "response_started", responseId: rid(), ...(this.ctx.requestId !== undefined ? { requestId: this.ctx.requestId } : {}) });
			return events;
		}
		if (eventType === "content_block_start") {
			const index = typeof obj["index"] === "number" ? (obj["index"] as number) : 0;
			const block = wireObject(obj["content_block"]);
			const blockType = block?.["type"];
			const slot = this.slotFor(index);
			slot.started = true;
			if (blockType === "tool_use") {
				slot.kind = "tool_call";
				slot.callId = typeof block?.["id"] === "string" ? (block["id"] as string) : undefined;
				slot.name = typeof block?.["name"] === "string" ? (block["name"] as string) : undefined;
				if (slot.callId !== undefined && slot.name !== undefined) {
					events.push({ type: "output_started", responseId: rid(), outputIndex: index, kind: "tool_call" });
					events.push({ type: "tool_call_started", responseId: rid(), outputIndex: index, callId: slot.callId, name: slot.name });
				}
			} else {
				slot.kind = blockType === "thinking" ? "reasoning" : "message";
				events.push({ type: "output_started", responseId: rid(), outputIndex: index, kind: slot.kind });
			}
			return events;
		}
		if (eventType === "content_block_delta") {
			const index = typeof obj["index"] === "number" ? (obj["index"] as number) : 0;
			const delta = wireObject(obj["delta"]);
			if (delta === undefined) return [];
			const deltaType = delta["type"];
			if (deltaType === "text_delta" && typeof delta["text"] === "string") {
				this.textParts.push(delta["text"] as string);
				events.push({ type: "text_delta", responseId: rid(), outputIndex: index, delta: delta["text"] as string });
			} else if (deltaType === "thinking_delta" && typeof delta["thinking"] === "string") {
				this.reasoningParts.push(delta["thinking"] as string);
				events.push({ type: "reasoning_delta", responseId: rid(), outputIndex: index, delta: delta["thinking"] as string });
			} else if (deltaType === "signature_delta" && typeof delta["signature"] === "string") {
				this.signature = delta["signature"] as string; // 签名回传保留（research §1.3）
			} else if (deltaType === "input_json_delta" && typeof delta["partial_json"] === "string") {
				const slot = this.slotFor(index);
				slot.rawArguments += delta["partial_json"] as string;
				if (slot.callId !== undefined) {
					events.push({ type: "tool_call_arguments_delta", responseId: rid(), outputIndex: index, callId: slot.callId, delta: delta["partial_json"] as string });
				}
			}
			return events;
		}
		if (eventType === "content_block_stop") {
			const index = typeof obj["index"] === "number" ? (obj["index"] as number) : 0;
			const slot = this.slotFor(index);
			// 研究：content_block_stop 时才可安全解析工具参数（Anthropic input_json_delta 语义）
			if (slot.kind === "tool_call" && slot.callId !== undefined) {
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
				events.push({ type: "tool_call_arguments_done", responseId: rid(), outputIndex: index, callId: slot.callId, arguments: asJsonObject(args) });
			}
			return events;
		}
		if (eventType === "message_delta") {
			const delta = wireObject(obj["delta"]);
			if (delta !== undefined && typeof delta["stop_reason"] === "string") this.stopWire = delta["stop_reason"] as string;
			const usageWire = wireObject(obj["usage"]);
			if (usageWire !== undefined && typeof usageWire["output_tokens"] === "number") {
				this.usage = {
					inputTokens: this.usage?.inputTokens ?? 0,
					outputTokens: usageWire["output_tokens"] as number,
					...(typeof usageWire["cache_read_input_tokens"] === "number" ? { cacheReadTokens: usageWire["cache_read_input_tokens"] as number } : {}),
					...(typeof usageWire["cache_creation_input_tokens"] === "number" ? { cacheWriteTokens: usageWire["cache_creation_input_tokens"] as number } : {}),
				};
			}
			return events;
		}
		return [];
	}

	finish(): ModelResponse {
		const responseId = this.responseId ?? newResponseId();
		if (this.errorInfo !== undefined) {
			return {
				responseId,
				...(this.ctx.requestId !== undefined ? { requestId: this.ctx.requestId } : {}),
				status: "failed",
				finishReason: "other",
				error: { code: "provider_error", message: `${this.errorInfo.type}: ${this.errorInfo.message}` },
			} satisfies ModelResponseFailed;
		}
		const providerExtra: Record<string, JsonValue> = {};
		const mapped = mapStopReason(this.stopWire, providerExtra);
		if (this.stopWire === undefined) providerExtra["stop_reason_original"] = null;
		Object.assign(providerExtra, this.parseNotes);
		providerExtra["stop_reason"] = this.stopWire ?? null;
		if (this.signature !== undefined) providerExtra["thinking_signature"] = this.signature;
		if (this.usage !== undefined) providerExtra["usage"] = jsonValue(this.usage);
		const text = this.textParts.join("");
		const calls: ToolCall[] = [];
		for (const slot of [...this.slots.values()].sort((a, b) => a.index - b.index)) {
			if (slot.kind !== "tool_call" || slot.callId === undefined || slot.name === undefined) continue;
			let args: Record<string, unknown> = {};
			if (slot.rawArguments !== "") {
				try {
					const parsed = JSON.parse(slot.rawArguments) as unknown;
					if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
				} catch {
					// parseNotes 已在 arguments_done 事件处记录
				}
			}
			calls.push({ callId: slot.callId, name: slot.name, arguments: asJsonObject(args) });
		}
		const reasoning = this.reasoningParts.length > 0 ? this.reasoningParts.join("") : undefined;
		const messageExtra: Record<string, JsonValue> = {};
		if (this.signature !== undefined) messageExtra["thinking_signature"] = this.signature;
		const assistant: Message = {
			id: newMessageId(),
			role: "assistant",
			content: text.length > 0 ? [{ type: "text", text }] : [],
			...(calls.length > 0 ? { toolCalls: calls } : {}),
			...(reasoning !== undefined ? { reasoning } : {}),
			...(Object.keys(messageExtra).length > 0 ? { providerExtra: { [this.ctx.provider]: messageExtra } } : {}),
		};
		const base = {
			responseId,
			...(this.ctx.requestId !== undefined ? { requestId: this.ctx.requestId } : {}),
			finishReason: this.stopWire === undefined ? "interrupted" : mapped.reason,
			output: [assistant],
			...(this.usage !== undefined ? { usage: this.usage } : {}),
			providerExtra: { [this.ctx.provider]: providerExtra },
		};
		const status = this.stopWire === undefined ? "incomplete" : mapped.status;
		return status === "completed" ? ({ ...base, status: "completed" } as ModelResponseFinished) : ({ ...base, status: "incomplete" } as ModelResponseFinished);
	}
}

/* ---------- 适配器实例 ---------- */

export const anthropicMessagesAdapter: ProviderAdapter = {
	dialect: "anthropic-messages",
	toWireRequest,
	fromWireResponse,
	createStreamAssembler: (ctx: WireCallContext): StreamAssembler => new AnthropicStreamAssembler(ctx),
};
