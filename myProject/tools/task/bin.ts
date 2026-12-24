/**
 * bin.ts — Task 工具群的【唯一】Agent 入口（固定文件名，不得改名）。
 *
 * 导出面：
 *  - createTaskStore(options)：创建共享存储（嵌入者装配用）；
 *  - createXxxTool(options?) ×20：各子工具的 AgentTool 工厂，工具名
 *    task_todo / task_ask / task_slog…（统一 task_ 前缀避免与未来工具名碰撞）；
 *  - createTaskTools(options)：一次创建全部 20 个、共享同一存储实例的便捷装配。
 *
 * 刻意不从本文件导出：ask/approval 的可信通道写入函数
 * （src/interact.ts 的 submitUserAnswer / decideApproval）——它们只能由
 * 宿主代码在真实用户交互后调用，Agent 经工具面没有任何等价入口（§3.2）。
 *
 * 参数纪律：全部参数避开 path/file/cwd 键名（沙箱键名），except artifact 的
 * 文件引用参数 `path`（借 guardToolsSandbox 强制工作区内，属有意设计）。
 * 等待型操作受 wrapTool 60s 超时约束：ask/approval wait 上限 55s。
 */

import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { TaskStore, type TaskStoreOptions } from "./src/store.ts";
import { runDefinition, runTodo, runStatus, runContext } from "./src/state.ts";
import { runDependency, runBranch, runSchedule, runDelegate, type DelegateContext } from "./src/orchestrate.ts";
import { runCancellation, runTimeout, runRetry, runIdempotency } from "./src/control.ts";
import { runCheckpoint, runRecovery, runArtifact } from "./src/persist.ts";
import { runAsk, runApproval } from "./src/interact.ts";
import { runLog, runProgress, runObservability } from "./src/observe.ts";
import type { ToolOutcome, ToolParams } from "./abc.ts";

export interface TaskToolsOptions {
	/** 共享存储实例；不传则按 dataDir/workspaceRoot 新建 */
	store?: TaskStore;
	/** 数据目录；不传时默认置于工作区之外的家目录（隔离设计，见 RESEARCH.md） */
	dataDir?: string;
	/** 工作区根（artifact 文件引用校验用；建议传） */
	workspaceRoot?: string;
	/** delegate 的子 Agent 执行器（宿主注入；不传则 delegate run 明确报 unsupported） */
	subagentRunner?: DelegateContext["runner"];
	/** delegate 默认最大深度（默认 5） */
	defaultMaxDepth?: number;
	clock?: TaskStoreOptions["clock"];
	idGen?: TaskStoreOptions["idGen"];
}

function defaultDataDir(workspaceRoot?: string): string {
	if (workspaceRoot) {
		const hash = createHash("sha256").update(path.resolve(workspaceRoot)).digest("hex").slice(0, 12);
		return path.join(os.homedir(), ".task-tools", hash);
	}
	return path.join(os.homedir(), ".task-tools", "default");
}

export function createTaskStore(options: Omit<TaskToolsOptions, "store"> & { dataDir?: string } = {}): TaskStore {
	return new TaskStore({
		dataDir: options.dataDir ?? defaultDataDir(options.workspaceRoot),
		workspaceRoot: options.workspaceRoot,
		clock: options.clock,
		idGen: options.idGen,
	});
}

function resolveStore(options: TaskToolsOptions): TaskStore {
	return options.store ?? createTaskStore(options);
}

function toResult(out: ToolOutcome): AgentToolResult<any> {
	return { content: [{ type: "text", text: out.text }], details: out.details };
}

type RunFn = (store: TaskStore, params: ToolParams, signal?: AbortSignal) => Promise<ToolOutcome>;

