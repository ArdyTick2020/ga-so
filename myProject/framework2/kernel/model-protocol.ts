/**
 * Kernel —— Model Protocol（模型协议）：与不同 LLM Provider / 模型实现交互的稳定抽象。
 *
 * 职责边界（规格 §2.2 / §7）：
 * - 定义统一的模型交互契约（请求/响应/流式事件/用量/终止原因/错误），同时通过
 *   能力声明与 providerExtra 保留 Provider 特有能力（§6.1 统一而非同一；§10 不抹平差异）；
 * - 四级区分（§7）：Provider 级能力 / 模型级能力（ModelCapabilities）/ 请求级配置
 *   （ModelRequest）/ 响应级信息（ModelResponse）；
 * - 不实现任何具体 Provider（OpenAI / Anthropic / Gemini / DeepSeek 均只出现在
 *   研究文档与映射表中）；适配器把本协议映射到各 Provider 请求/响应格式（IR 分层，
 *   §5.3），映射规则与语义差异见 docs/model-protocol.md。
 *
 * 硬件设计思想的映射（§5，研究见 docs/research.md §6）：
 * - 能力发现 ≈ CPUID 特性位：能力显式声明、按位可查，禁止"假定都有"；
 * - 统一内部表示 ≈ 编译器 IR：内部契约与 Provider 前后端格式解耦；
 * - 字段规格 ≈ 确定性接口设计：每个重要字段显式定义含义/缺省/无效行为；
 * - 终止原因 ≈ 状态寄存器，用量 ≈ 性能计数器：响应层的机器可读事实。
 *
 * 研究依据：OpenAI Responses API / Chat Completions API、Anthropic Messages API、
 * Gemini GenerateContent API、DeepSeek（Chat Completions 兼容 + reasoning_content）——
 * 逐条对照见 docs/research.md §3 与 docs/model-protocol.md。
 */

import type { JsonObject, JsonValue } from "../foundation/json.ts";
import type { RequestId, ResponseId, ToolCallId } from "../foundation/identifier.ts";
import type { ProviderExtra, ToolDefinition, ToolName } from "./tool-protocol.ts";
import type { Conversation, Message } from "./message-protocol.ts";

/** 模型引用：Provider 标识 + 该 Provider 命名空间内的模型 id。 */
export interface ModelRef {
	readonly provider: string;
	readonly id: string;
}

/**
 * 模型级能力声明（CPUID 式显式特性位；§7：不假设所有模型支持相同特性）。
 * 布尔字段必填——不支持的能力必须显式声明为 false，禁止"缺省即支持"的歧义；
 * 数值字段可选——未知就省略，禁止虚构（确定性接口设计，§5.7）。
 */
export interface ModelCapabilities {
	/** 上下文窗口上限（输入+输出的总 token 上限）；未知时省略。 */
	readonly contextWindowTokens?: number;
	/** 单次响应最大输出 token；未知时省略。 */
	readonly maxOutputTokens?: number;
	/** 是否支持工具调用（请求携带 tools 的前置条件——语义规则见文档）。 */
	readonly supportsToolCalling: boolean;
	/** 是否支持流式响应。 */
	readonly supportsStreaming: boolean;
	/** 是否支持 Schema 约束的结构化输出（请求 structuredOutput 的前置条件）。 */
	readonly supportsStructuredOutput: boolean;
	/** 是否支持图片输入（Message 中 ImagePart 的前置条件）。 */
	readonly supportsImageInput: boolean;
	/** 是否支持推理力度控制（请求 reasoningEffort 的前置条件）。 */
	readonly supportsReasoningControl?: boolean;
	/** 推理文本的呈现方式：none 不产生 / inline 混在 content / separate 独立字段。 */
	readonly reasoningOutput?: "none" | "inline" | "separate";
}

/** 模型描述：Provider 内的模型身份与能力清单（能力发现入口）。 */
export interface ModelDescriptor extends ModelRef {
	readonly displayName?: string;
	readonly capabilities: ModelCapabilities;
	readonly providerExtra?: ProviderExtra;
}

