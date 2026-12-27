/**
 * runtime/protocol/tools.ts —— Tool Protocol 的执行边界（工具接入机制）。
 *
 * 职责（propmt-9 §7.1）：把已实现的工具（经其 bin.ts 导出的工具工厂产物）接入
 * framework2 Tool Protocol，使 Agent 能以统一协议方式：获取工具定义 → 接收
 * ToolCall → 校验参数 → 调用 bin.ts → 获得协议规定的 ToolResult。
 *
 * 设计要点（§6.3/§8.1/§11.2 复用优先）：
 * - 宿主侧结构类型 ToolEntrypoint 与 vendored pi-agent-core 的 AgentTool 结构
 *   相容（TS 结构化类型）：bin.ts 产物可直接注册，运行时不 import vendor 类型，
 *   vendor 也不依赖 Runtime（§12.4）；
 * - 参数校验复用仓库既有管线（pi-schema compile + coerce + formats），与 vendor
 *   agent-loop 对工具参数的处理完全一致（模型常把数字发成字符串、单值发成数组，
 *   coerce 是原作者的既定设计）；校验失败 → ToolResultFailure(invalid_arguments)
 *   （framework2 契约：参数校验失败属执行层错误，产生 ToolResult）；
 * - 未注册工具名 → 协议层拒绝（不产生 ToolResult，沿用 fw2/MCP 分层，§6.6）；
 * - AgentToolResult → ToolResult 映射保全信息：content 块 1:1、details 经
 *   JsonValue 守卫进 providerExtra（不丢失）、isError → failure、completion 由
 *   注册方提供的 CompletionPolicy 决定（工具特有截断/续取语义留在注册点，
 *   协议核心不做跨工具硬编码，§11.3）；
 * - ToolResult → ToolResultMessage（Message Protocol）转换供会话回传模型。
 *
 * bin.ts 唯一入口约束（§三）：本模块只消费工具工厂的产物对象（name/description/
 * parameters/execute），不接触工具内部文件。
 */

import { compile, type CoercingValidator } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";
import { isJsonValue, type JsonValue } from "../../framework2/foundation/json.ts";
import type { MessageId, ToolCallId } from "../../framework2/foundation/identifier.ts";
import type {
	JsonSchema,
	ToolCall,
	ToolDefinition,
	ToolExecutionUpdate,
	ToolError,
	ToolErrorCode,
	ToolName,
	ToolResult,
	ToolResultCompletion,
	ToolResultContent,
} from "../../framework2/kernel/tool-protocol.ts";
import type { ToolResultMessage } from "../../framework2/kernel/message-protocol.ts";
import type { ToolExecutionHooks, ToolCallGateDecision } from "../../framework2/access/tool-gate.ts";

/** 完整性裁决：由注册方依据工具明细（截断/超时/续取标记）给出（运行时策略词汇）。 */
export interface CompletionDecision {
	readonly completion: ToolResultCompletion;
	readonly moreAvailable?: boolean;
	readonly continuation?: string;
}
import { fatal, recoverable } from "../../shares/errors.ts";
import { newMessageId } from "./adapter.ts";

/* ---------- 宿主侧结构类型（与 vendored AgentTool / AgentToolResult 相容） ---------- */

/** 宿主工具文本内容块（对应 vendored TextContent）。 */
export interface ToolHostTextContent {
	readonly type: "text";
	readonly text: string;
}

/** 宿主工具图片内容块（对应 vendored ImageContent：mimeType/data 命名）。 */
export interface ToolHostImageContent {
	readonly type: "image";
	readonly data: string;
	readonly mimeType: string;
}

/** 工具执行产物（AgentToolResult 的结构最小面；多余字段被结构化类型忽略）。 */
export interface ToolEntrypointResult {
	/** 面向模型的内容块（文本/图片）。 */
	readonly content: readonly (ToolHostTextContent | ToolHostImageContent)[];
	/** 工具结构化明细（UI/日志消费；接入层保全至 providerExtra）。 */
	readonly details?: unknown;
	/** 符合 outputSchema 的结构化输出（当前工具未使用；通道保留）。 */
	readonly structuredContent?: JsonValue;
	/** 工具自声明的失败（不抛异常的失败表达）。 */
	readonly isError?: boolean;
}

