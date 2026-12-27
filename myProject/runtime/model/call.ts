/**
 * runtime/model/call.ts —— 模型统一调用入口（协议级请求/响应交付）。
 *
 * 职责边界（propmt-8 §4.2/§4.3）：
 * - 消费 configuration.parse.ts 封装的配置对象（不重新扫描/读取/解析配置文件）；
 * - 解析 Provider/模型（provider-registry），经协议适配器（runtime/protocol）
 *   完成内部协议 ↔ wire 的转换（不自行维护第二套消息/工具规范）；
 * - 能力前置检查（framework2 ModelCapabilities：不支持的能力显式报错，
 *   不静默假定）；请求级 generation 与配置默认值合并（请求级优先）；
 * - 第三方 API 异常 → ModelError 映射（framework2 ModelResponseFailed 表示）；
 *   本地错误（配置/校验/未知模型）以 AgentError 抛出。
 *
 * 调用关系（§8）：Agent 启动 → configuration.parse → model（本模块）→
 * protocol 适配 → SDK 传输（client.ts）→ 第三方 LLM。
 */

import type { JsonObject } from "../../framework2/foundation/json.ts";
import type {
	GenerationParams,
	ModelRequest,
	ModelRetryPolicy,
	ModelResponse,
	ModelResponseFailed,
	ModelStreamEvent,
} from "../../framework2/kernel/model-protocol.ts";
import type { ProviderDefinition, ModelDescriptor } from "./provider-registry.ts";
import { resolveModel } from "./provider-registry.ts";
import { newResponseId } from "../protocol/adapter.ts";
import { getWireAdapter } from "../protocol/index.ts";
import { assertModelRequest } from "../protocol/validate.ts";
import { cachedTransport, createSdkTransport, type ChatTransport, type TransportFactory } from "./client.ts";
import { errorMessage, fatal, isAgentError, recoverable } from "../../shares/errors.ts";
import type { AgentConfiguration } from "../configuration.parse.ts";
import type { ModelConfigNode } from "../configuration.keys.ts";

/** 配置操作对象的结构化最小面（AgentConfiguration 满足；测试可注入等价对象）。 */
export interface ConfigurationLike {
	getModel(): ModelConfigNode;
}

/** 运行时模型句柄：统一调用入口。 */
export interface RuntimeModel {
	readonly definition: ProviderDefinition;
	readonly descriptor: ModelDescriptor;
	readonly settings: ModelConfigNode;
	/** 非流式调用：内部 ModelRequest → ModelResponse（含 failed 变体）。 */
	call(request: ModelRequest): Promise<ModelResponse>;
	/** 流式调用：wire 事件 → ModelStreamEvent 序列（以终态事件收尾）。 */
	stream(request: ModelRequest): AsyncIterable<ModelStreamEvent>;
}

export interface RuntimeModelOptions {
	/** 传输工厂注入（测试 Fake 用；缺省 = SDK 传输）。 */
	transportFactory?: TransportFactory;
}

/** 能力前置检查失败（提示类：换模型或去掉该能力用法）。 */
function unsupported(capability: string, descriptor: ModelDescriptor): Error {
	return recoverable("model", "MODEL_UNSUPPORTED_CAPABILITY", `模型 ${descriptor.provider}/${descriptor.id} 不支持的能力被请求：${capability}。`, {
		hint: "改用支持该能力的模型，或去掉对应的请求字段。",
	});
}

/** 请求是否包含图片输入（能力检查用）。 */
function hasImageInput(request: ModelRequest): boolean {
	return request.input.some(
		(m) => m.role !== "tool" && m.role !== "system" && m.role !== "developer" && m.content.some((p) => p.type === "image"),
	);
}

/** 生成参数合并：请求级字段优先，配置 model.params 提供缺省。 */
function mergeGeneration(request: ModelRequest, settings: ModelConfigNode): GenerationParams | undefined {
	const p = settings.params;
	const g = request.generation;
	if ((p === undefined || Object.keys(p).length === 0) && g === undefined) return undefined;
	return {
		temperature: g?.temperature ?? p?.temperature,
		topP: g?.topP ?? p?.topP,
		maxOutputTokens: g?.maxOutputTokens ?? p?.maxOutputTokens,
		stopSequences: g?.stopSequences ?? p?.stopSequences,
	};
}

