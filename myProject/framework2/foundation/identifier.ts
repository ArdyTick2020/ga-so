/**
 * Foundation —— 协议标识符规范（三大协议共用的标识符领域类型）。
 *
 * 研究结论（docs/research.md §7.2）：主流 Provider 一律使用不透明字符串标识符，
 * 且各自附带领域前缀约定（OpenAI Chat Completions `call_…`、OpenAI Responses `fc_…`、
 * Anthropic `toolu_…`）。本协议不采纳任何单一 Provider 的前缀方案，只规定：
 *
 * 1. 标识符是不透明字符串：消费方不得解析其内容推导语义（前缀/编码均为实现细节）；
 * 2. 各领域使用独立类型别名：防止不同领域的标识符（消息 id / 工具调用 id /
 *    请求 id / 响应 id）被混用——它们语义不同，仅恰好同为字符串；
 * 3. 唯一性与生成时机属实现层职责，协议只约束表示与关联规则：
 *    - ToolResult 通过 `callId` 与 ToolCall 关联（Tool Protocol）；
 *    - ModelResponse 通过 `requestId` 与 ModelRequest 关联（Model Protocol）。
 *
 * 真实复用依据：ToolCallId 被 Tool Protocol（调用）与 Message Protocol（工具结果
 * 消息关联）同时消费；MessageId/RequestId/ResponseId 被 Model Protocol 与
 * Message Protocol 共同引用。四者同为"跨协议关联键"，故收敛到 Foundation。
 */

/** 消息标识符（Message Protocol：Message.id）。 */
export type MessageId = string;

/** 工具调用标识符（Tool Protocol：ToolCall.callId / ToolResult.callId；Message Protocol：ToolResultMessage.toolCallId）。 */
export type ToolCallId = string;

/** 模型请求标识符（Model Protocol：ModelRequest.requestId）。 */
export type RequestId = string;

/** 模型响应标识符（Model Protocol：ModelResponse.responseId / 流事件关联）。 */
export type ResponseId = string;