/** 工具入口（AgentTool 的结构最小面；bin.ts 工厂产物直接满足）。 */
export interface ToolEntrypoint {
	readonly name: string;
	/** 展示名（映射到 ToolDefinition.title）。 */
	readonly label?: string;
	readonly description: string;
	/** 参数 JSON Schema（映射到 ToolDefinition.inputSchema）。 */
	readonly parameters: unknown;
	/**
	 * 结构化输出的 JSON Schema（对齐 vendor AgentTool.outputSchema；映射到
	 * ToolDefinition.outputSchema）。声明后成功结果的 structuredContent 应符合它。
	 * 当前仓库 26 个工具均未声明——通道保留（Pi 能力对照 B1）。
	 */
	readonly outputSchema?: unknown;
	/**
	 * 重放声明（propmt-10 A4；映射到 ToolDefinition.replay）。缺省未声明——
	 * 恢复编排须按保守语义处理（视为 never）。当前 26 个工具均未声明：通道保留。
	 */
	readonly replay?: "never" | "safe";
	/**
	 * 进度更新回调（propmt-10 A1；execute 第 4 参，对齐 vendor onUpdate）。
	 * 缺省未提供——工具不得假设存在；提供时工具可在执行期间分次上报**部分结果**
	 * （vendor AgentToolResult 形状：content/details，AgentToolUpdateCallback 相容）。
	 * 参数刻意收窄为 unknown 敞口：本机制层不假设上报形状，转换在 executeToolCall
	 * 统一进行（partial → ToolExecutionUpdate）；瞬态观察，最终事实以返回的
	 * ToolEntrypointResult 为准。
	 */
	execute(toolCallId: string, params: Record<string, unknown>, signal?: AbortSignal, onUpdate?: ToolUpdateEmit): Promise<ToolEntrypointResult>;
}

/** 进度更新回调（execute 第 4 参；vendor AgentToolUpdateCallback 的结构相容敞口）。 */
export type ToolUpdateEmit = (partial: unknown) => void;

/** 完整性裁决：由注册方依据工具明细（截断/超时/续读标记）给出。 */
export type CompletionPolicy = (details: unknown) => CompletionDecision;

/** 缺省策略：成功即完整输出。 */
export function alwaysComplete(): CompletionDecision {
	return { completion: "complete" };
}

/** 参数校验器缓存：schema 对象长寿命，随宿主存活（WeakMap 与 vendor 惯例一致）。 */
const VALIDATOR_CACHE = new WeakMap<object, CoercingValidator>();

function getValidator(parameters: unknown): CoercingValidator {
	const key = parameters as object;
	const cached = VALIDATOR_CACHE.get(key);
	if (cached !== undefined) return cached;
	// 与 vendor agent-loop 同一管线：coerce 纠正模型常见的字符串数字/单值数组；
	// 未解析的 $ref 显式拒绝（不静默放宽）。
	const validator = compile(key, { formats, coerce: true, unresolvedRefs: "reject" }) as CoercingValidator;
	VALIDATOR_CACHE.set(key, validator);
	return validator;
}

/** 校验结果（pi-schema ParseResult 的结构化投影，独立于编译期 Schema 泛型）。 */
interface ValidationOk {
	readonly ok: true;
	readonly value: unknown;
}
interface ValidationFailure {
	readonly ok: false;
	readonly errors: readonly { readonly path: string; readonly message: string }[];
}

/** pi-schema 错误路径（JSON Pointer）→ 点分路径：/edits/0/oldText → edits.0.oldText。 */
function formatValidationPath(pointer: string): string {
	if (pointer === "") return "根";
	return pointer
		.slice(1)
		.split("/")
		.map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"))
		.join(".");
}

