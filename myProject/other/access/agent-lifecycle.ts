/**
 * Agent 单轮执行生命周期编排（Access 层内部协作者）。
 *
 * 从原 api-server.ts 的 executeTurnLifecycle 抽出，仅负责「何时调用 agent.prompt/continue、
 * 如何衔接检查点复用、Reasonix 死循环自动纠偏、abort/异常/忙碌守卫」这一执行流程，
 * 不持有任何 HTTP / SSE 相关状态。依赖以 deps 注入，便于编排层之外的入口复用与测试。
 *
 * 数据来源（老项目原代码逐一对应）：
 * - MAX_AUTO_CORRECTIONS / countUserMessages / repairTailForContinuation / executeTurnLifecycle
 *   原位于 agent/src/api-server.ts（行 62、164、169、374）。
 */

import { Agent } from "@earendil-works/pi-agent-core";
import type { MiniPiRuntime } from "../orchestration/agent-factory.ts";
import type { TaskCheckpointStore } from "../kernel/task-checkpoint.ts";
import type { ReasonixEngine } from "../kernel/reasonix.ts";
import type { AiExecutionLogger } from "../foundation/ai-logger.ts";
import type { ExternalDependenciesInput } from "../../framework/kernel/prompt-template.ts";
import { isContinuationInstruction } from "../kernel/task-checkpoint.ts";

const MAX_AUTO_CORRECTIONS = 2;

function countUserMessages(messages: any[]): number {
	return messages.filter((m) => m?.role === "user").length;
}

/** 清理尾部失败/未闭合的消息，使 `agent.continue()` 可安全续接而不破坏角色交替契约 */
function repairTailForContinuation(messages: any[]): "can_continue" | "needs_prompt" {
	if (!messages.length) return "needs_prompt";
	const last = messages[messages.length - 1];
	if (last?.role === "user" || last?.role === "toolResult") {
		return "can_continue";
	}
	if (last?.role === "assistant") {
		if (last.stopReason === "error" || last.stopReason === "aborted" || !last.stopReason) {
			// 未产生有效工具结果的失败 assistant 消息安全移除，由任务检查点记录其失败原因并重新推进
			messages.pop();
			if (messages.length > 0) {
				const tail = messages[messages.length - 1];
				if (tail?.role === "user" || tail?.role === "toolResult") {
					return "can_continue";
				}
			}
		}
		return "needs_prompt";
	}
	return "needs_prompt";
}

export interface AgentLifecycleDeps {
	agent: Agent;
	runtime: MiniPiRuntime;
	checkpointStore: TaskCheckpointStore;
	reasonix: ReasonixEngine;
	aiLogger: AiExecutionLogger;
	broadcast: (event: string, data: unknown) => void;
	/** 由接入层持有的忙碌标志读取/写入（handleApi 据此返回 409）。 */
	getBusy: () => boolean;
	setBusy: (v: boolean) => void;
	/** 由接入层 abort 处理写入、生命周期内读取。 */
	getUserAborted: () => boolean;
	/** 可选：每轮开始重置 abort 标志（老项目原变量 userAbortedCurrentRun 在 lifecycle 起点置 false）。 */
	resetUserAborted?: () => void;
	agentMode: () => "agent" | "chat";
	currentModelLabel: () => string;
	supportsVision: () => boolean;
}

export interface AgentLifecycle {
	executeTurnLifecycle(opts: {
		kind: "prompt" | "continue";
		rawUserInput: string;
		deps?: ExternalDependenciesInput;
		images?: any[];
		forceContinue?: boolean;
		extraRecoveryNote?: string;
	}): Promise<void>;
}