/** 生成参数：跨 Provider 研究核实的公共集合；其余参数走 providerExtra（§6.1/§10）。 */
export interface GenerationParams {
	/** 采样温度。统一域 [0, 2]（OpenAI/DeepSeek 原生域；Anthropic 域为 [0,1]，
	 *  适配器负责区间映射——映射规则属适配器职责，见 docs/model-protocol.md §5）。 */
	readonly temperature?: number;
	/** 核采样概率质量。统一域 (0, 1]。 */
	readonly topP?: number;
	/** 本请求允许的最大输出 token，≥1。 */
	readonly maxOutputTokens?: number;
	/** 停止序列（OpenAI stop ≤4 条 / Anthropic stop_sequences ≤4 条——上限入文档）。 */
	readonly stopSequences?: readonly string[];
}

/** 工具选择策略（OpenAI tool_choice / Anthropic tool_choice / Gemini tool_config 的公共交集）。 */
export type ToolChoice = "auto" | "none" | "required" | { readonly name: ToolName };

/**
 * 统一终止原因（研究：三家 Provider 的 finish/stop 原因归一；
 * 逐 Provider 映射表见 docs/model-protocol.md §6，未列原因一律映射 other 并经
 * providerExtra 保留原始值——归一不丢信息）。
 * - stop：自然结束或命中停止序列（OpenAI stop / Anthropic end_turn,stop_sequence / Gemini STOP）；
 * - max_output_tokens：达到输出上限（length / max_tokens / MAX_TOKENS）；
 * - tool_call：模型请求工具调用（tool_calls / tool_use / Gemini functionCall 输出）；
 * - content_filter：内容被安全策略拦截（content_filter / refusal,sensitive /
 *   SAFETY,RECITATION,BLOCKLIST,PROHIBITED_CONTENT,SPII,IMAGE_SAFETY）；
 * - continued：Provider 侧发出的"可续传"信号（Gemini CONTINUATION+continuationToken /
 *   Anthropic pause_turn,compaction）——续传方式经 providerExtra 保留；
 * - interrupted：流被切断/取消等未完成且无 Provider 续传通道（Responses status
 *   cancelled/incomplete；流中断）；
 * - other：研究映射表之外的原因（原始值必须经 providerExtra 保留）。
 */
export type FinishReason =
	| "stop"
	| "max_output_tokens"
	| "tool_call"
	| "content_filter"
	| "continued"
	| "interrupted"
	| "other";

/** 模型响应状态（研究先例：OpenAI Responses status completed|failed|cancelled|incomplete → 统一三种）。 */
export type ModelResponseStatus = "completed" | "incomplete" | "failed";

/** 统一 token 用量（性能计数器语义）。 */
export interface TokenUsage {
	/** Provider 报告的输入侧总 token（注意：各 Provider 对缓存 token 的归属口径不同，
	 *  见 docs/model-protocol.md §7——本协议如实转发 Provider 口径，不做二次推算）。 */
	readonly inputTokens: number;
	/** Provider 报告的输出侧总 token（含推理 token，若该 Provider 将其计入输出）。 */
	readonly outputTokens: number;
	/** 推理 token（OpenAI completion_tokens_details.reasoning_tokens / Gemini thoughtsTokenCount）。 */
	readonly reasoningTokens?: number;
	/** 缓存命中读取的 token（OpenAI prompt_tokens_details.cached_tokens / Anthropic cache_read_input_tokens）。 */
	readonly cacheReadTokens?: number;
	/** 写入缓存的 token（OpenAI cache_write_tokens / Anthropic cache_creation_input_tokens）。 */
	readonly cacheWriteTokens?: number;
}

/** 模型层错误码（研究：HTTP 语义 + 各家错误分类的公共交集；细分归 details/providerExtra）。 */
export type ModelErrorCode =
	| "authentication"
	| "quota"
	| "rate_limit"
	| "invalid_request"
	| "unsupported_capability"
	| "provider_error"
	| "network"
	| "aborted";

export interface ModelError {
	readonly code: ModelErrorCode;
	/** 面向人的错误说明（错误是否可重试等治理判断属未来编排层，不在本协议）。 */
	readonly message: string;
	/** 结构化细节（HTTP 状态、Provider 错误对象等）。 */
	readonly details?: JsonValue;
	readonly providerExtra?: ProviderExtra;
}