/* ---------- 注册表 ---------- */

interface ToolRecord {
	readonly entrypoint: ToolEntrypoint;
	readonly completionPolicy: CompletionPolicy;
}

/** framework2 ToolName 文档化规范（kernel/tool-protocol.ts 注释：首字符 [A-Za-z_]，其余 [A-Za-z0-9._-]，总长 1–64）。 */
const TOOL_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9._-]{0,63}$/;

/** 工具注册表：识别 / 定义获取 / 查找 / 协议调用分发（§7.1 统一接入方式）。 */
export class ToolRegistry {
	private readonly tools = new Map<ToolName, ToolRecord>();

	/**
	 * 注册工具入口（bin.ts 工厂产物）。装配期 fail-fast（Pi 能力对照 B3）：
	 * - 入口形态（name/execute）→ TOOL_INVALID_ENTRYPOINT；
	 * - 工具名不符合 framework2 ToolName 文档化规范 → TOOL_INVALID_ENTRYPOINT；
	 * - 参数 Schema 无法编译 → TOOL_SCHEMA_INVALID（pi-schema 试编译，替代原先
	 *   「首次执行才暴露」的延迟失败）；
	 * - 重复工具名 → TOOL_DUPLICATE_NAME。
	 */
	register(entrypoint: ToolEntrypoint, options: { completionPolicy?: CompletionPolicy } = {}): void {
		const name = entrypoint?.name;
		if (typeof name !== "string" || name.length === 0 || typeof entrypoint.execute !== "function") {
			throw fatal("tool", "TOOL_INVALID_ENTRYPOINT", "工具入口不合法（缺少 name 或 execute）。", { path: name });
		}
		if (!TOOL_NAME_PATTERN.test(name)) {
			throw fatal("tool", "TOOL_INVALID_ENTRYPOINT", `工具名不符合规范：${name}（framework2 ToolName：首字符 [A-Za-z_]，其余 [A-Za-z0-9._-]，总长 1–64）。`, {
				path: name,
			});
		}
		if (this.tools.has(name)) {
			throw fatal("tool", "TOOL_DUPLICATE_NAME", `工具名重复注册：${name}。`, { path: name, hint: "同一工具名只能注册一次。" });
		}
		try {
			getValidator(entrypoint.parameters);
		} catch (err) {
			throw fatal("tool", "TOOL_SCHEMA_INVALID", `工具 ${name} 的参数 Schema 无法编译：${String(err)}`, { path: name });
		}
		this.tools.set(name, { entrypoint, completionPolicy: options.completionPolicy ?? alwaysComplete });
	}

	/** 按名查找（未知返回 undefined）。 */
	get(name: ToolName): ToolEntrypoint | undefined {
		return this.tools.get(name)?.entrypoint;
	}

	/** 已注册工具名列表（诊断用）。 */
	names(): readonly ToolName[] {
		return [...this.tools.keys()];
	}

	/** 内部记录访问（执行边界使用；宿主代码请用 get/definitions）。 */
	resolve(name: ToolName): { entrypoint: ToolEntrypoint; completionPolicy: CompletionPolicy } | undefined {
		const record = this.tools.get(name);
		return record === undefined ? undefined : { entrypoint: record.entrypoint, completionPolicy: record.completionPolicy };
	}

	/** 全部工具的协议定义（供 ModelRequest.tools 使用；label → title、outputSchema 透传保全）。 */
	definitions(): ToolDefinition[] {
		return [...this.tools.values()].map(({ entrypoint }) => ({
			name: entrypoint.name,
			...(entrypoint.label !== undefined ? { title: entrypoint.label } : {}),
			description: entrypoint.description,
			inputSchema: entrypoint.parameters as JsonSchema,
			...(entrypoint.outputSchema !== undefined ? { outputSchema: entrypoint.outputSchema as JsonSchema } : {}),
			...(entrypoint.replay !== undefined ? { replay: entrypoint.replay } : {}),
		}));
	}
}

