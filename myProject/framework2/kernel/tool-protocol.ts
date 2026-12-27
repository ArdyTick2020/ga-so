/**
 * Kernel —— Tool Protocol（工具协议）：工具如何被描述、被调用，以及执行结果如何表示。
 *
 * 职责边界（规格 §2.2 / §9）：
 * - 定义 Agent 内部工具契约，独立于任何具体工具实现与外部集成标准；
 * - MCP 等外部工具生态通过适配器映射到本协议（§9.4），本协议不依赖 MCP；
 * - 模型供应商的 function-calling 语法差异（OpenAI tool_calls / Anthropic tool_use /
 *   Gemini functionCall）由 Model 层适配器归一到 ToolCall，映射规则见 docs/tool-protocol.md。
 *
 * 语义分层（§6.6 显式语义 / §9.3 结果语义）：
 *   结构合法（Schema 校验）≠ 操作有效 ≠ 执行成功 ≠ 任务完成。
 *   ToolResult 只报告"执行层"发生了什么；任务级判定属编排层（未来职责，不在本协议）。
 *
 * 研究依据：OpenAI Function Calling / Structured Outputs、Anthropic Tool Use、
 * Gemini Function Calling、MCP Tool Specification（2025-06-18 / 2026-07-28）、
 * JSON Schema Draft 2020-12——逐条对照见 docs/research.md §4 与 docs/tool-protocol.md。
 */

import type { JsonObject, JsonValue } from "../foundation/json.ts";
import type { ToolCallId } from "../foundation/identifier.ts";

/**
 * 工具名。跨 Provider 安全交集（research §4.3）：
 * 首字符 [A-Za-z_]，其余 [A-Za-z0-9._-]，总长 1–64。
 * （OpenAI：[a-zA-Z0-9_-]{1,64}；Gemini：^[A-Za-z_][A-Za-z0-9_.-]{0,63}$；
 * MCP：1–128 且字符集 [A-Za-z0-9._-]。取三者交集，点号仅 Gemini 允许、
 * 保留以支持 MCP 聚合场景的服务器限定名。）
 */
export type ToolName = string;

/**
 * 工具参数 Schema：JSON Schema Draft 2020-12 的结构化子集。
 *
 * 本类型对协议实际依赖的关键字给出显式结构（§6.3 强约束结构），其余 2020-12
 * 关键字经索引签名透传，不丢弃。根节点约束：`type: "object"`（MCP 规定 inputSchema
 * MUST 为 object 且非 null；OpenAI parameters / Gemini parameters 同为对象 Schema）。
 */
export interface JsonSchema {
	readonly [key: string]: JsonSchemaValue | undefined;
	/** 值类型。工具参数 Schema 根节点应为 "object"。允许类型数组（JSON Schema type union，如 ["string","array"]）。 */
	readonly type?: "string" | "number" | "boolean" | "object" | "array" | "null" | readonly ("string" | "number" | "boolean" | "object" | "array" | "null")[];
	/** 对象属性名到各自的 Schema。 */
	readonly properties?: Readonly<Record<string, JsonSchema>>;
	/** 必填属性名列表（OpenAI Function Calling / MCP 均以 required 表达必填参数）。 */
	readonly required?: readonly string[];
	/** 数组元素 Schema。 */
	readonly items?: JsonSchema;
	/** 枚举约束（受约束取值优先于自然语言描述，§6.2/§6.3）。 */
	readonly enum?: readonly JsonValue[];
	/** 常量约束。 */
	readonly const?: JsonValue;
	/** 是否允许未声明属性：false 收紧约束；true/缺省放宽。 */
	readonly additionalProperties?: boolean | JsonSchema;
	/** 组合约束（Draft 2020-12）。 */
	readonly anyOf?: readonly JsonSchema[];
	readonly oneOf?: readonly JsonSchema[];
	readonly allOf?: readonly JsonSchema[];
	/** 描述（面向模型的结构化说明，优先于把同一信息写进工具描述文本）。 */
	readonly description?: string;
	/** 缺省值：模型省略该参数时的取值（§6.2 由程序确定的值不要求模型重复生成）。 */
	readonly default?: JsonValue;
	/** 数值边界与长度约束（有限、含端点；单位为"1"，无缩放）。 */
	readonly minimum?: number;
	readonly maximum?: number;
	readonly minLength?: number;
	readonly maxLength?: number;
	readonly minItems?: number;
	readonly maxItems?: number;
	/** 复用定义（Draft 2020-12 $defs / $ref）。 */
	readonly $defs?: Readonly<Record<string, JsonSchema>>;
	readonly $ref?: string;
}

/** JsonSchema 字段允许的取值：JSON 值、嵌套 Schema 或 Schema 数组（anyOf/oneOf/allOf）。 */
export type JsonSchemaValue = JsonValue | JsonSchema | readonly JsonSchema[];

/** Provider 透传扩展的统一形态：以 Provider 标识为键的原始载荷片段（§8.5 / §10）。 */
export type ProviderExtra = Readonly<Record<string, JsonValue>>;