function makeTool(
	name: string,
	label: string,
	description: string,
	properties: Record<string, unknown>,
	run: RunFn,
	options: TaskToolsOptions,
): AgentTool<any> {
	const store = resolveStore(options);
	return {
		name,
		label,
		description,
		parameters: { type: "object", properties, required: ["action"] },
		async execute(_id: string, params: ToolParams, signal?: AbortSignal): Promise<AgentToolResult<any>> {
			return toResult(await run(store, params, signal));
		},
	};
}

const ACTION = { type: "string", description: "操作名（必填），见工具说明中的 action 列表" };
const S = (description: string) => ({ type: "string", description });
const N = (description: string) => ({ type: "number", description });
const B = (description: string) => ({ type: "boolean", description });
const A = (description: string) => ({ type: "array", items: { type: "string" }, description });
const O = (description: string) => ({ type: "object", description });

/* ---------------- 20 个子工具工厂 ---------------- */

export function createTodoTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_todo",
		"Todo",
		"管理任务待办条目：action=create/get/list/update/setStatus/remove/batch/reorder。条目归属 taskId（可关联 subTaskId），支持优先级/权重/排序/状态/历史；同名未完成条目默认拒绝重复创建。跨轮次持久化。",
		{
			action: ACTION,
			taskId: S("所属任务 id（create/list/batch/reorder 必填）"),
			todoId: S("待办 id（get/update/setStatus/remove 必填）"),
			title: S("待办标题（create 必填；update 可改）"),
			status: S("状态 pending/in_progress/completed/blocked/cancelled（setStatus 必填；list 可过滤）"),
			priority: N("优先级（整数，越大越优先，默认 0）"),
			weight: N("进度权重（正整数，默认 1）"),
			subTaskId: S("关联子任务 id（可选）"),
			items: { type: "array", description: "batch 批量创建：[{title, priority?, weight?, subTaskId?}]" },
			updates: { type: "array", description: "batch 批量状态：[{todoId, status}]" },
			orderedTodoIds: A("reorder 置顶顺序的 todoId 列表"),
			sort: S("list 排序 order/priority，默认 order"),
			offset: N("分页偏移"), limit: N("分页大小（默认 50）"),
		},
		(store, p) => runTodo(store, p),
		options,
	);
}

export function createAskTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_ask",
		"Ask",
		"向用户发起结构化询问（获取信息）：action=create/wait/cancel/get/list。create 后用 wait 长轮询（上限 55s/次）等待用户经可信通道作答；Agent 无权提交答案，参数中的 answers/decision 字段会被接口层拒绝。",
		{
			action: ACTION,
			taskId: S("关联任务 id（可选）"),
			askId: S("询问 id（wait/cancel/get 必填）"),
			questions: { type: "array", description: "问题列表 [{id?, text, kind: single|multi|text, options?: [{id,label}], required?, defaultValue?}]" },
			timeoutMs: N("create 为记录有效期毫秒；wait 为单次等待窗口（默认 30000，上限 55000）"),
			reason: S("cancel 原因（可选）"),
			status: S("list 状态过滤 pending/answered/cancelled/timed_out"),
		},
		(store, p, signal) => runAsk(store, p, signal),
		options,
	);
}

export function createLogTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_log",
		"Log",
		"任务执行日志（结构化事件流）：action=append/query/prune/clear。按任务/子任务/级别/类型/时间范围分页查询；写入自动脱敏；clear 须 confirm=true。Log 只记事实，状态以 Status 工具为准。",
		{
			action: ACTION,
			taskId: S("任务 id（过滤/归属）"),
			subTaskId: S("子任务 id"),
			level: S("级别 debug/info/warn/error"),
			type: S("事件类型（如 task.status / tool.call）"),
			message: S("日志消息"),
			durationMs: N("执行耗时毫秒（可选）"),
			toolCallId: S("关联工具调用 id（可选）"),
			batchId: S("关联批次 id（可选）"),
			data: O("结构化附加数据（自动脱敏）"),
			from: N("起始时间戳（毫秒）"), to: N("结束时间戳（毫秒）"),
			offset: N("分页偏移"), limit: N("分页大小（默认 50）"),
			keepLatest: N("prune 保留最新条数"),
			confirm: B("clear 破坏性确认，须为 true"),
		},
		(store, p) => runLog(store, p),
		options,
	);
}