/** 第三方 API 异常 → ModelError（HTTP 语义映射；细分归 details/providerExtra）。 */
function mapModelError(err: unknown, provider: string): ModelResponseFailed["error"] {
	const shape = (typeof err === "object" && err !== null ? err : {}) as { status?: unknown; type?: unknown; message?: unknown };
	const status = typeof shape["status"] === "number" ? (shape["status"] as number) : undefined;
	const rawMessage = typeof shape["message"] === "string" && shape["message"].length > 0 ? (shape["message"] as string) : errorMessage(err);
	let code: ModelResponseFailed["error"]["code"];
	if (status === 401 || status === 403) code = "authentication";
	else if (status === 402 || /insufficient|quota|billing/i.test(rawMessage)) code = "quota";
	else if (status === 429 || /rate.?limit|too many requests/i.test(rawMessage)) code = "rate_limit";
	else if (status !== undefined && status >= 400 && status < 500) code = "invalid_request";
	else if (status !== undefined && status >= 500) code = "provider_error";
	else if (/abort/i.test(rawMessage)) code = "aborted";
	else if (/ECONN|ETIMEDOUT|network|fetch failed|socket/i.test(rawMessage)) code = "network";
	else code = "provider_error";
	const details: Record<string, unknown> = { ...(status !== undefined ? { httpStatus: status } : {}), ...(typeof shape["type"] === "string" ? { errorType: shape["type"] } : {}) };
	return {
		code,
		message: rawMessage,
		details: Object.keys(details).length > 0 ? (details as JsonObject) : undefined,
		providerExtra: { [provider]: { errorType: typeof shape["type"] === "string" ? shape["type"] : null } },
	};
}

/** 构造失败响应（调用层捕获 wire 错误的统一出口）。 */
function failedResponse(error: ModelResponseFailed["error"], requestId: string | undefined, responseId?: string): ModelResponseFailed {
	return {
		responseId: responseId ?? newResponseId(),
		...(requestId !== undefined ? { requestId } : {}),
		status: "failed",
		finishReason: "other",
		error,
	};
}

/* ---------- 传输重试（propmt-10 A7；fw2 ModelRetryPolicy 的运行时执行） ---------- */

/** 缺省可重试分类（传输瞬时故障；对齐 pi-ai provider-retry + LangGraph retryOn 缺省）：
 * rate_limit / provider_error / network 可重试；invalid_request 仅 HTTP 408/409
 * （pi-ai 语义）；authentication / quota / unsupported_capability / aborted 永不重试。 */
function defaultRetryOnError(error: ModelResponseFailed["error"]): boolean {
	if (error.code === "rate_limit" || error.code === "provider_error" || error.code === "network") return true;
	if (error.code === "invalid_request") {
		const status = (error.details as JsonObject | undefined)?.["httpStatus"];
		return status === 408 || status === 409;
	}
	return false;
}

