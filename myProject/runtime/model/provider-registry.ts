/**
 * runtime/model/provider-registry.ts —— Provider 注册表与内置 Provider 定义。
 *
 * 设计依据（propmt-8 §9 研究：pi-ai providers/ 目录 + Vercel AI SDK provider
 * 注册表 + LangChain initChatModel 的 "provider:model" 解析）：
 * - Provider 定义 = 厂商接入事实：wire 方言、默认端点、API Key 环境变量约定、
 *   模型目录（framework2 ModelDescriptor，含能力声明）；
 * - wire 方言与厂商解耦：openai-chat 方言同时服务 openai 与 deepseek
 *   （OpenAI 兼容端点）——新厂商若复用已有方言，只需注册新定义，无需新适配器；
 * - 注册表无重复注册（重复 id 抛错）、无过度容器系统（一个 Map + 两个函数）；
 * - 未知 Provider/模型的处理在 resolve 层（显式错误，不散落硬编码判断）。
 *
 * 模型目录能力依据：framework2/docs/model-protocol.md §4 模型画像 + 仓库既有
 * agent-factory.ts 的 deepseek 定义（context 128K / 输出 8K/16K）。
 */

import type { ModelDescriptor } from "../../framework2/kernel/model-protocol.ts";

export type { ModelDescriptor };
import type { WireDialect } from "../protocol/adapter.ts";
import { recoverable } from "../../shares/errors.ts";

/** Provider 接入定义（注册表条目）。 */
export interface ProviderDefinition {
	/** Provider 标识（配置 model.provider 的合法取值之一）。 */
	readonly id: string;
	/** 使用的 wire 方言（决定请求/响应适配器）。 */
	readonly dialect: WireDialect;
	/** 默认 API 端点（配置 model.baseURL 缺省时使用）。 */
	readonly defaultBaseUrl: string;
	/** API Key 环境变量约定（配置 model.apiKey 缺省时回退）。 */
	readonly apiKeyEnvVar: string;
	/** 模型目录（含能力声明；模型解析依据）。 */
	readonly models: readonly ModelDescriptor[];
}

const REGISTRY = new Map<string, ProviderDefinition>();

/** 注册 Provider 定义（重复 id 抛错，避免重复注册）。 */
export function registerProvider(definition: ProviderDefinition): void {
	if (REGISTRY.has(definition.id)) {
		throw new Error(`Provider 已注册：${definition.id}（禁止重复注册）`);
	}
	REGISTRY.set(definition.id, definition);
}

/** 获取 Provider 定义；未知 Provider 返回 undefined（调用方决定错误形态）。 */
export function getProviderDefinition(providerId: string): ProviderDefinition | undefined {
	return REGISTRY.get(providerId);
}

/** 已注册 Provider 列表（诊断信息用）。 */
export function listProviders(): readonly ProviderDefinition[] {
	return [...REGISTRY.values()];
}

/**
 * 模型解析：Provider + 模型 ID → 接入定义与模型描述。
 * 未知 Provider / 未知模型抛显式错误（提示类：修正配置后可重试）；
 * 错误信息列出可用项（仓库 agent-factory 先例的通用化）。
 */
export function resolveModel(providerId: string, modelId: string): { definition: ProviderDefinition; descriptor: ModelDescriptor } {
	const definition = getProviderDefinition(providerId);
	if (definition === undefined) {
		throw recoverable("model", "MODEL_UNKNOWN_PROVIDER", `未知的模型 Provider：${providerId}（已注册：${listProviders().map((p) => p.id).join(", ")}）。`, {
			hint: "检查配置 model.provider，或在 runtime/model 注册新的 Provider 定义。",
		});
	}
	const model = definition.models.find((m) => m.id === modelId);
	if (model === undefined) {
		throw recoverable("model", "MODEL_UNKNOWN_MODEL", `Provider ${providerId} 下未找到模型 ${modelId}，可用：${definition.models.map((m) => m.id).join(", ")}。`, {
			location: undefined,
			path: undefined,
			hint: "检查配置 model.id 是否为该 Provider 支持的模型。",
		});
	}
	return { definition, descriptor: model };
}

/* ---------- 内置 Provider（本仓库真实接入需求：DeepSeek/OpenAI/Anthropic） ---------- */

registerProvider({
	id: "deepseek",
	dialect: "openai-chat",
	defaultBaseUrl: "https://api.deepseek.com",
	apiKeyEnvVar: "DEEPSEEK_API_KEY",
	models: [
		{
			provider: "deepseek",
			id: "deepseek-chat",
			displayName: "DeepSeek Chat",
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
			displayName: "DeepSeek Reasoner",
			capabilities: {
				contextWindowTokens: 131072,
				maxOutputTokens: 16384,
				supportsToolCalling: true,
				supportsStreaming: true,
				supportsStructuredOutput: false,
				supportsImageInput: false,
				supportsReasoningControl: true,
				reasoningOutput: "separate",
			},
		},
	],
});

registerProvider({
	id: "openai",
	dialect: "openai-chat",
	defaultBaseUrl: "https://api.openai.com/v1",
	apiKeyEnvVar: "OPENAI_API_KEY",
	models: [
		{
			provider: "openai",
			id: "gpt-4o",
			displayName: "GPT-4o",
			capabilities: {
				contextWindowTokens: 128000,
				maxOutputTokens: 16384,
				supportsToolCalling: true,
				supportsStreaming: true,
				supportsStructuredOutput: true,
				supportsImageInput: true,
				reasoningOutput: "none",
			},
		},
		{
			provider: "openai",
			id: "gpt-4o-mini",
			displayName: "GPT-4o mini",
			capabilities: {
				contextWindowTokens: 128000,
				maxOutputTokens: 16384,
				supportsToolCalling: true,
				supportsStreaming: true,
				supportsStructuredOutput: true,
				supportsImageInput: true,
				reasoningOutput: "none",
			},
		},
	],
});

registerProvider({
	id: "anthropic",
	dialect: "anthropic-messages",
	defaultBaseUrl: "https://api.anthropic.com",
	apiKeyEnvVar: "ANTHROPIC_API_KEY",
	models: [
		{
			provider: "anthropic",
			id: "claude-sonnet-4-6",
			displayName: "Claude Sonnet 4.6",
			capabilities: {
				contextWindowTokens: 200000,
				maxOutputTokens: 64000,
				supportsToolCalling: true,
				supportsStreaming: true,
				supportsStructuredOutput: false,
				supportsImageInput: true,
				supportsReasoningControl: true,
				reasoningOutput: "inline",
			},
		},
		{
			provider: "anthropic",
			id: "claude-haiku-4-5",
			displayName: "Claude Haiku 4.5",
			capabilities: {
				contextWindowTokens: 200000,
				maxOutputTokens: 64000,
				supportsToolCalling: true,
				supportsStreaming: true,
				supportsStructuredOutput: false,
				supportsImageInput: true,
				reasoningOutput: "none",
			},
		},
	],
});