/* ---------- ToolCall 执行 ---------- */

export interface ToolExecutionOptions {
	/** 中止信号（透传给支持取消的工具，如 read/grep/glob/pfetch/task）。 */
	signal?: AbortSignal;
	/**
	 * 工具执行钩子（propmt-10 A3，fw2 Access 契约的运行时承载）：执行前门禁
	 * （beforeToolCall，block 即不执行）与执行后处理（afterToolCall，可替换结果；
	 * 仅「实际执行过」的定案会经过 after——校验失败/门禁阻止/中止占位不触发）。
	 */
	hooks?: ToolExecutionHooks;
	/**
	 * 进度更新观察者（propmt-10 A1）：工具执行期间的瞬态更新经此转发（盖戳
	 * callId/seq 后）；唯一终态 ToolResult 定案后到达的迟到更新被丢弃（对齐
	 * vendor acceptingUpdates 语义）。更新不进入 Message Protocol。
	 */
	onUpdate?: (update: ToolExecutionUpdate) => void;
}

/** 参数校验失败（执行层错误 → ToolResult，框架契约：failure + invalid_arguments）。 */
function invalidArgumentsFailure(callId: ToolCallId, toolName: ToolName, message: string): ToolResult {
	return {
		callId,
		status: "failure",
		completion: "complete",
		content: [{ type: "text", text: message }],
		error: { code: "invalid_arguments", message: `工具 ${toolName} 的参数不合法：${message}` },
	};
}

/**
 * 协议级拒绝的批次占位结果（runtime/protocol/tool-batch.ts 专用）：fw2 规定未知工具
 * 不产生 ToolResult，但批次全总性要求每个调用有落点——由编排层显式转换并标记
 * protocolError，与执行边界语义并存不悖。
 */
export function protocolErrorPlaceholder(call: ToolCall, message: string): ToolResult {
	return {
		callId: typeof call.callId === "string" && call.callId.length > 0 ? call.callId : "",
		status: "failure",
		completion: "complete",
		content: [{ type: "text", text: message }],
		error: { code: "execution_failed", message },
		providerExtra: { protocolError: true },
	};
}

/** 执行失败响应（统一出口；content 携带面向模型的非结构化错误说明）。 */
function failureResult(callId: ToolCallId, code: ToolErrorCode, message: string, details?: JsonValue, providerExtra?: Record<string, JsonValue>): ToolResult {
	return {
		callId,
		status: "failure",
		completion: "complete",
		content: [{ type: "text", text: message }],
		error: { code, message, ...(details !== undefined ? { details } : {}) },
		...(providerExtra !== undefined && Object.keys(providerExtra).length > 0 ? { providerExtra } : {}),
	};
}

/** 错误对象形状读取（鸭子类型；不 import 工具内部错误类，§3.3）。 */
function errorShape(err: unknown): { kind?: unknown; name?: unknown; message: string } {
	if (typeof err === "object" && err !== null) {
		const shape = err as { kind?: unknown; name?: unknown; message?: unknown };
		return {
			...(shape.kind !== undefined ? { kind: shape.kind } : {}),
			...(shape.name !== undefined ? { name: shape.name } : {}),
			message: typeof shape.message === "string" && shape.message.length > 0 ? shape.message : String(err),
		};
	}
	return { message: String(err) };
}

/** 工具内部错误 → 协议错误码（约定：invalid-params 类 kind → invalid_arguments）。 */
function classifyToolError(err: unknown): { code: ToolErrorCode; details?: JsonValue } {
	const shape = errorShape(err);
	const details: Record<string, JsonValue> = {};
	if (typeof shape.kind === "string") details["toolErrorKind"] = shape.kind;
	if (typeof shape.name === "string" && shape.name !== "Error") details["errorName"] = shape.name;
	if (/abort/i.test(shape.message) || shape.name === "AbortError") details["aborted"] = true;
	let code: ToolErrorCode = "execution_failed";
	if (shape.kind === "invalid-params") code = "invalid_arguments";
	else if (!(err instanceof Error)) code = "internal_error"; // 非 Error 抛出（字符串等）：工具内部异常
	return { code, ...(Object.keys(details).length > 0 ? { details: details as JsonValue } : {}) };
}

