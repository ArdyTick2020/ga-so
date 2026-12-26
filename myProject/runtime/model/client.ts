/**
 * runtime/model/client.ts —— 第三方 API 客户端的初始化与传输抽象。
 *
 * 职责边界（propmt-8 §4.2/§4.3）：
 * - 本文件负责初始化第三方 SDK 客户端（API Key / Base URL / 模型 ID 等连接参数）；
 * - SDK 类型只在本文件内出现：对外仅暴露 ChatTransport（wire JSON 进出），
 *   协议适配（runtime/protocol）与调用层（call.ts）不接触 SDK 类型
 *   （§3.4「不让第三方 SDK 的类型污染协议」）；
 * - API Key 解析顺序：配置 model.apiKey → Provider 环境变量（三家 SDK 官方
 *   环境变量约定）；两者皆缺 → 阻断错误（Runtime 无法继续）；
 * - 传输实例按 (provider, baseURL, apiKey 指纹) 缓存，避免重复创建（§4.2；
 *   仓库 custom-models.ts 的去重先例）；apiKey 以 SHA-256 指纹参与键，不在
 *   缓存键中存明文。
 *
 * 测试注入口：TransportFactory 可注入（§10.4 测试专用 Fake；不冒充真实实现，
 * 真实集成测试另见 tests/model.integration.test.ts）。
 */

import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { fatal } from "../../shares/errors.ts";
import type { WireDialect } from "../protocol/adapter.ts";
import type { ProviderDefinition } from "./provider-registry.ts";

/** wire 传输：非流式请求 → wire 响应 JSON；流式请求 → wire 事件异步迭代。 */
export interface ChatTransport {
	complete(wireRequest: Record<string, unknown>): Promise<unknown>;
	stream(wireRequest: Record<string, unknown>): AsyncIterable<unknown>;
}

/** 传输工厂（默认实现为 SDK 传输；测试可注入 Fake）。 */
export type TransportFactory = (definition: ProviderDefinition, settings: { apiKey?: string; baseURL?: string }) => ChatTransport;

/** 传输缓存键（apiKey 仅以指纹参与）。 */
function transportKey(providerId: string, baseURL: string, apiKey: string): string {
	const fingerprint = createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
	return `${providerId}|${baseURL}|${fingerprint}`;
}

const TRANSPORT_CACHE = new Map<string, ChatTransport>();

/** 带缓存的传输获取（同键复用实例，避免重复建连）。 */
export function cachedTransport(definition: ProviderDefinition, settings: { apiKey?: string; baseURL?: string }, factory: TransportFactory): ChatTransport {
	const key = transportKey(definition.id, settings.baseURL ?? definition.defaultBaseUrl, settings.apiKey ?? "");
	const cached = TRANSPORT_CACHE.get(key);
	if (cached !== undefined) return cached;
	const transport = factory(definition, settings);
	TRANSPORT_CACHE.set(key, transport);
	return transport;
}

/** 解析 API Key：配置优先，环境变量回退；皆缺 → 阻断错误。 */
export function resolveApiKey(definition: ProviderDefinition, settings: { apiKey?: string }): string {
	const fromConfig = settings.apiKey;
	if (fromConfig !== undefined && fromConfig.length > 0) return fromConfig;
	const fromEnv = process.env[definition.apiKeyEnvVar];
	if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv;
	throw fatal("model", "MODEL_MISSING_API_KEY", `缺少模型 API Key：配置 model.apiKey 未设置，且环境变量 ${definition.apiKeyEnvVar} 不存在。`, {
		hint: `在配置中填写 model.apiKey，或设置环境变量 ${definition.apiKeyEnvVar}。`,
	});
}

/** openai-chat 方言传输（OpenAI SDK；OpenAI 兼容端点同用，如 DeepSeek）。 */
function createOpenAIChatTransport(apiKey: string, baseURL: string): ChatTransport {
	const client = new OpenAI({ apiKey, baseURL });
	type CreateParams = Parameters<typeof client.chat.completions.create>[0];
	return {
		async complete(wireRequest) {
			// SDK 类型边界：wire JSON → SDK 参数类型（唯一转换点，不外溢）
			return client.chat.completions.create(wireRequest as unknown as CreateParams);
		},
		async *stream(wireRequest) {
			const stream = await client.chat.completions.create({ ...(wireRequest as unknown as CreateParams), stream: true });
			for await (const chunk of stream) yield chunk as unknown; // SDK 类型边界：运行时即 wire JSON
		},
	};
}

/** anthropic-messages 方言传输（Anthropic SDK）。 */
function createAnthropicTransport(apiKey: string, baseURL: string): ChatTransport {
	const client = new Anthropic({ apiKey, baseURL });
	type CreateParams = Parameters<typeof client.messages.create>[0];
	return {
		async complete(wireRequest) {
			return client.messages.create(wireRequest as unknown as CreateParams);
		},
		async *stream(wireRequest) {
			const stream = await client.messages.create({ ...(wireRequest as unknown as CreateParams), stream: true });
			for await (const event of stream) yield event as unknown;
		},
	};
}

/** 默认传输工厂：按方言构造 SDK 传输（未知方言抛阻断错误）。 */
export function createSdkTransport(definition: ProviderDefinition, settings: { apiKey?: string; baseURL?: string }): ChatTransport {
	const apiKey = resolveApiKey(definition, settings);
	const baseURL = settings.baseURL ?? definition.defaultBaseUrl;
	const dialect: WireDialect = definition.dialect;
	switch (dialect) {
		case "openai-chat":
			return createOpenAIChatTransport(apiKey, baseURL);
		case "anthropic-messages":
			return createAnthropicTransport(apiKey, baseURL);
		default: {
			const exhaustive: never = dialect;
			throw fatal("model", "MODEL_UNKNOWN_DIALECT", `Provider ${definition.id} 使用了未实现的 wire 方言：${String(exhaustive)}。`);
		}
	}
}