/**
 * 工具定义：供模型理解"何时用、怎么用"的结构化描述（§9.1）。
 *
 * 字段语义（缺省行为与约束均为显式定义，§5.7 / §5.5 ABI 稳定性）：
 * - name：必填。匹配 ToolName 约束；调用时经 name 关联本定义。
 * - title：可选。面向人显示的名称（MCP title），不参与模型调用。
 * - description：必填。模型选择工具的依据（Anthropic 强烈建议、OpenAI 实践必备；
 *   MCP 虽标 optional，本协议收紧为必填——用结构保证质量而非靠约定）。
 * - inputSchema：必填。根节点 type 为 "object"；无参数工具使用
 *   `{ type: "object", additionalProperties: false }`（MCP 推荐写法，只接受空对象）。
 * - outputSchema：可选。声明结构化输出的形态（MCP outputSchema；语义对应
 *   OpenAI Structured Outputs / Gemini response Schema）；存在时 ToolResult.structured
 *   应当符合它（校验属适配器职责，协议只定义契约）。
 * - providerExtra：可选。Provider 特定扩展（如 OpenAI 的 strict 标志）经此保留，
 *   不进入公共契约。
 */
export interface ToolDefinition {
	readonly name: ToolName;
	readonly title?: string;
	readonly description: string;
	readonly inputSchema: JsonSchema;
	readonly outputSchema?: JsonSchema;
	/**
	 * 重放策略（propmt-10 A4；Pi AgentTool.replay 对应物）：
	 * - "safe"：效果幂等（或可安全重放）——恢复编排可在「意图已持久化、结果未知」
	 *   的中断场景自动重放本工具；
	 * - "never"：绝不自动重放（外部副作用不可撤回等）；
	 * - 缺省：未声明（恢复编排必须保守处理，视为 never）。
	 * 语义依据：LangGraph「重试/恢复 = at-least-once，副作用幂等性由应用保证」；
	 * 声明本身不改变执行行为——消费方是恢复/编排层（未来职责）。
	 */
	readonly replay?: "never" | "safe";
	readonly providerExtra?: ProviderExtra;
}

/**
 * 工具调用：模型发起的一次具体调用请求（§9.2）。
 *
 * - callId：必填。本次调用的关联标识；ToolResult.callId 必须与之相等（8.3 关联规则）。
 *   一次助手输出可包含多个 ToolCall（并行工具调用；OpenAI/Anthropic 均支持），
 *   每个 ToolCall 有独立 callId。
 * - name：必填。目标工具名。结构合法不代表语义有效——未注册的工具名同样能构造
 *   出合法的 ToolCall（§6.6）；该情况的拒绝属适配器/执行边界职责，不产生 ToolResult
 *   （MCP 将"未知工具"归入协议错误而非执行错误，本协议沿用该分层）。
 * - arguments：必填。已解析的 JSON 对象（研究：Anthropic tool_use.input 与
 *   Gemini functionCall.args 本就是对象；OpenAI 为 JSON 字符串——解析归适配器）。
 *   形态合法不代表符合 inputSchema；参数校验属执行边界职责（OpenAI 官方亦要求
 *   "validate the arguments in your code before calling"）。
 */
export interface ToolCall {
	readonly callId: ToolCallId;
	readonly name: ToolName;
	readonly arguments: JsonObject;
	readonly providerExtra?: ProviderExtra;
}

/** 工具执行结果内容块。研究依据：MCP content blocks（text/image/…）的通用子集。 */
export type ToolResultContent = ToolTextContent | ToolImageContent;

export interface ToolTextContent {
	readonly type: "text";
	readonly text: string;
}

export interface ToolImageContent {
	readonly type: "image";
	/** 图片 MIME 类型（如 image/png）。 */
	readonly mediaType: string;
	/** base64 编码的图片数据。 */
	readonly data: string;
}

/**
 * 完整性类别（§9.3：区分"发生了什么"与"是否还有数据"）：
 * - complete：输出完整（含"成功但无输出"——content 为空数组即此情形，
 *   空结果不推断任务成功，只说明执行成功且无产出）；
 * - truncated：输出因上限被截断，被截掉的部分不可再取（无续取通道）；
 * - partial：执行部分完成，moreAvailable 指示是否可续取；
 *   可续取时 continuation 携带不透明续取令牌
 *   （先例：Gemini finishReason CONTINUATION + continuationToken）。
 */
export type ToolResultCompletion = "complete" | "truncated" | "partial";

/**
 * 工具错误码（仅执行层错误；MCP 的"协议错误"——未知工具、请求畸形——不进入
 * ToolResult，由适配器/执行边界直接拒绝，见 ToolCall 注释与研究 §4.3）。
 * message 面向模型书写：模型可据此自纠正并重试（MCP execution error 语义）。
 */
export type ToolErrorCode =
	| "invalid_arguments"
	| "execution_failed"
	| "unsupported_operation"
	| "internal_error";

