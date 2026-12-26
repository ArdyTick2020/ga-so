/**
 * Kernel —— Message Protocol（消息协议）：Agent 会话与模型交互数据的统一内部表示。
 *
 * 职责边界（规格 §2.2 / §8）：
 * - 定义稳定的内部消息契约，能够无损承载主流 Provider 的消息结构
 *   （OpenAI messages / Anthropic content blocks / Gemini contents+parts），
 *   同时保留有意义差异（§6.1 统一而非同一）；
 * - 只定义**完整消息**。流式增量事件不属于本协议——它们是模型响应事件，
 *   由 Model Protocol 的 ModelStreamEvent 定义（§8.4 明确区分：完整消息 ≠ 增量事件）；
 * - 工具调用/结果在本协议中只做**会话表示**（谁调了什么、结果是什么）；
 *   执行层事实由 Tool Protocol 的 ToolCall/ToolResult 承载，映射规则见
 *   docs/message-protocol.md 与跨协议测试。
 *
 * 研究依据：OpenAI Chat Completions message params、Anthropic Messages content blocks、
 * Gemini Content/Part——逐条对照与归一决策见 docs/research.md §4.2 与 docs/message-protocol.md。
 */

import type { JsonObject, JsonValue } from "../foundation/json.ts";
import type { MessageId, ToolCallId } from "../foundation/identifier.ts";
import type { ProviderExtra, ToolCall, ToolName } from "./tool-protocol.ts";

/**
 * 统一角色集（§8.1；跨 Provider 归一决策见 docs/message-protocol.md §2）：
 * - system：环境/产品层系统指令（OpenAI system；Anthropic 顶层 system 参数；Gemini systemInstruction）；
 * - developer：开发者指令（OpenAI developer 角色，当前推理模型上取代 system；
 *   其余 Provider 无对应概念，适配器降级映射，映射表见协议文档）；
 * - user：终端用户输入；
 * - assistant：模型输出；
 * - tool：工具结果（OpenAI tool 角色；Anthropic 置于 user 消息内的 tool_result 块；
 *   Gemini 下一轮 user 消息内的 functionResponse——内部统一为独立角色）。
 */
export type MessageRole = "system" | "developer" | "user" | "assistant" | "tool";

/** 文本部件。所有 Provider 的公共最小内容单元。 */
export interface TextPart {
	readonly type: "text";
	readonly text: string;
}

/** 图片来源：base64 内联或 URL 引用（Anthropic source{base64|url} / Gemini inlineData|fileData / OpenAI image_url）。 */
export type ImageSource =
	| { readonly kind: "base64"; readonly mediaType: string; readonly data: string }
	| { readonly kind: "url"; readonly url: string };

/** 图片部件（§8.2：多模态内容；唯一纳入的多模态类型——三家 Provider 均原生支持）。 */
export interface ImagePart {
	readonly type: "image";
	readonly source: ImageSource;
}

/** 消息内容部件。 */
export type MessageContentPart = TextPart | ImagePart;

/** Agent 侧元数据（编排层所有，如时间戳、轮次号；不参与 Provider 传输语义）。 */
export type MessageMetadata = Readonly<Record<string, JsonValue>>;

/** 消息公共字段。id 为不透明标识符；顺序由会话数组位置表达（研究：各家均为有序数组）。 */
export interface MessageBase {
	readonly id: MessageId;
	readonly metadata?: MessageMetadata;
	/** Provider 原始信息的透传保留（§8.5 信息保全；键为 Provider 标识）。 */
	readonly providerExtra?: ProviderExtra;
}

/**
 * 系统指令消息。content 仅文本（研究：OpenAI system/developer 的 content 为
 * string|text parts；Gemini systemInstruction 同理——图片等富内容不属于指令位）。
 */
export interface SystemMessage extends MessageBase {
	readonly role: "system" | "developer";
	readonly content: readonly TextPart[];
}

/** 用户消息。 */
export interface UserMessage extends MessageBase {
	readonly role: "user";
	readonly content: readonly MessageContentPart[];
}

/**
 * 助手消息。
 * - content：可见输出部件（文本/图片）；
 * - toolCalls：模型发起的工具调用（可选；一次输出可含多个并行调用，各自独立 callId
 *   ——研究：OpenAI tool_calls 数组、Anthropic assistant 消息内多个 tool_use 块）；
 * - reasoning：统一推理文本（DeepSeek reasoning_content / Anthropic thinking /
 *   Gemini thought 部件的归一；推理完整性与签名的保留经 providerExtra，
 *   因为签名/加密推理块是 Provider 特有机制）。
 *
 * 响应级信息（stop reason、usage）不在消息上：它们是 Model Protocol 响应层的
 * 事实（§7 四级区分）；会话回放所需的 Provider 私有状态经 providerExtra 保留
 * （如 DeepSeek 工具链回传 reasoning_content 的要求）。
 */
export interface AssistantMessage extends MessageBase {
	readonly role: "assistant";
	readonly content: readonly MessageContentPart[];
	readonly toolCalls?: readonly ToolCall[];
	readonly reasoning?: string;
}

/**
 * 工具结果消息：工具执行结果进入会话的表示（role "tool"）。
 * - toolCallId：必填。与 AssistantMessage.toolCalls[].callId 关联（§8.3 关联链）；
 * - toolName：可选。结果对应的目标工具名（Gemini functionResponse 需要 name；
 *   冗余于调用记录，仅为自包含表示与人类可读性保留）；
 * - isError：必填显式（§6.7/§9.3：结果必须说明执行层发生了什么——MCP isError
 *   语义；禁止用歧义空结果暗示成功）；
 * - structured：可选。来自 ToolResult.structured 的透传（供需要结构化结果的
 *   下游消费）。
 */
export interface ToolResultMessage extends MessageBase {
	readonly role: "tool";
	readonly toolCallId: ToolCallId;
	readonly toolName?: ToolName;
	readonly content: readonly MessageContentPart[];
	readonly isError: boolean;
	readonly structured?: JsonValue;
}

/** 会话消息判别联合（按 role 判别）。 */
export type Message = SystemMessage | UserMessage | AssistantMessage | ToolResultMessage;

/**
 * 会话：有序消息数组（研究：三家 Provider 均以有序数组承载对话；
 * 顺序即数组位置，不设序号字段——§6.5 避免重复事实源）。
 * 会话连续性的语义规则（如 tool 消息必须紧跟含对应 callId 的 assistant 消息）
 * 属协议语义约束，跨协议测试覆盖（§12.5）。
 */
export type Conversation = readonly Message[];
