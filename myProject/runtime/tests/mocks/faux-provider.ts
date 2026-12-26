/**
 * runtime/tests/mocks/faux-provider.ts —— 测试专用 Fake Provider（§10.4）。
 *
 * 定位：协议级 Mock，用于 protocol/model 的单元测试——不冒充真实 Provider，
 * 不发网络请求；真实第三方 API 的集成验证见 tests/model.integration.test.ts
 * （需凭证，缺凭证时明确跳过并在交付文档 §14.9 列出）。
 *
 * 形态：注册一个 id 为 "faux" 的 ProviderDefinition（openai-chat 方言）+
 * 配套 ChatTransport Fake。Fake 按注册的脚本回放 wire 响应 / wire 事件流，
 * 并记录收到的 wire 请求（供测试断言请求转换结果）。
 */

import type { ProviderDefinition } from "../../model/provider-registry.ts";
import type { ChatTransport } from "../../model/client.ts";
import type { ModelConfigNode } from "../../configuration.keys.ts";

/** faux Provider 定义（openai-chat 方言；能力全开便于覆盖各请求形态）。 */
export function fauxProviderDefinition(): ProviderDefinition {
	return {
		id: "faux",
		dialect: "openai-chat",
		defaultBaseUrl: "http://127.0.0.1:1", // 不会被真实访问（Fake 传输不联网）
		apiKeyEnvVar: "FAUX_API_KEY",
		models: [
			{
				provider: "faux",
				id: "faux-mini",
				displayName: "Faux Mini",
				capabilities: {
					contextWindowTokens: 32768,
					maxOutputTokens: 4096,
					supportsToolCalling: true,
					supportsStreaming: true,
					supportsStructuredOutput: true,
					supportsImageInput: true,
					supportsReasoningControl: true,
					reasoningOutput: "separate",
				},
			},
			{
				provider: "faux",
				id: "faux-plain",
				displayName: "Faux Plain",
				capabilities: {
					contextWindowTokens: 8192,
					maxOutputTokens: 1024,
					supportsToolCalling: false,
					supportsStreaming: true,
					supportsStructuredOutput: false,
					supportsImageInput: false,
					reasoningOutput: "none",
				},
			},
		],
	};
}

/** 脚本化响应（按序消费）：非流式回放 wire 响应对象；流式回放 wire 事件数组。 */
export interface FauxScript {
	/** 非流式响应（complete 模式）。 */
	response?: unknown;
	/** 流式事件序列（stream 模式）。 */
	events?: unknown[];
	/** 抛出的传输层错误（模拟 API 异常 → 测 mapModelError 映射）。 */
	error?: unknown;
}

/** 记录 + 回放型 Fake 传输。 */
export class FauxTransport implements ChatTransport {
	readonly requests: Record<string, unknown>[] = [];
	private readonly queue: FauxScript[];
	constructor(scripts: FauxScript[]) {
		this.queue = [...scripts];
	}

	private next(): FauxScript {
		const hit = this.queue.shift();
		if (hit === undefined) throw new Error("FauxTransport：脚本队列已耗尽（测试脚本数少于请求数）。");
		return hit;
	}

	async complete(wireRequest: Record<string, unknown>): Promise<unknown> {
		this.requests.push(structuredClone(wireRequest));
		const script = this.next();
		if (script.error !== undefined) throw script.error;
		return script.response;
	}

	async *stream(wireRequest: Record<string, unknown>): AsyncIterable<unknown> {
		this.requests.push(structuredClone(wireRequest));
		const script = this.next();
		if (script.error !== undefined) throw script.error;
		for (const event of script.events ?? []) yield event;
	}
}

/** faux 测试用配置对象（满足 ConfigurationLike 最小面）。 */
export function fauxConfiguration(provider = "faux", id = "faux-mini", overrides: Partial<ModelConfigNode> = {}): { getModel(): ModelConfigNode } {
	const node: ModelConfigNode = { provider, id, ...overrides };
	return { getModel: () => node };
}