export interface ToolError {
	readonly code: ToolErrorCode;
	/** 面向模型的错误说明：应包含可自纠正的信息（字段名、合法取值等）。 */
	readonly message: string;
	/** 结构化错误细节（自由形态，由工具实现定义）。 */
	readonly details?: JsonValue;
}

/**
 * 工具执行结果：执行层事实的完整表示（§9.3）。
 *
 * 判别联合（按 status 判别），把规格的语义规则编码为编译期不变量（§6.3）：
 * - failure ⇒ error 必填（失败必须说明原因，禁止歧义的失败表示）；
 * - structured 仅允许出现在 success（MCP 2025-06-18：执行错误结果 MUST NOT
 *   含 structuredContent；错误结果只承载面向模型的非结构化反馈）；
 * - moreAvailable / continuation（续取通道）仅允许出现在 success——MCP 将
 *   错误结果限定为非结构化内容，续取属于成功路径的未完成输出。
 *
 * 两个正交维度（§6.5）：
 * - status：执行结果——success / failure；
 * - completion：输出完整性——complete / truncated / partial，其中：
 *     complete：输出完整（含"成功但无输出"——content 为空数组即此情形，
 *               空结果不推断任务成功，只说明执行成功且无产出）；
 *     truncated：输出因上限被截断，被截掉的部分不可再取（无续取通道）；
 *     partial：执行部分完成；moreAvailable 指示是否可续取，可续取时
 *               continuation 携带不透明续取令牌
 *              （先例：Gemini finishReason CONTINUATION + continuationToken）。
 *
 * 由此表达规格 §9.3 列出的全部情形，而不用歧义的"空结果"或单一布尔：
 *   成功           → status success + completion complete
 *   失败           → status failure（error 必填）
 *   部分执行       → completion partial（+ moreAvailable / continuation）
 *   空结果         → success + complete + content: []
 *   截断           → completion truncated
 *   不支持的操作   → failure + unsupported_operation
 *   参数校验失败   → failure + invalid_arguments
 *   执行错误       → failure + execution_failed / internal_error
 *
 * - structured：仅当 ToolDefinition.outputSchema 存在时有意义，取值应符合该
 *   Schema（MCP structuredContent 语义；"同时提供文本序列化"的向前兼容规则
 *   属适配器职责，见 docs/tool-protocol.md）。
 * - providerExtra：Provider/工具来源特定信息的透传保留。
 */
export type ToolResult = ToolResultSuccess | ToolResultFailure;

export interface ToolResultSuccess {
	readonly callId: ToolCallId;
	readonly status: "success";
	readonly completion: ToolResultCompletion;
	readonly content: readonly ToolResultContent[];
	/** 符合 ToolDefinition.outputSchema 的结构化输出（若定义了 outputSchema）。 */
	readonly structured?: JsonValue;
	/** completion 为 "partial" 时指示是否可续取；其他取值下不应出现。 */
	readonly moreAvailable?: boolean;
	/** 不透明续取令牌；仅 moreAvailable 为 true 时有意义。 */
	readonly continuation?: string;
	readonly providerExtra?: ProviderExtra;
}

export interface ToolResultFailure {
	readonly callId: ToolCallId;
	readonly status: "failure";
	readonly completion: ToolResultCompletion;
	/** 面向模型的错误反馈内容（MCP：错误结果只承载非结构化内容）。 */
	readonly content: readonly ToolResultContent[];
	/** 失败原因；message 应包含模型可自纠正的信息。 */
	readonly error: ToolError;
	readonly providerExtra?: ProviderExtra;
}

/**
 * 工具执行过程更新（propmt-10 A1；MCP progress notification / Pi onUpdate 事件的
 * 协议化对应物）：工具执行期间向宿主发出的**瞬态**进度观察。
 *
 * - callId：关联的 ToolCall（与 ToolResult.callId 同一标识空间）；
 * - seq：本次调用内单调递增的序号（从 1 开始）——同一调用的更新顺序依据；
 *   终态 ToolResult 之后再到达的更新必须被宿主丢弃（迟到更新不合法）；
 * - content：可选的部分产出（与 ToolResultContent 同构；可分多次发送）；
 * - progress：可选的数值进度（current 必填；total 可选——总量未知时只报步进；
 *   message 为人类可读的进度说明）；
 * - providerExtra：可选的来源特定信息（与 ToolResult 同语义）。
 *
 * 语义边界：更新是**观察**，不是结果——最终事实以唯一终态 ToolResult 为准；
 * 更新不进入 Message Protocol（会话消息保持模型最小事实），宿主展示属 UI 职责。
 */

/** 工具执行过程更新（瞬态观察；最终事实以终态 ToolResult 为准，见上注）。 */
export interface ToolExecutionUpdate {
	readonly callId: ToolCallId;
	readonly seq: number;
	readonly content?: readonly ToolResultContent[];
	readonly progress?: { readonly current: number; readonly total?: number; readonly message?: string };
	readonly providerExtra?: ProviderExtra;
}