export function createProgressTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_progress",
		"Progress",
		"任务进度（完成度）：action=get/set/history。get 由 Todo 权重完成度或子任务汇总计算（手动 set 覆盖并标注来源）；无依据时返回未知而非虚构百分比；100% 不自动等于成功。",
		{
			action: ACTION,
			taskId: S("任务 id（必填）"),
			value: N("set 手动进度 0..100，或 null 表示未知"),
			note: S("set 备注（可选）"),
		},
		(store, p) => runProgress(store, p),
		options,
	);
}

export function createStatusTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_status",
		"Status",
		"任务生命周期状态：action=get/transition/history。合法转换 pending→ready→running→waiting/blocked/suspended/completed/failed/cancelled 等（终态不可出）；支持 expectedVersion 乐观并发；父任务在子任务未终结时不可 completed。失败任务恢复须走 recovery 工具。",
		{
			action: ACTION,
			taskId: S("任务 id（必填）"),
			to: S("目标状态 pending/ready/running/waiting/blocked/suspended/completed/failed/cancelled"),
			reason: S("转换原因（可选，记入历史）"),
			expectedVersion: N("期望状态版本（冲突则拒绝，防并发覆盖）"),
			offset: N("history 分页偏移"), limit: N("history 分页大小"),
		},
		(store, p) => runStatus(store, p),
		options,
	);
}

export function createDependencyTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_dependency",
		"Dependency",
		"任务间前置依赖：action=add/remove/listPre/listPost/chain/check/blockedReason/affectedBy。自依赖与成环添加拒绝并给出环路；check 以前置全部 completed 为就绪；前置 failed/cancelled 时明示永久阻塞。",
		{
			action: ACTION,
			taskId: S("依赖方任务 id（必填）"),
			dependsOnTaskId: S("被依赖的前置任务 id（必填）"),
		},
		(store, p) => runDependency(store, p),
		options,
	);
}

export function createRecoveryTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_recovery",
		"Recovery",
		"失败/中断任务恢复：action=candidates/plan/execute。plan 做检查点完整性、依赖、审批、取消、恢复次数全量校验并给出可跳过步骤；execute 仅准备状态（恢复上下文/待办状态并转 pending），实际继续执行由 Agent 完成，不自称已执行。",
		{
			action: ACTION,
			taskId: S("任务 id（plan/execute 必填）"),
			requireApprovalId: S("恢复前须有效的审批 id（可选）"),
			allowNoCheckpoint: B("无可用检查点时是否允许恢复（默认 false）"),
		},
		(store, p) => runRecovery(store, p),
		options,
	);
}

export function createDelegateTool(options: TaskToolsOptions): AgentTool<any> {
	const store = resolveStore(options);
	const dctx: DelegateContext = { runner: options.subagentRunner, defaultMaxDepth: options.defaultMaxDepth };
	return {
		name: "task_delegate",
		label: "Delegate",
		description:
			"子任务委派：action=create/run/status/cancel。create 建子任务（深度/环检测、上下文按白名单或脱敏拷贝传递）；run 经宿主注入的 subagentRunner 真实执行并回传结果/产物，未注入执行器时明确 unsupported、绝不模拟成功。",
		parameters: {
			type: "object",
			properties: {
				action: ACTION,
				parentTaskId: S("父任务 id（create 必填）"),
				taskId: S("子任务 id（run/status/cancel 必填）"),
				goal: S("子任务目标（create 必填）"),
				title: S("子任务标题（可选，默认取 goal 截断）"),
				subagentId: S("指定子 Agent 标识（可选；用于环检测与投递）"),
				contextKeys: A("传递给子任务的上下文键白名单（不传=脱敏全量拷贝）"),
				allowedTools: A("run 时下发给执行器的工具限制（执行器负责强制）"),
				timeoutMs: N("子任务超时毫秒（可选）"),
				maxDepth: N("create 时允许的最大委派深度"),
			},
			required: ["action"],
		},
		async execute(_id: string, params: ToolParams, signal?: AbortSignal): Promise<AgentToolResult<any>> {
			return toResult(await runDelegate(store, params, dctx, signal));
		},
	};
}