/** 宿主内容块 → 协议内容块（text 1:1；image mimeType → mediaType 命名映射）。 */
function toProtocolContent(blocks: ToolEntrypointResult["content"]): readonly ToolResultContent[] {
	const mapped: ToolResultContent[] = [];
	for (const block of blocks ?? []) {
		if (block.type === "text") mapped.push({ type: "text", text: block.text });
		else if (block.type === "image") mapped.push({ type: "image", mediaType: block.mimeType, data: block.data });
	}
	return mapped;
}

/** 工具明细 → providerExtra 值（JsonValue 守卫；含 undefined 键时 JSON 往返剥除后重试；最终降级字符串保全）。 */
function detailsToExtra(details: unknown): JsonValue {
	if (details === undefined) return null;
	if (isJsonValue(details)) return details;
	try {
		const round = JSON.parse(JSON.stringify(details)) as unknown;
		if (isJsonValue(round)) return round;
	} catch {
		// BigInt 等不可序列化值：落入字符串降级
	}
	return String(details);
}

/**
 * 协议级工具调用：ToolCall → ToolResult。
 *
 * - 未注册工具：抛 AgentError（协议层拒绝，不产生 ToolResult——fw2/MCP 分层）；
 * - 参数校验失败：ToolResultFailure(invalid_arguments)，message 含逐字段路径；
 * - 工具执行成功：ToolResultSuccess（completion 由注册方策略裁决）；
 * - 工具抛错 / isError 自声明：ToolResultFailure（绝不伪装成成功；isError 路径的
 *   details 经 providerExtra 保全——vendor「details kept」语义的 fw2 承载）；
 * - 全部执行路径在 providerExtra.durationMs 记录耗时（对齐 vendor
 *   AgentToolCallOutcome.durationMs；校验阶段失败不计时——工具未运行）；
 * - 执行前门禁（hooks.beforeToolCall，block → 不执行、直接失败结果）与执行后
 *   处理（hooks.afterToolCall，可替换结果）——A3 治理通道，见 ToolExecutionOptions；
 * - 进度更新通道（execute 第 4 参 onUpdate）：执行边界统一盖戳 callId/seq 并转发
 *   给观察者；终态定案后关闭，迟到更新丢弃（A1，对齐 vendor acceptingUpdates）。
 */
