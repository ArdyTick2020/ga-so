/**
 * Access —— 工具调用门禁契约（propmt-10 A3）。
 *
 * 层级归属论证（规格 §5）：
 * - Access 层职责 =「controlled external interaction and access-related boundaries」。
 *   工具执行前的准入拦截（审批/阻止）与执行后的出境前处理（审计/改写）都是
 *   **访问边界**行为——OpenAI Agents SDK 的 tool guardrails（input/output、
 *   allow/rejectContent）、Microsoft Agent Framework 的 ApprovalRequiredAIFunction
 *   审批中间件、Pi 的 beforeToolCall/afterToolCall，都是这一职责的具体化；
 * - 不放入 Kernel：门禁不是工具协议的事实（ToolCall/ToolResult 语义不变）；
 * - 不放入 Orchestration：门禁决定单个调用「能不能过」，与批次「怎么跑」正交
 *   （orchestration/tool-batch.ts）；编排执行器可以*调用*门禁，但不定义它。
 *
 * 设计依据（规格 §3 行业研究）：
 * - OpenAI Agents SDK：tool input guardrail 在执行前验证/拒绝（rejectContent 附消息），
 *   output guardrail 在执行后替换输出——本契约 beforeToolCall/afterToolCall 同构；
 * - Pi agent-loop：beforeToolCall 可 block（立即产生错误结果，不执行）；afterToolCall
 *   可覆盖结果字段；**校验失败/中止的调用不进入 after 钩子**（immediate outcome 直接
 *   定案）——本契约沿用该生命周期；
 * - Microsoft Agent Framework：审批以「暂停-恢复」工作流表达（ heavier 机制），本契约
 *   只取同步拦截的最小形态；暂停-恢复属编排层未来职责。
 */

import type { ToolCall, ToolDefinition, ToolResult } from "../kernel/tool-protocol.ts";

/** 门禁裁决：allow 放行；block 阻止执行（reason 进入面向模型的错误结果）。 */
export interface ToolCallGateDecision {
	readonly action: "allow" | "block";
	/** block 时的原因说明（面向模型，可自纠正；缺省为通用拒绝文案）。 */
	readonly reason?: string;
}

/**
 * 工具执行钩子（宿主注入；执行边界在调用前后触发）。
 * - beforeToolCall：参数校验之后、执行之前触发。返回 block（或缺省返回 undefined
 *   表示不干预）→ 不执行工具，直接产生失败结果（error.code = execution_failed，
 *   message = reason || 通用文案）；
 * - afterToolCall：工具**实际执行后**（成功/抛错/isError 均算执行过）触发，可返回
 *   替换结果（缺省 undefined 保持原结果）。参数校验失败、门禁阻止、中止占位等
 *   未执行的定案**不触发** after（Pi immediate-outcome 语义）。
 * 生命周期：钩子异常不得导致进程退出——执行边界将钩子异常视为门禁阻止
 * （before）/忽略并保留原结果（after），原始错误经 AgentError 记录。
 */
export interface ToolExecutionHooks {
	beforeToolCall?(call: ToolCall, definition: ToolDefinition): ToolCallGateDecision | undefined | Promise<ToolCallGateDecision | undefined>;
	afterToolCall?(call: ToolCall, result: ToolResult): ToolResult | undefined | Promise<ToolResult | undefined>;
}