export function createDefinitionTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_definition",
		"Definition",
		"任务定义：action=create/get/update/list。定义目标/输入输出/范围/禁止事项/前置条件/完成与验收标准/资源约束并版本化；任务 running 时默认拒绝修改（allowWhileRunning 显式放行并审计留痕）。",
		{
			action: ACTION,
			taskId: S("任务 id（get/update 必填）"),
			title: S("任务标题"), goal: S("任务目标（必填）"), description: S("描述"),
			inputs: O("输入参数定义 {名称: {type?, required?, description?}}"),
			outputs: S("输出要求"), scope: S("执行范围"),
			prohibitions: A("禁止事项"), preconditions: A("前置条件"),
			completionCriteria: A("完成标准"), acceptanceCriteria: A("验收标准"),
			resourceLimits: O("{maxTodos?, timeoutMs?, maxRecoveries?, maxDelegationDepth?}"),
			patch: O("update 的字段补丁（同上字段子集）"),
			allowWhileRunning: B("running 时强制修改定义（默认 false）"),
			parentTaskId: S("父任务 id（create 可选）"),
			priority: N("优先级（默认 0）"), timeoutMs: N("任务超时毫秒（可选）"),
			status: S("list 状态过滤"), offset: N("分页偏移"), limit: N("分页大小"),
		},
		(store, p) => runDefinition(store, p),
		options,
	);
}

export function createScheduleTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_schedule",
		"Schedule",
		"任务调度：action=next/claim/release/queue。next 仅给建议（依赖满足+未领取，按优先级与 FIFO 排序），claim 以租约真正占用并受并发上限约束，release 释放。工具不启动执行、不接管主循环。",
		{
			action: ACTION,
			taskId: S("任务 id（claim/release 必填）"),
			claimantId: S("领取者标识（claim/release 必填）"),
			leaseMs: N("claim 租约毫秒（默认 300000，上限 3600000）"),
			maxConcurrent: N("claim 并发上限（默认 4）"),
			limit: N("next 返回条数（默认 5）"),
		},
		(store, p) => runSchedule(store, p),
		options,
	);
}

export function createBranchTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_branch",
		"Branch",
		"条件分支求值：action=evaluate/validate。条件为受限 DSL（{field, op: eq/ne/gt/gte/lt/lte/in/contains/exists, value} 可 all/any/not 组合，无 eval）；多分支按 priority 降序、其次声明序首个命中胜出，defaultBranch 兜底；缺失变量为不匹配并在 trace 明示。",
		{
			action: ACTION,
			taskId: S("用任务上下文求值的任务 id（与 context 二选一）"),
			context: O("直接以此对象为求值上下文"),
			branches: { type: "array", description: "[{name, when: 条件, priority?}]（1..50）" },
			defaultBranch: S("无匹配时的默认分支名（可选）"),
		},
		(store, p) => runBranch(store, p),
		options,
	);
}

export function createRetryTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_retry",
		"Retry",
		"重试策略与决策记录：action=plan/history/delay。策略含最大尝试次数（attempt 含首次）、初始间隔、退避系数、最大间隔、抖动、不可重试类别、截止时间；plan 按规则记录决策（retry/exhausted/non-retryable/deadline/cancelled），实际带重试执行经宿主 executeWithRetry。",
		{
			action: ACTION,
			operation: S("操作标识（plan 必填）"),
			policy: O("{maxAttempts?, initialDelayMs?, backoffCoefficient?, maxDelayMs?, jitter?: none|full|equal, nonRetryableKinds?, deadlineMs?}"),
			attempt: N("当前尝试序号（含首次，从 1 计）"),
			errorKind: S("失败错误类别（与 policy.nonRetryableKinds 对照）"),
			taskId: S("关联任务 id"),
			startedAt: N("操作开始时间戳（deadline 计算用，默认当前）"),
			seed: N("确定性抖动种子（测试用；生产不传走真实随机）"),
		},
		(store, p) => runRetry(store, p),
		options,
	);
}