export async function executeToolCall(registry: ToolRegistry, call: ToolCall, options: ToolExecutionOptions = {}): Promise<ToolResult> {
	const record = registry.resolve(call.name);
	if (record === undefined) {
		throw recoverable("tool", "TOOL_UNKNOWN_TOOL", `未注册的工具：${call.name}（已注册：${registry.names().join(", ") || "无"}）。`, {
			hint: "检查工具调用名是否正确，或确认工具已在注册表装配。",
		});
	}
	if (typeof call.callId !== "string" || call.callId.length === 0) {
		throw fatal("tool", "TOOL_CALL_ID_MISSING", `工具 ${call.name} 的调用缺少 callId（关联标识必填）。`);
	}

	// 1) 参数校验（coerce 管线；失败 → invalid_arguments 的 ToolResult）
	let params: Record<string, unknown>;
	try {
		const parsed: ValidationOk | ValidationFailure = getValidator(record.entrypoint.parameters).parse(call.arguments);
		if (!parsed.ok) {
			const issues = parsed.errors;
			const lines = issues.map((e) => `  - ${formatValidationPath(e.path)}: ${e.message}`).join("\n");
			return invalidArgumentsFailure(call.callId, call.name, `校验失败：\n${lines}\n收到参数：${JSON.stringify(call.arguments)}`);
		}
		params = parsed.value as Record<string, unknown>;
	} catch (err) {
		// schema 本身不可编译（工具装配缺陷）——阻断错误，不伪装成执行结果
		throw fatal("tool", "TOOL_SCHEMA_INVALID", `工具 ${call.name} 的参数 Schema 无法编译：${String(err)}`, { path: call.name });
	}

	// 2) 执行前门禁（A3）：block → 不执行、不计时，直接失败结果（OpenAI guardrail /
	//    Pi beforeToolCall 生命周期；钩子异常按契约视为阻止，避免失控放行）
	if (options.hooks?.beforeToolCall !== undefined) {
		const definition: ToolDefinition = {
			name: record.entrypoint.name,
			...(record.entrypoint.label !== undefined ? { title: record.entrypoint.label } : {}),
			description: record.entrypoint.description,
			inputSchema: record.entrypoint.parameters as JsonSchema,
			...(record.entrypoint.outputSchema !== undefined ? { outputSchema: record.entrypoint.outputSchema as JsonSchema } : {}),
			...(record.entrypoint.replay !== undefined ? { replay: record.entrypoint.replay } : {}),
		};
		let gate: ToolCallGateDecision;
		try {
			gate = (await options.hooks.beforeToolCall(call, definition)) ?? { action: "allow" };
		} catch (err) {
			gate = { action: "block", reason: `门禁钩子异常，按契约默认阻止：${String(err)}` };
		}
		if (gate.action === "block") {
			return failureResult(call.callId, "execution_failed", gate.reason ?? `工具 ${call.name} 的调用被门禁阻止。`, undefined, { blocked: true });
		}
	}

	// 3) 执行 bin.ts 产物（计时对齐 vendor AgentToolCallOutcome.durationMs——工具未运行时缺省）
	//    进度更新发射器（A1）：盖戳 callId/seq 转发；空更新忽略；终态定案后关闭。
	const forwardUpdate = options.onUpdate;
	let updateSeq = 0;
	let updatesOpen = forwardUpdate !== undefined;
	const onUpdate: ToolUpdateEmit | undefined =
		forwardUpdate === undefined
			? undefined
			: (partial: unknown) => {
					if (!updatesOpen) return; // 迟到更新：终态已定案，丢弃（vendor acceptingUpdates 语义）
					const update = partialToUpdate(partial);
					if (update === undefined) return; // 空更新（无可观察内容）
					updateSeq += 1;
					forwardUpdate({ callId: call.callId, seq: updateSeq, ...update });
				};
	const startedAt = performance.now();
	let result: ToolEntrypointResult;
	try {
		result = await record.entrypoint.execute(call.callId, params, options.signal, onUpdate);
	} catch (err) {
		updatesOpen = false;
		const durationMs = Math.round(performance.now() - startedAt);
		const { code, details } = classifyToolError(err);
		const shape = errorShape(err);
		return applyAfterHook(options.hooks, call, failureResult(call.callId, code, shape.message, details, { durationMs }));
	}
	updatesOpen = false;
	const durationMs = Math.round(performance.now() - startedAt);

	// 3) 结果映射（isError 自声明 → failure；其余 → success + completion 策略）
	// 失败路径同样保全 details（对齐 vendor 语义「details kept for the UI and programmatic
	// callers」，经 fw2 ToolResultFailure.providerExtra 承载；structuredContent 仍不进入
	// 失败结果——fw2/MCP 规则更严：failure MUST NOT 含 structured）。
	const content = toProtocolContent(result.content);
	const detailsExtra = detailsToExtra(result.details);
	if (result.isError === true) {
		return applyAfterHook(options.hooks, call, failureResult(
			call.callId,
			"execution_failed",
			content.map((c) => (c.type === "text" ? c.text : "[图片内容]")).join("\n") || "工具报告执行失败。",
			undefined,
				{ details: detailsExtra, durationMs },
			),
		);
	}
	const decision: CompletionDecision = record.completionPolicy(result.details);
	const completion: ToolResultCompletion = decision.completion;
	const extra: Record<string, JsonValue> = { details: detailsExtra, durationMs };
	return applyAfterHook(options.hooks, call, {
		callId: call.callId,
		status: "success",
		completion,
		content,
		...(result.structuredContent !== undefined ? { structured: result.structuredContent } : {}),
		...(completion === "partial" && decision.moreAvailable !== undefined ? { moreAvailable: decision.moreAvailable } : {}),
		...(completion === "partial" && decision.moreAvailable === true && decision.continuation !== undefined ? { continuation: decision.continuation } : {}),
		providerExtra: extra,
	});
}

