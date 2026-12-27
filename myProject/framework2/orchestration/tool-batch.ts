/**
 * Orchestration —— 工具批次编排契约（propmt-10 A2）。
 *
 * 层级归属论证（规格 §5「prove why its chosen layer is correct」）：
 * - 批次编排是**跨调用协调**（同一助手输出内多个 ToolCall 的执行方式与终止语义），
 *   属 Orchestration「coordinating execution / scheduling / cross-component behavior」；
 * - 单次 ToolCall → ToolResult 的执行契约归 Kernel（tool-protocol.ts），本文件不重复
 *   定义任何 Kernel 事实（只引用 ToolCallId/ToolResult）；
 * - 拦截/审批类治理归 Access（tool-gate.ts），与调度正交：gate 决定「能不能过」，
 *   batch 决定「怎么跑」。
 *
 * 设计依据（规格 §3 行业研究）：
 * - Pi agent-loop：单消息内多 ToolCall 按顺序/并行执行；批终止规则 =
 *   「全部已定案结果都请求终止才终止」（shouldTerminateToolBatch：every terminate）；
 *   批内单个失败是**结果**不是异常——批次照常执行完所有调用；
 * - OpenAI Agents SDK：Runner 内部管理批内调用，无独立可配置批次策略；
 * - LangGraph：节点级执行模型，写操作失败即丢弃重跑（at-least-once）。
 *
 * 终止语义：本契约不引入 Kernel 级 terminate 字段（避免扩展 Tool Protocol）——
 * 「某结果是否请求终止」由消费方以 shouldTerminate 谓词表达（可基于 providerExtra
 * 约定或自定义判定），终止的**聚合规则**（全批一致才终止）归本契约。
 */

import type { ToolCallId } from "../foundation/identifier.ts";
import type { ToolResult } from "../kernel/tool-protocol.ts";

/** 批内执行方式：sequential 逐个执行；parallel 并发执行（结果仍按请求顺序排列）。 */
export type ToolBatchMode = "sequential" | "parallel";

export interface ToolBatchPolicy {
	/** 执行方式；缺省 "parallel"（Pi agent-loop 与 OpenAI SDK 的默认）。 */
	readonly mode?: ToolBatchMode;
	/** 并发上限（仅 parallel 生效；缺省不限——与 Pi 一致）。 */
	readonly maxConcurrency?: number;
	/**
	 * 结果终止谓词：返回 true 表示该结果请求终止。聚合规则固定为
	 * 「批内全部结果（≥1 个）都请求终止 ⇒ terminated: true」——实现方不必
	 * 自行聚合（Pi shouldTerminateToolBatch 的契约化）。
	 */
	readonly shouldTerminate?: (result: ToolResult) => boolean;
}

export interface ToolBatchOutcome {
	/**
	 * 全部结果，与请求的 ToolCall 顺序一一对应（包括失败与被取消的调用——
	 * Pi #9986 语义：任何调用都不留空，取消的调用以失败结果表示）。
	 */
	readonly results: readonly ToolResult[];
	/** 终止提示：shouldTerminate 对全部结果返回 true（批长 ≥1）时为 true。 */
	readonly terminated: boolean;
	/** 因中止信号未执行、以失败结果占位的调用 id（诊断用）。 */
	readonly cancelledCallIds: readonly ToolCallId[];
}