export function createTimeoutTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_timeout",
		"Timeout",
		"超时控制：action=set/clear/status/remainingForChild。到期由定时器将任务判失败并发出 abort 信号——等待超时、执行取消、底层真停三者严格区分；底层不理信号时仍可能继续执行，status 注记明示。",
		{
			action: ACTION,
			taskId: S("任务 id（set/clear/status 必填）"),
			timeoutMs: N("超时毫秒（set 必填）"),
			parentTaskId: S("remainingForChild 的父任务 id"),
			childTimeoutMs: N("子任务拟设超时（取与父剩余的较小值）"),
		},
		(store, p) => runTimeout(store, p),
		options,
	);
}

export function createCancellationTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_cancellation",
		"Cancellation",
		"取消控制：action=request/status/confirm/failConfirm。request 置位并向子任务递归发信号（取消≠已停）；confirm 由执行方确认停止后收敛状态；failConfirm 标记无法立即取消。已产生副作用不随取消自动撤销。",
		{
			action: ACTION,
			taskId: S("任务 id（必填）"),
			reason: S("取消原因（可选）"),
		},
		(store, p) => runCancellation(store, p),
		options,
	);
}

export function createIdempotencyTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_idempotency",
		"Idempotency",
		"幂等控制：action=check/begin/complete/fail/resolveUnknown/expire/list。以「操作标识+幂等键+参数指纹」防重复副作用；同键异参冲突拒绝；崩溃窗口记录转 unknown 须人工裁定。本工具保证_at-most-once 语义，不声称 exactly-once。",
		{
			action: ACTION,
			operationId: S("操作标识（必填）"),
			key: S("幂等键（必填）"),
			fingerprint: O("操作参数对象（规范化指纹绑定；begin 必填）"),
			resultRef: S("完成结果引用（complete 可选）"),
			outcome: S("resolveUnknown 的裁定 completed/failed"),
		},
		(store, p) => runIdempotency(store, p),
		options,
	);
}

export function createCheckpointTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_checkpoint",
		"Checkpoint",
		"检查点：action=create/get/list/verify/remove/prune。快照含状态/脱敏上下文/待办状态/已完成与待完成步骤，谱系以父检查点串联，sha256 完整性自检；不存凭据与模型内部推理。原子写、重启可读。",
		{
			action: ACTION,
			taskId: S("任务 id（create/list 必填；get 可只传 checkpointId）"),
			checkpointId: S("检查点 id（get/verify/remove 必填）"),
			label: S("标签（可选）"),
			keepLatest: N("prune 保留最新个数（默认 5）"),
			offset: N("分页偏移"), limit: N("分页大小"),
		},
		(store, p) => runCheckpoint(store, p),
		options,
	);
}

export function createContextTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_context",
		"Context",
		"任务结构化上下文：action=get/set/deleteField/inheritFromParent。set 为浅合并补丁（unset 列删除字段），expectedVersion 防并发覆盖；写入脱敏敏感键；序列化大小受配置上限约束；不等于聊天记录、与 Checkpoint 分工并存。",
		{
			action: ACTION,
			taskId: S("任务 id（必填）"),
			patch: O("字段补丁（set 必填；敏感键值落库前脱敏）"),
			unset: A("删除的字段名列表"),
			key: S("deleteField 的字段名"),
			keys: A("get 仅取这些键"),
			expectedVersion: N("期望上下文版本（冲突则拒绝）"),
		},
		(store, p) => runContext(store, p),
		options,
	);
}

