/**
 * runtime/protocol/validate.ts —— 统一协议运行时校验（propmt-8 §3.3）。
 *
 * 职责：把 framework2 的编译期契约在运行时边界落地——外部数据（wire JSON、
 * 反序列化输入）在转换前必须通过结构守卫；内部构造的协议对象在跨模块交付前
 * 可复用同一守卫自检。校验规则完全来自 framework2 类型定义，不另立规范。
 *
 * 统一复用依据：三个协议的转换/调用边界都需要「结构合法性 ≠ 语义正确性」的
 * 第一道闸门（framework2 §6.6）；JSON 反序列化守卫（parseConversation 等）
 * 为未来的持久化与会话恢复提供单一入口。
 *
 * 注意：本文件不做语义校验（工具是否注册、参数是否符合 inputSchema、能力是否
 * 支持）——那些属 runtime/model 与工具执行边界；这里只保证结构合法。
 */

import { isJsonValue, type JsonObject } from "../../framework2/foundation/json.ts";
import type {
	AssistantMessage,
	Conversation,
	Message,
	MessageContentPart,
	SystemMessage,
	ToolResultMessage,
	UserMessage,
} from "../../framework2/kernel/message-protocol.ts";
import type { ModelRequest } from "../../framework2/kernel/model-protocol.ts";
import type { ToolCall, ToolDefinition } from "../../framework2/kernel/tool-protocol.ts";
import { recoverable } from "../../shares/errors.ts";

/** 协议校验错误（提示类：调用方修正输入结构后可重试）。 */
export function protocolIssue(message: string, hint?: string): AgentProtocolIssue {
	return recoverable("protocol", "PROTOCOL_INVALID_STRUCTURE", message, { hint });
}

export type AgentProtocolIssue = ReturnType<typeof recoverable>;

/** 校验图片来源结构。 */
function isImageSource(value: unknown): boolean {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	if (v["kind"] === "base64") return typeof v["mediaType"] === "string" && typeof v["data"] === "string";
	if (v["kind"] === "url") return typeof v["url"] === "string";
	return false;
}

/** 校验消息内容部件。 */
export function isMessageContentPart(value: unknown): value is MessageContentPart {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	if (v["type"] === "text") return typeof v["text"] === "string";
	if (v["type"] === "image") return isImageSource(v["source"]);
	return false;
}

/** 校验文本部件数组（系统指令位仅允许文本，framework2 SystemMessage 契约）。 */
function isTextPartArray(value: unknown): value is readonly { readonly type: "text"; readonly text: string }[] {
	return Array.isArray(value) && value.every((p) => typeof p === "object" && p !== null && (p as Record<string, unknown>)["type"] === "text" && typeof (p as Record<string, unknown>)["text"] === "string");
}

/** 校验工具调用对象结构。 */
export function isToolCall(value: unknown): value is ToolCall {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	if (typeof v["callId"] !== "string" || typeof v["name"] !== "string") return false;
	if (typeof v["arguments"] !== "object" || v["arguments"] === null || Array.isArray(v["arguments"])) return false;
	return Object.values(v["arguments"] as Record<string, unknown>).every(isJsonValue);
}

/** 校验工具定义结构（description/inputSchema 必填——framework2 收紧于 MCP）。 */
export function isToolDefinition(value: unknown): value is ToolDefinition {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	if (typeof v["name"] !== "string" || typeof v["description"] !== "string") return false;
	if (typeof v["inputSchema"] !== "object" || v["inputSchema"] === null) return false;
	return true;
}

/** 校验单条消息结构（按 role 判别）。 */
export function isMessage(value: unknown): value is Message {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	if (typeof v["id"] !== "string") return false;
	const role = v["role"];
	switch (role) {
		case "system":
		case "developer":
			return isTextPartArray(v["content"]);
		case "user":
			return Array.isArray(v["content"]) && v["content"].every(isMessageContentPart);
		case "assistant": {
			if (!Array.isArray(v["content"]) || !v["content"].every(isMessageContentPart)) return false;
			if (v["toolCalls"] !== undefined && (!Array.isArray(v["toolCalls"]) || !v["toolCalls"].every(isToolCall))) return false;
			return v["reasoning"] === undefined || typeof v["reasoning"] === "string";
		}
		case "tool": {
			if (typeof v["toolCallId"] !== "string") return false;
			if (!Array.isArray(v["content"]) || !v["content"].every(isMessageContentPart)) return false;
			return typeof v["isError"] === "boolean";
		}
		default:
			return false;
	}
}

/** 校验会话结构。 */
export function isConversation(value: unknown): value is Conversation {
	return Array.isArray(value) && value.every(isMessage);
}

/** 校验 ModelRequest 顶层结构（不校验能力/语义）。 */
export function isModelRequest(value: unknown): value is ModelRequest {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	if (typeof v["requestId"] !== "string" || typeof v["requestId"] !== "string") return false;
	if (typeof v["model"] !== "object" || v["model"] === null) return false;
	const model = v["model"] as Record<string, unknown>;
	if (typeof model["provider"] !== "string" || typeof model["id"] !== "string") return false;
	if (!isConversation(v["input"])) return false;
	if (v["tools"] !== undefined && (!Array.isArray(v["tools"]) || !v["tools"].every(isToolDefinition))) return false;
	return true;
}

/** 断言 ModelRequest（调用前边界）：不合法抛协议校验错误。 */
export function assertModelRequest(value: unknown): asserts value is ModelRequest {
	if (!isModelRequest(value)) {
		throw protocolIssue("ModelRequest 结构不合法（requestId/model/input 或 tools 结构错误）。", "构造方式见 framework2/kernel/model-protocol.ts。");
	}
}

/** 断言会话（反序列化/跨边界交付用）。 */
export function assertConversation(value: unknown): asserts value is Conversation {
	if (!isConversation(value)) {
		throw protocolIssue("Conversation 结构不合法（存在未知角色、缺失关联键或非法内容部件）。");
	}
}

/**
 * JSON 文本 → 会话（反序列化 + 结构守卫，单一入口）。
 * 序列化方向无需专门函数：协议对象全部 JSON 可序列化，直接 JSON.stringify。
 */
export function parseConversation(json: string): Conversation {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json) as unknown;
	} catch (err) {
		throw protocolIssue(`会话 JSON 反序列化失败：${err instanceof Error ? err.message : String(err)}`);
	}
	assertConversation(parsed);
	return parsed;
}

/** 断言值为合法 JSON 对象（wire 转换边界的取值域守卫）。 */
export function assertJsonObject(value: unknown): asserts value is JsonObject {
	if (typeof value !== "object" || value === null || Array.isArray(value) || !Object.values(value as Record<string, unknown>).every(isJsonValue)) {
		throw protocolIssue("期望 JSON 对象（取值域必须是合法 JSON 值）。");
	}
}

/* 以下类型导出供适配器收窄使用（守卫通过后的安全形态）。 */
export type { AssistantMessage, SystemMessage, ToolResultMessage, UserMessage };
