/**
 * runtime/protocol —— 三大核心协议的运行实现模块（公共入口）。
 *
 * 职责（propmt-8 §3）：
 * - 消费 framework2 的 Model/Message/Tool 协议契约，落实运行时边界：
 *   统一结构校验（validate.ts）、wire 方言适配（adapters/）；
 * - 适配器为纯转换：不连网、不管认证、不建客户端（runtime/model 职责）；
 * - 第三方 SDK 类型不进入本模块（wire 一律 unknown/JSON + 结构守卫）；
 * - 不可归一的 Provider 差异在方言内消化并经 providerExtra 保留原始信息。
 *
 * 方言注册（§3.4）：wire 方言与厂商解耦——openai-chat 方言同时服务 openai 与
 * deepseek（OpenAI 兼容端点）；新 Provider 通过在 runtime/model 注册时选择
 * 已有方言或新增方言适配器接入，无需改动本模块既有转换逻辑。
 */
import { fatal } from "../../shares/errors.ts";
import type { ProviderAdapter, WireDialect } from "./adapter.ts";
import { anthropicMessagesAdapter } from "./adapters/anthropic-messages.ts";
import { openaiChatAdapter } from "./adapters/openai-chat.ts";

/** 已注册的 wire 方言适配器（本模块唯一注册面；无全局可变状态）。 */
const ADAPTERS: ReadonlyMap<WireDialect, ProviderAdapter> = new Map<WireDialect, ProviderAdapter>([
	[openaiChatAdapter.dialect, openaiChatAdapter],
	[anthropicMessagesAdapter.dialect, anthropicMessagesAdapter],
]);

/** 按方言取适配器；未知方言抛阻断错误（内部编程错误，不可恢复）。 */
export function getWireAdapter(dialect: WireDialect): ProviderAdapter {
	const adapter = ADAPTERS.get(dialect);
	if (adapter === undefined) {
		throw fatal("protocol", "PROTOCOL_UNKNOWN_DIALECT", `未注册的 wire 方言：${dialect}。`);
	}
	return adapter;
}

export type { ProviderAdapter, StreamAssembler, WireCallContext, WireDialect } from "./adapter.ts";
export { newMessageId, newResponseId } from "./adapter.ts";
export {
	assertConversation,
	assertModelRequest,
	isConversation,
	isMessage,
	isMessageContentPart,
	isModelRequest,
	isToolCall,
	isToolDefinition,
	parseConversation,
	protocolIssue,
} from "./validate.ts";
export { anthropicMessagesAdapter } from "./adapters/anthropic-messages.ts";
export { openaiChatAdapter } from "./adapters/openai-chat.ts";

// ---- Tool Protocol 执行边界（工具接入；propmt-9） ----
export {
	ToolRegistry,
	executeToolCall,
	toolResultToMessage,
	alwaysComplete,
	protocolErrorPlaceholder,
	type ToolEntrypoint,
	type ToolEntrypointResult,
	type CompletionDecision,
	type ToolHostTextContent,
	type ToolHostImageContent,
	type CompletionPolicy,
	type ToolExecutionOptions,
	type ToolUpdateEmit,
} from "./tools.ts";
export { runToolBatch } from "./tool-batch.ts";
export { createAgentToolRegistry, createTaskStore, type AgentToolRegistryOptions } from "./agent-tools.ts";