/**
 * 模型请求重试策略（propmt-10 A7；请求级声明，由传输层执行）。
 *
 * 层级归属论证（规格 §5）：策略是**模型请求的执行词汇**——与 generation/toolChoice
 * 同类的请求级配置（vendor 先例：pi-ai 把 maxRetries/maxRetryDelayMs 放在请求选项，
 * types.ts:210）；语义是传输层职责（运行时执行），契约在此仅声明形状。
 *
 * 设计依据（规格 §3 行业研究）：
 * - LangGraph RetryPolicy：maxAttempts / initialInterval / backoffFactor / maxInterval /
 *   jitter / retryOn 谓词；opt-in（无策略不重试）；控制流错误永不重试；
 * - pi-ai provider-retry：HTTP 状态分类（408/409/429/5xx 可重试，4xx 编程错误不重试）、
 *   x-should-retry 头、abort signal 停止重试循环；
 * - OpenAI/Anthropic SDK：客户端级 maxRetries 缺省 2。
 *
 * 与既有 task/plan retry 机制的关系：任务级重试（task schedule/plan policy）是宿主编排
 * 机制，作用于工作流单元；本策略只作用于**单次模型请求的传输尝试**，不重复、不替代。
 */
export interface ModelRetryPolicy {
	/** 总尝试次数上限（含首次）；缺省 1 = 不重试（opt-in，LangGraph 语义）。 */
	readonly maxAttempts?: number;
	/** 首次重试前等待毫秒；缺省 500。 */
	readonly initialDelayMs?: number;
	/** 指数退避因子；缺省 2（下一次等待 = 上次 × 因子，封顶 maxDelayMs）。 */
	readonly backoffFactor?: number;
	/** 单次等待上限毫秒；缺省 30_000。 */
	readonly maxDelayMs?: number;
	/** 抖动：等待时间在 [0, 计算值] 内随机；缺省 false（确定性优先）。 */
	readonly jitter?: boolean;
	/**
	 * 可重试错误谓词（收到 ModelError 返回 true 才重试）；缺省 = 传输瞬时故障分类：
	 * rate_limit / provider_error / network 可重试；invalid_request 仅当 HTTP 408/409
	 * 可重试（pi-ai 语义）；authentication / quota / unsupported_capability / aborted
	 * 永不重试（编程/凭据/配额/取消类——LangGraph「控制流永不重试」同构）。
	 */
	readonly retryOn?: (error: ModelError) => boolean;
}

/**
 * 模型请求（请求级配置；§7）。
 * - input：完整会话输入（Message Protocol 统一表示；系统指令以 system/developer
 *   消息进入 input——不设独立 instructions 字段，避免同一事实两个来源（§6.5 正交性；
 *   Provider 侧的系统指令位置差异由适配器落位）；
 * - tools：可用工具定义（Tool Protocol）；仅当模型 supportsToolCalling 时携带
 *   （语义规则，跨协议测试覆盖）；
 * - toolChoice：工具选择策略；缺省行为与 Provider 缺省一致（auto）；
 * - structuredOutput：Schema 约束的结构化输出；仅当 supportsStructuredOutput 时携带；
 * - reasoningEffort：推理力度（OpenAI minimal|low|medium|high 与 DeepSeek low|high|max
 *   的公共交集；DeepSeek max 的映射归适配器）；
 * - stream：是否流式；省略 = false（确定性缺省）。流式响应的事件表示见 ModelStreamEvent。
 * - providerExtra：Provider 特定请求参数（如 DeepSeek thinking 开关、OpenAI seed）。
 */
export interface ModelRequest {
	readonly requestId: RequestId;
	readonly model: ModelRef;
	readonly input: Conversation;
	readonly tools?: readonly ToolDefinition[];
	readonly toolChoice?: ToolChoice;
	readonly generation?: GenerationParams;
	readonly structuredOutput?: JsonObject;
	readonly reasoningEffort?: "minimal" | "low" | "medium" | "high";
	readonly stream?: boolean;
	/** 传输重试策略；缺省不重试（opt-in）。语义见 ModelRetryPolicy。 */
	readonly retry?: ModelRetryPolicy;
	readonly providerExtra?: ProviderExtra;
}

/**
 * 模型响应（判别联合，按 status 判别；把"失败 ⇒ error 必填"编码为编译期不变量）。
 * - output：助手输出消息数组（Message Protocol 表示；通常一条，保留数组以承载
 *   Provider 拆分多输出项的情形——研究：OpenAI Responses output items）；
 * - usage：仅 completed / incomplete 且 Provider 提供时存在（研究：流式 usage
 *   只在终态事件出现，不累计 delta）；
 * - structuredOutput：请求声明 structuredOutput 且解析成功时的结构化结果；
 *   解析失败时结果以文本形式留在 output，原始载荷经 providerExtra 保留；
 * - providerExtra：响应层 Provider 特有信息（logprobs、annotations、candidates、
 *   finishMessage、continuationToken 等）——归一不丢信息（§6.1/§8.5）。
 */
