/**
 * runtime/protocol/tool-batch.ts —— 工具批次编排器（propmt-10 A2 的 runtime 实现）。
 *
 * 层级与职责：实现 framework2/orchestration/tool-batch.ts 的契约（ToolBatchPolicy /
 * ToolBatchOutcome，纯类型）。批次编排是跨调用协调——不是 Agent Loop（fw2 不定义
 * 模型回合循环，本文件也不涉及模型请求/会话状态），只回答「一批 ToolCall 如何执行、
 * 如何聚合终止」。
 *
 * 语义依据（规格 §3 行业研究 + vendor 对照）：
 * - Pi agent-loop：单消息内多 ToolCall 依 executionMode 顺序/并行执行；任何调用都不
 *   留空（取消/未执行也以错误结果占位，pi-agent-core #9986）；批终止 =
 *   「全部已定案结果都请求终止才终止」（shouldTerminateToolBatch 的 every 聚合）；
 *   批内单个失败是结果不是异常；
 * - OpenAI Agents SDK / LangGraph：批内调度由 Runner/节点内部处理，无独立可配置
 *   策略——本文件把该行为显式化为可测的最小执行器。
 *
 * 与执行边界的关系：单次 ToolCall → ToolResult 一律委托 executeToolCall（含校验、
 * 门禁、更新通道）；本文件只做调度与聚合，不重复任何执行事实。
 */

import type { ToolBatchOutcome, ToolBatchPolicy, ToolCall, ToolResult } from "../../framework2/index.ts";
import { executeToolCall, protocolErrorPlaceholder, type ToolExecutionOptions, type ToolRegistry } from "./tools.ts";

/** 缺省终止谓词：约定 providerExtra.terminate === true 表示该结果请求终止
 * （fw2 不扩展 ToolResult.terminate 字段——终止语义经 providerExtra 约定承载）。 */
function defaultShouldTerminate(result: ToolResult): boolean {
	return result.providerExtra?.["terminate"] === true;
}

/**
 * 执行一批工具调用（同一助手输出内的并行/顺序工具调用）。
 *
 * - 全总性：results 与 calls 一一对应；协议级拒绝（未注册工具/缺 callId——fw2 规定
 *   不产生 ToolResult）在此转为占位失败结果（providerExtra.protocolError = true），
 *   保持批内不留空（vendor #9986 语义）；
 * - 中止：signal 已中止时该调用不再启动，以失败占位并计入 cancelledCallIds
 *   （details.aborted = true）；执行中的调用由 executeToolCall 透传 signal 自行响应；
 * - 终止聚合：terminated = 结果数 ≥1 且 shouldTerminate 对全部结果为 true（fw2
 *   契约固定规则，对齐 Pi shouldTerminateToolBatch 的 every 聚合）；
 * - onUpdate / hooks 原样透传给每次 executeToolCall（更新按 callId 区分）。
 */
export async function runToolBatch(registry: ToolRegistry, calls: readonly ToolCall[], policy: ToolBatchPolicy = {}, options: ToolExecutionOptions = {}): Promise<ToolBatchOutcome> {
	const shouldTerminate = policy.shouldTerminate ?? defaultShouldTerminate;
	const results: ToolResult[] = new Array(calls.length);
	const cancelledCallIds: string[] = [];

	const runOne = async (index: number): Promise<void> => {
		const call = calls[index];
		if (options.signal?.aborted === true) {
			cancelledCallIds.push(call.callId);
			results[index] = {
				callId: call.callId,
				status: "failure",
				completion: "complete",
				content: [{ type: "text", text: `批次已中止，工具 ${call.name} 未执行。` }],
				error: { code: "execution_failed", message: `批次已中止，工具 ${call.name} 未执行。`, details: { aborted: true } },
			};
			return;
		}
		try {
			results[index] = await executeToolCall(registry, call, options);
		} catch (err) {
			// 协议级拒绝（TOOL_UNKNOWN_TOOL / TOOL_CALL_ID_MISSING 等）：批内不留空——
			// 转为占位失败结果并标记 protocolError（fw2「不产生 ToolResult」的语义
			// 由执行边界保持；批总全性是编排层决策）。
			results[index] = protocolErrorPlaceholder(call, err instanceof Error ? err.message : String(err));
		}
	};

	if (policy.mode === "sequential") {
		for (let i = 0; i < calls.length; i++) await runOne(i);
	} else {
		const limit = policy.maxConcurrency ?? calls.length;
		let next = 0;
		const workers = Array.from({ length: Math.min(limit, calls.length) }, async () => {
			while (next < calls.length) {
				const index = next++;
				await runOne(index);
			}
		});
		await Promise.all(workers);
	}

	const terminated = results.length >= 1 && results.every((r) => shouldTerminate(r));
	return { results, ...(terminated ? { terminated: true } : { terminated: false }), cancelledCallIds };
}