export function createAgentLifecycle(deps: AgentLifecycleDeps): AgentLifecycle {
	const { agent, runtime, checkpointStore, reasonix, aiLogger, broadcast } = deps;
	const { setBusy, getUserAborted, agentMode, currentModelLabel, supportsVision } = deps;

	async function executeTurnLifecycle(opts: {
		kind: "prompt" | "continue";
		rawUserInput: string;
		deps?: ExternalDependenciesInput;
		images?: any[];
		forceContinue?: boolean;
		extraRecoveryNote?: string;
	}) {
		setBusy(true);
		deps.resetUserAborted?.();
		const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
		const isCont = opts.forceContinue || isContinuationInstruction(opts.rawUserInput);

		// 若属于续接请求且存在中断检查点，则沿用原任务目标与进度；否则新建任务检查点
		const seqEstimate = Math.max(0, countUserMessages(agent.state.messages));
		const existingCkpt = checkpointStore.getSnapshot();
		const canReuse = isCont && Boolean(existingCkpt && (existingCkpt.status === "interrupted" || existingCkpt.status === "loop_aborted"));
		if (opts.kind === "prompt") {
			checkpointStore.startTask(opts.rawUserInput, seqEstimate, canReuse);
		} else {
			const goal = existingCkpt?.goal || opts.rawUserInput || "继续执行上一项未完成任务";
			checkpointStore.startTask(goal, Math.max(0, seqEstimate - 1), true);
		}
		broadcast("task_checkpoint", { checkpoint: checkpointStore.getSnapshot() });
		aiLogger.log("INFO", opts.kind === "continue" ? "task_continue_start" : "task_prompt_start", {
			reqId,
			rawLength: opts.rawUserInput.length,
			isContinuation: isCont,
			reusedCheckpoint: canReuse,
			model: currentModelLabel(),
			agentMode: agentMode(),
		});

		try {
			let recoveryNote = opts.extraRecoveryNote;
			let attemptKind = opts.kind;
			let forceContFlag = Boolean(opts.forceContinue);

			while (true) {
				runtime.setActivePromptContext({
					requestId: `${reqId}-${Math.random().toString(36).slice(2, 5)}`,
					rawUserInput: opts.rawUserInput,
					deps: opts.deps,
					forceContinue: forceContFlag,
					extraRecoveryNote: recoveryNote,
				});

				if (attemptKind === "continue") {
					const modeTail = repairTailForContinuation(agent.state.messages as any[]);
					if (modeTail === "can_continue") {
						await agent.continue();
					} else {
						await agent.prompt(opts.rawUserInput || "请继续完成未完成的部分");
					}
				} else {
					const vision = supportsVision();
					if (opts.images?.length && vision) {
						await agent.prompt(opts.rawUserInput, opts.images);
					} else {
						await agent.prompt(opts.rawUserInput);
					}
				}

				const loopDecision = runtime.getLastLoopDecision();
				if (loopDecision?.confirmedLoop && !getUserAborted()) {
					const attempts = checkpointStore.incrementAutoCorrection();
					if (attempts <= MAX_AUTO_CORRECTIONS) {
						const ckpt = checkpointStore.getSnapshot();
						const completedSummaries = (ckpt?.completedSteps ?? []).filter((s) => s.ok).map((s) => s.summary);
						recoveryNote = reasonix.buildAutoCorrectionInstruction(
							ckpt?.goal || opts.rawUserInput,
							loopDecision,
							completedSummaries,
						);
						broadcast("reasonix_recovering", {
							attempt: attempts,
							maxAttempts: MAX_AUTO_CORRECTIONS,
							reason: loopDecision.reason,
						});
						aiLogger.log("WARN", "reasonix_auto_correction", {
							attempt: attempts,
							maxAttempts: MAX_AUTO_CORRECTIONS,
							reason: loopDecision.reason,
						});

						// 准备下一次纠偏接管：如果最后一轮是重复文本而非 toolResult，移除重复失败的 assistant 气泡，保持角色配对合法
						const msgs = agent.state.messages as any[];
						if (msgs.length > 0 && msgs[msgs.length - 1]?.role === "assistant") {
							const lastAssistant = msgs[msgs.length - 1];
							const hasToolCalls = (lastAssistant.content ?? []).some((b: any) => b?.type === "toolCall");
							if (!hasToolCalls) {
								msgs.pop();
							}
						}
						attemptKind = "continue";
						forceContFlag = true;
						continue;
					}

					// 已达到最大纠偏次数：安全终止并给前端明确提示，防止继续烧 Token
					broadcast("reasonix_halted", {
						reason: loopDecision.reason,
						attempts: MAX_AUTO_CORRECTIONS,
						checkpoint: checkpointStore.getSnapshot(),
					});
					aiLogger.log("ERROR", "reasonix_halted_max_attempts", {
						attempts: MAX_AUTO_CORRECTIONS,
						reason: loopDecision.reason,
					});
				}
				break;
			}
		} catch (err: any) {
			const message = err?.message ?? String(err);
			checkpointStore.markInterrupted(message, "run_exception", "interrupted");
			aiLogger.log("ERROR", "run_exception", { error: message });
			broadcast("agent_error", { message, checkpoint: checkpointStore.getSnapshot() });
		} finally {
			runtime.setActivePromptContext(null);
			setBusy(false);
			broadcast("task_checkpoint", { checkpoint: checkpointStore.getSnapshot() });
			broadcast("agent_end", {
				stats: runtime.stats.summary(),
				reasonix: reasonix.getOptimizationSummary(),
				checkpoint: checkpointStore.getSnapshot(),
			});
		}
	}

	return { executeTurnLifecycle };
}