export type ModelResponse = ModelResponseFinished | ModelResponseFailed;

/** completed（正常完成）或 incomplete（未走完即停止，原因在 finishReason）。 */
export interface ModelResponseFinished {
	readonly responseId: ResponseId;
	/** 关联的请求标识（若请求携带 requestId，响应回显以建立关联）。 */
	readonly requestId?: RequestId;
	readonly status: "completed" | "incomplete";
	readonly finishReason: FinishReason;
	readonly output: readonly Message[];
	readonly usage?: TokenUsage;
	readonly structuredOutput?: JsonValue;
	readonly providerExtra?: ProviderExtra;
}

/** failed（请求失败；error 必填）。 */
export interface ModelResponseFailed {
	readonly responseId: ResponseId;
	readonly requestId?: RequestId;
	readonly status: "failed";
	/** 失败时 finishReason 恒为 "other"——失败原因由 error 表达，两者不得混用（§6.5）。 */
	readonly finishReason: "other";
	/** 已产生的部分输出（若失败前有可见输出）。 */
	readonly output?: readonly Message[];
	readonly error: ModelError;
	readonly providerExtra?: ProviderExtra;
}

/**
 * 模型流式事件（判别联合，按 type 判别；§8.4：与完整消息明确区分）。
 *
 * 研究依据：OpenAI Responses 语义事件（response.created / output_item.added /
 * *.delta / *.done / response.completed，usage 只在 completed）；Anthropic
 * message_start / content_block_start|delta|stop / message_delta|stop（工具参数为
 * 部分 JSON 字符串增量，content_block_stop 才可安全解析）；Gemini 分块流（末块带
 * finishReason/usageMetadata）。
 *
 * 归一词汇表（RISC 式最小正交集合，§5.1）：
 * - 生命周期：response_started → output_started* → 终态三选一；
 * - 增量：text_delta / reasoning_delta / tool_call_arguments_delta（原始 JSON 文本切片，
 *   完成前不可解析）；解析点：tool_call_arguments_done（对齐 Anthropic
 *   content_block_stop 与 OpenAI arguments.done 的语义）；
 * - 终态：response_completed / response_incomplete 携带完整 ModelResponse（含权威
 *   output 与 usage——研究：不信任 delta 拼装，终态为准）；response_failed 携带 error。
 * 事件顺序即流位置（不设序号字段——§6.5；研究：OpenAI sequence_number 与
 * Anthropic content index 均为其流协议的传输细节，归一层由流顺序表达）。
 */
export type ModelStreamEvent =
	| { readonly type: "response_started"; readonly responseId: ResponseId; readonly requestId?: RequestId }
	| {
			readonly type: "output_started";
			readonly responseId: ResponseId;
			/** 输出项序号（响应内的稳定下标，从 0 起；关联后续 delta）。 */
			readonly outputIndex: number;
			readonly kind: "message" | "reasoning" | "tool_call";
	  }
	| { readonly type: "text_delta"; readonly responseId: ResponseId; readonly outputIndex: number; readonly delta: string }
	| { readonly type: "reasoning_delta"; readonly responseId: ResponseId; readonly outputIndex: number; readonly delta: string }
	| {
			readonly type: "tool_call_started";
			readonly responseId: ResponseId;
			readonly outputIndex: number;
			readonly callId: ToolCallId;
			readonly name: ToolName;
	  }
	| {
			readonly type: "tool_call_arguments_delta";
			readonly responseId: ResponseId;
			readonly outputIndex: number;
			readonly callId: ToolCallId;
			/** 工具参数的原始 JSON 文本切片（完成前不可解析——研究：Anthropic input_json_delta）。 */
			readonly delta: string;
	  }
	| {
			readonly type: "tool_call_arguments_done";
			readonly responseId: ResponseId;
			readonly outputIndex: number;
			readonly callId: ToolCallId;
			/** 解析完成的参数对象（唯一可信的参数事实源）。 */
			readonly arguments: JsonObject;
	  }
	| { readonly type: "response_completed"; readonly response: ModelResponse }
	| { readonly type: "response_incomplete"; readonly response: ModelResponse }
	| { readonly type: "response_failed"; readonly responseId: ResponseId; readonly requestId?: RequestId; readonly error: ModelError };