/** 策略求解（opt-in：无策略/缺省 maxAttempts=1 = 不重试）。 */
function resolveRetry(policy: ModelRetryPolicy | undefined): {
	maxAttempts: number;
	retryOn: (error: ModelResponseFailed["error"]) => boolean;
	initialDelayMs: number;
	backoffFactor: number;
	maxDelayMs: number;
	jitter: boolean;
} {
	return {
		maxAttempts: Math.max(1, Math.floor(policy?.maxAttempts ?? 1)),
		retryOn: policy?.retryOn ?? defaultRetryOnError,
		initialDelayMs: Math.max(0, policy?.initialDelayMs ?? 500),
		backoffFactor: policy?.backoffFactor ?? 2,
		maxDelayMs: Math.max(0, policy?.maxDelayMs ?? 30_000),
		jitter: policy?.jitter === true,
	};
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 第 attempt 次失败后的退避等待（指数 + 封顶 + 可选抖动）。 */
async function retryDelay(retry: ReturnType<typeof resolveRetry>, attempt: number): Promise<void> {
	const raw = retry.initialDelayMs * Math.pow(retry.backoffFactor, attempt - 1);
	const capped = Math.min(raw, retry.maxDelayMs);
	await sleep(retry.jitter ? Math.random() * capped : capped);
}

/** 创建运行时模型（消费配置对象；一个配置节点一个句柄）。 */
export function createRuntimeModel(configuration: ConfigurationLike, options: RuntimeModelOptions = {}): RuntimeModel {
	const settings = configuration.getModel();
	const { definition, descriptor } = resolveModel(settings.provider, settings.id);
	const adapter = getWireAdapter(definition.dialect);
	const factory: TransportFactory = options.transportFactory ?? createSdkTransport;
	const transport: ChatTransport = cachedTransport(definition, { apiKey: settings.apiKey, baseURL: settings.baseURL }, factory);

	/** 请求准备：结构校验 → 能力检查 → 生成参数合并 → stream 标志定值。 */
	function prepare(request: ModelRequest, streaming: boolean): { request: ModelRequest; ctx: { provider: string; modelId: string; requestId?: string } } {
		assertModelRequest(request);
		const caps = descriptor.capabilities;
		if (request.tools !== undefined && request.tools.length > 0 && !caps.supportsToolCalling) throw unsupported("tools（工具调用）", descriptor);
		if (request.structuredOutput !== undefined && !caps.supportsStructuredOutput) throw unsupported("structuredOutput（Schema 约束输出）", descriptor);
		if (hasImageInput(request) && !caps.supportsImageInput) throw unsupported("image（图片输入）", descriptor);
		if (request.reasoningEffort !== undefined && caps.supportsReasoningControl !== true) throw unsupported("reasoningEffort（推理力度控制）", descriptor);
		const generation = mergeGeneration(request, settings);
		const prepared: ModelRequest = { ...request, ...(generation !== undefined ? { generation } : {}), stream: streaming };
		const ctx = { provider: definition.id, modelId: descriptor.id, ...(request.requestId !== undefined ? { requestId: request.requestId } : {}) };
		return { request: prepared, ctx };
	}

	return {
		definition,
		descriptor,
		settings,

		async call(request: ModelRequest): Promise<ModelResponse> {
			const { request: prepared, ctx } = prepare(request, false);
			const wire = adapter.toWireRequest(prepared, ctx);
			const retry = resolveRetry(prepared.retry);
			for (let attempt = 1; ; attempt++) {
				let wireResponse: unknown;
				try {
					wireResponse = await transport.complete(wire);
				} catch (err) {
					if (isAgentError(err)) throw err; // 协议/配置类错误原样上抛（不吞）
					const error = mapModelError(err, definition.id);
					// 重试条件：仍有尝试余量 && 谓词放行。非流式尝试失败 = 未获得响应，
					// 不存在部分结果；重复请求风险限于计费侧效应（业界标准行为）。
					if (attempt >= retry.maxAttempts || !retry.retryOn(error)) {
						return failedResponse(error, request.requestId);
					}
					await retryDelay(retry, attempt);
					continue;
				}
				return adapter.fromWireResponse(wireResponse, ctx); // wire 结构非法 → 阻断错误（集成缺陷）
			}
		},

		async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
			const { request: prepared, ctx } = prepare(request, true);
			const wire = adapter.toWireRequest(prepared, ctx);
			const assembler = adapter.createStreamAssembler(ctx);
			const retry = resolveRetry(prepared.retry);
			let responseId: string | undefined;

			// 连接阶段：首个 wire 事件到达前可重试（尚未发出任何事件 → 无重复发送风险；
			// 超时/中止语义：重试等待不可中止，消费方放弃迭代后至多重试至 maxAttempts）。
			let iterator: AsyncIterator<unknown> | undefined;
			for (let attempt = 1; ; attempt++) {
				iterator = transport.stream(wire)[Symbol.asyncIterator]();
				let first: IteratorResult<unknown>;
				try {
					first = await iterator.next();
				} catch (err) {
					if (isAgentError(err)) throw err;
					const error = mapModelError(err, definition.id);
					if (attempt >= retry.maxAttempts || !retry.retryOn(error)) {
						yield { type: "response_failed", responseId: newResponseId(), requestId: request.requestId, error };
						return;
					}
					await retryDelay(retry, attempt);
					continue;
				}
				if (first.done !== true) {
					for (const event of assembler.push(first.value)) {
						if (event.type === "response_started") responseId = event.responseId;
						yield event;
					}
				}
				break;
			}

			// 流式阶段：首事件后不再重试（流已开始 → 重试会重复发送已发出的事件；
			// 中断即失败，对齐 LangGraph「控制流/进行中的工作不自动重放」保守面）。
			try {
				while (true) {
					const next = await iterator!.next();
					if (next.done === true) break;
					for (const event of assembler.push(next.value)) {
						if (event.type === "response_started") responseId = event.responseId;
						yield event;
					}
				}
			} catch (err) {
				if (isAgentError(err)) throw err;
				yield { type: "response_failed", responseId: responseId ?? newResponseId(), requestId: request.requestId, error: mapModelError(err, definition.id) };
				return;
			}
			const response = assembler.finish();
			if (response.status === "failed") {
				yield { type: "response_failed", responseId: response.responseId, requestId: request.requestId, error: response.error };
			} else if (response.status === "completed") {
				yield { type: "response_completed", response };
			} else {
				yield { type: "response_incomplete", response };
			}
		},
	};
}

export { fatal, errorMessage };