export function createArtifactTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_artifact",
		"Artifact",
		"任务产物：action=register/get/list/update/verify/remove。登记工作区内文件引用（流式算 sha256 与大小）；同任务同路径重登记递增版本；verify 复核哈希；remove 默认仅删记录，deleteFile=true 才删文件。",
		{
			action: ACTION,
			artifactId: S("产物 id（get/update/verify/remove 必填）"),
			taskId: S("所属任务 id（register/list 必填）"),
			name: S("产物名称（register 必填）"),
			path: S("工作区内相对路径（register 必填；沙箱强制在工作区内）"),
			kind: S("类型 intermediate/final（默认 final）"),
			stepId: S("关联步骤 id（可选）"),
			description: S("描述"), deleteFile: B("remove 时是否删除文件本体（默认 false）"),
			offset: N("分页偏移"), limit: N("分页大小"),
		},
		(store, p) => runArtifact(store, p),
		options,
	);
}

export function createApprovalTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_approval",
		"Approval",
		"人工审批（获取授权）：action=create/wait/consume/revoke/get/list。创建时以参数指纹绑定操作；裁决只能经宿主可信通道（decideApproval），Agent 参数中的 decision/approved 字段被接口层拒绝；consume 单次并复验指纹，参数变更后审批失效。",
		{
			action: ACTION,
			approvalId: S("审批 id（wait/consume/revoke/get 必填）"),
			taskId: S("关联任务 id（可选）"),
			operation: S("待授权操作描述（create 必填）"),
			params: O("操作关键参数对象（create/consume 必填，指纹绑定）"),
			paramsSummary: S("参数人类可读摘要（可选）"),
			timeoutMs: N("create 为有效期毫秒；wait 为单次等待窗口（默认 30000，上限 55000）"),
			reason: S("revoke 原因（可选）"),
			status: S("list 状态过滤"),
		},
		(store, p, signal) => runApproval(store, p, signal),
		options,
	);
}

export function createObservabilityTool(options: TaskToolsOptions): AgentTool<any> {
	return makeTool(
		"task_observability",
		"Observability",
		"任务可观测性：action=summary/export/trace/audit。由任务记录与日志聚合成功率/失败率/取消率/平均耗时/重试与恢复计数/错误分类；无真实数据（Token）标 unavailable 不虚构；可按时间范围与任务子树的筛选。",
		{
			action: ACTION,
			taskId: S("限定任务及子树（可选；trace/audit 必填）"),
			from: N("起始时间戳（毫秒）"), to: N("结束时间戳（毫秒）"),
			maxNodes: N("trace 节点上限（默认 200）"),
		},
		(store, p) => runObservability(store, p),
		options,
	);
}

/** 一次创建全部 20 个子工具（共享同一存储实例；推荐的装配方式） */
export function createTaskTools(options: TaskToolsOptions): Record<string, AgentTool<any>> {
	const store = resolveStore(options);
	const opts: TaskToolsOptions = { ...options, store };
	return {
		todo: createTodoTool(opts),
		ask: createAskTool(opts),
		log: createLogTool(opts),
		progress: createProgressTool(opts),
		status: createStatusTool(opts),
		dependency: createDependencyTool(opts),
		recovery: createRecoveryTool(opts),
		delegate: createDelegateTool(opts),
		definition: createDefinitionTool(opts),
		schedule: createScheduleTool(opts),
		branch: createBranchTool(opts),
		retry: createRetryTool(opts),
		timeout: createTimeoutTool(opts),
		cancellation: createCancellationTool(opts),
		idempotency: createIdempotencyTool(opts),
		checkpoint: createCheckpointTool(opts),
		context: createContextTool(opts),
		artifact: createArtifactTool(opts),
		approval: createApprovalTool(opts),
		observability: createObservabilityTool(opts),
	};
}
