/**
 * runtime/protocol/adapter.ts —— Provider wire 方言适配器契约。
 *
 * 职责边界（propmt-8 §3.4 / §8）：
 * - 适配器负责「framework2 内部协议 ↔ 第三方 Provider wire 格式」的双向转换
 *   （IR 分层：framework2 = 内部表示，wire = Provider 前后端格式）；
 * - 适配器不发起网络请求、不管理认证/客户端（那是 runtime/model 的职责）；
 *   适配器只做纯转换（输入内部结构或 wire JSON，输出 wire 结构或内部结构）；
 * - 第三方 SDK 类型不得进入本契约与实现（wire 一律是 unknown/JSON 结构，
 *   经 validate.ts 结构守卫校验后转换，§3.4「不让 SDK 类型污染协议」）；
 * - 不可归一的 Provider 差异（id 前缀、指令位置、参数形态等）在本层消化，
 *   归一规则见 framework2/docs/*.md 映射表；原始信息经 providerExtra 保留。
 *
 * 方言与厂商的关系（研究：pi-ai 的 providers/ 与 api/ 分层、Vercel AI SDK 的
 * @ai-sdk/provider 契约）：一个 wire 方言可服务多个厂商（openai-chat 方言同时
 * 服务 openai 与 deepseek——OpenAI 兼容端点），厂商差异通过 WireCallContext.provider
 * 参数化（如 developer 角色映射、reasoning_content 回传）。
 */

import { isJsonValue, type JsonObject, type JsonValue } from "../../framework2/foundation/json.ts";
import type { ModelRequest, ModelResponse, ModelStreamEvent } from "../../framework2/kernel/model-protocol.ts";
import { fatal } from "../../shares/errors.ts";

/** 支持的 wire 方言标识。 */
export type WireDialect = "openai-chat" | "anthropic-messages";

/** 一次 wire 转换调用的上下文（适配器据此参数化厂商差异与关联键）。 */
export interface WireCallContext {
	/** Provider 标识（决定方言内的厂商差异分支与 providerExtra 键名）。 */
	readonly provider: string;
	/** 模型 ID（写入 wire 请求的 model 字段）。 */
	readonly modelId: string;
	/** 请求关联键（响应/流事件回显，建立 request↔response 关联）。 */
	readonly requestId?: string;
}

/**
 * Provider wire 方言适配器。
 * 实现必须是纯转换：无网络 I/O、无客户端状态、无全局可变状态。
 */
export interface ProviderAdapter {
	readonly dialect: WireDialect;
	/** 内部 ModelRequest → wire 请求 JSON（结构符合该方言的 API 规格）。 */
	toWireRequest(request: ModelRequest, ctx: WireCallContext): Record<string, unknown>;
	/** wire 响应 JSON → 内部 ModelResponse（含结构校验；结构非法抛 AgentError）。 */
	fromWireResponse(wire: unknown, ctx: WireCallContext): ModelResponse;
	/** 创建流式装配器：逐个消费 wire 流事件，产出内部事件；结束时装配权威响应。 */
	createStreamAssembler(ctx: WireCallContext): StreamAssembler;
}

/**
 * 流式装配器（一次流式调用一个实例，不可复用）。
 *
 * 语义（framework2 §8.4 / ModelStreamEvent 契约）：
 * - push 顺序消费 wire 事件流，返回 0..n 个内部事件（增量/生命周期）；
 * - 终态（wire 流自然结束）由 finish() 装配完整权威 ModelResponse——研究：
 *   OpenAI/Anthropic 均以终态为准，不信任 delta 拼装；
 * - wire 层的异常（网络/HTTP 错误）不进入装配器：由调用层捕获并映射
 *   （runtime/model/call.ts），装配器只处理合法 wire 事件序列。
 */
export interface StreamAssembler {
	/** 消费一个 wire 流事件（不合法的结构抛 AgentError）。 */
	push(wireEvent: unknown): readonly ModelStreamEvent[];
	/** wire 流结束：装配最终权威 ModelResponse（调用方负责以终态事件交付）。 */
	finish(): ModelResponse;
}

/** 生成内部响应标识（wire 未携带 id 时的确定性回退：resp_<uuid>）。 */
export function newResponseId(): string {
	return `resp_${crypto.randomUUID()}`;
}

/** 生成内部消息标识（装配输出消息用：msg_<uuid>）。 */
export function newMessageId(): string {
	return `msg_${crypto.randomUUID()}`;
}

/** wire 任意值 → JsonValue（取值域校验；非法值抛 wire 无效错误——阻断性集成错误）。 */
export function jsonValue(value: unknown): JsonValue {
	if (!isJsonValue(value)) {
		throw fatal("protocol", "PROTOCOL_WIRE_INVALID", "wire 载荷含非法 JSON 取值（非有限数值或非普通结构）。");
	}
	return value;
}

/** wire 侧普通对象 → JsonObject（取值域校验后收窄）。 */
export function asJsonObject(value: Record<string, unknown>): JsonObject {
	if (!Object.values(value).every(isJsonValue)) {
		throw fatal("protocol", "PROTOCOL_WIRE_INVALID", "wire 对象含非法 JSON 取值。");
	}
	return value as JsonObject;
}

/** 解析 wire 中的 JSON 对象字段（不存在/非对象返回 undefined；不抛错）。 */
export function wireObject(value: unknown): Record<string, unknown> | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return undefined;
	return value as Record<string, unknown>;
}