/** vendor 部分结果 → fw2 ToolExecutionUpdate 主体（防御式收窄；非对象/空载荷 → undefined）。 */
function partialToUpdate(partial: unknown): Omit<ToolExecutionUpdate, "callId" | "seq"> | undefined {
	if (typeof partial !== "object" || partial === null) return undefined;
	const shape = partial as { content?: unknown; details?: unknown };
	const content = partialToProtocolContent(shape.content);
	const details = "details" in shape && shape.details !== undefined ? detailsToExtra(shape.details) : undefined;
	if (content.length === 0 && details === undefined) return undefined;
	return {
		...(content.length > 0 ? { content } : {}),
		...(details !== undefined ? { providerExtra: { details } } : {}),
	};
}

/** 未知载荷 → 协议内容块（只接受 text/image 形状，其余跳过——瞬态观察不容错失败）。 */
function partialToProtocolContent(raw: unknown): readonly ToolResultContent[] {
	if (!Array.isArray(raw)) return [];
	const mapped: ToolResultContent[] = [];
	for (const block of raw) {
		if (typeof block !== "object" || block === null) continue;
		const b = block as { type?: unknown; text?: unknown; mimeType?: unknown; data?: unknown };
		if (b.type === "text" && typeof b.text === "string") mapped.push({ type: "text", text: b.text });
		else if (b.type === "image" && typeof b.mimeType === "string" && typeof b.data === "string") mapped.push({ type: "image", mediaType: b.mimeType, data: b.data });
	}
	return mapped;
}

/** 执行后钩子（A3）：仅「实际执行过」的定案会经过；替换为浅替换（缺省保持原结果）；
 * 钩子异常按契约忽略并保留原结果——钩子缺陷不得吞掉工具的既成事实。 */
async function applyAfterHook(hooks: ToolExecutionHooks | undefined, call: ToolCall, result: ToolResult): Promise<ToolResult> {
	if (hooks?.afterToolCall === undefined) return result;
	try {
		return (await hooks.afterToolCall(call, result)) ?? result;
	} catch {
		return result;
	}
}

/* ---------- ToolResult → Message Protocol ---------- */

/** 协议内容块 → 消息内容块（image：mediaType/data → source{kind:base64}）。 */
function toMessageContent(blocks: readonly ToolResultContent[]): ToolResultMessage["content"] {
	return blocks.map((block) =>
		block.type === "text" ? { type: "text", text: block.text } : { type: "image", source: { kind: "base64", mediaType: block.mediaType, data: block.data } },
	);
}

/**
 * ToolResult → ToolResultMessage（Message Protocol）：工具结果回传模型的消息形态。
 * 调用标识经 toolCallId 关联（fw2 §8.3）；失败 → isError: true（不伪装成功）；
 * structured 仅成功路径透传。
 */
export function toolResultToMessage(result: ToolResult, options: { id?: MessageId; toolName?: ToolName } = {}): ToolResultMessage {
	const content = toMessageContent(result.content);
	const base = {
		id: options.id ?? newMessageId(),
		role: "tool" as const,
		toolCallId: result.callId,
		...(options.toolName !== undefined ? { toolName: options.toolName } : {}),
		content,
		isError: result.status === "failure",
		...(result.status === "success" && result.structured !== undefined ? { structured: result.structured } : {}),
	};
	return Object.freeze(base) as ToolResultMessage;
}

/** 类型复导出（本模块公共面引用）。 */
export type { ToolError };
