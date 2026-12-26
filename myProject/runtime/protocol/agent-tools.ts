/**
 * runtime/protocol/agent-tools.ts —— 本仓库全部 Agent 工具的默认装配（接入点）。
 *
 * 通过每个工具的 bin.ts 工厂（唯一公开入口，§三）创建工具实例并注册到
 * ToolRegistry；工具特有的事关协议语义的信息（截断/续取标记在 details 中的
 * 位置）在此处声明为 CompletionPolicy——协议核心不做跨工具硬编码。
 *
 * 覆盖（8 个工具包 / 26 个 AgentTool）：
 *   read / write / grep / glob / listf / pfetch / task_*（20 个子工具）。
 *
 * 依赖说明：本文件是「宿主装配层」，允许 import 工具 bin.ts 与其声明的可选
 * 依赖类型（ReadCache）；bin.ts 之外的工具内部文件一律不接触（§3.2）。
 */

import type { ReadCache } from "../../other/foundation/cache.ts";
import { createGlobTool } from "../../tools/glob/bin.ts";
import { createGrepTool } from "../../tools/grep/bin.ts";
import { createListfTool } from "../../tools/listf/bin.ts";
import { createPfetchTool } from "../../tools/pfetch/bin.ts";
import type { PfetchToolOptions } from "../../tools/pfetch/abc.ts";
import { createReadTool } from "../../tools/read/bin.ts";
import { createTaskStore, createTaskTools, type TaskToolsOptions } from "../../tools/task/bin.ts";
import { createWriteTool } from "../../tools/write/bin.ts";
import type { CompletionDecision } from "./tools.ts";
import { ToolRegistry, type ToolEntrypoint } from "./tools.ts";

/** 注册装配选项（全部可选部分有缺省；cwd 是路径类工具的相对路径基准）。 */
export interface AgentToolRegistryOptions {
	/** 工作目录（read/write/grep/glob/listf 的相对路径基准）。 */
	cwd: string;
	/** 读取缓存（写入后失效联动；不传则工具自身退化处理）。 */
	readCache?: ReadCache;
	/** read 嵌入者选项（单页上限等；透传 bin.ts）。 */
	readOptions?: Parameters<typeof createReadTool>[2];
	/** pfetch 选项（透传 bin.ts）。 */
	pfetchOptions?: PfetchToolOptions;
	/** task 工具群选项（存储目录等；测试必须传隔离 dataDir）。 */
	taskOptions?: TaskToolsOptions;
}

/** read 明细：truncated + next（续读 offset）→ partial+续取；无续读通道 → truncated。 */
function readCompletion(details: unknown): CompletionDecision {
	const d = (typeof details === "object" && details !== null ? details : {}) as { truncated?: unknown; next?: unknown };
	if (d.truncated === true) {
		if (typeof d.next === "number") return { completion: "partial", moreAvailable: true, continuation: String(d.next) };
		return { completion: "truncated" };
	}
	return { completion: "complete" };
}

/** glob/grep 明细：truncated → truncated（无续取通道）；timedOut → partial（部分结果）。 */
function scanCompletion(details: unknown): CompletionDecision {
	const d = (typeof details === "object" && details !== null ? details : {}) as { truncated?: unknown; timedOut?: unknown };
	if (d.timedOut === true) return { completion: "partial", moreAvailable: false };
	if (d.truncated === true) return { completion: "truncated" };
	return { completion: "complete" };
}

/** grep 明细嵌套在 stats 下。 */
function grepCompletion(details: unknown): CompletionDecision {
	const d = (typeof details === "object" && details !== null ? details : {}) as { stats?: unknown };
	return scanCompletion(d.stats);
}

/** pfetch 明细：truncated（maxChars 字符截断，无续取通道）→ truncated。 */
function pfetchCompletion(details: unknown): CompletionDecision {
	const d = (typeof details === "object" && details !== null ? details : {}) as { truncated?: unknown };
	return d.truncated === true ? { completion: "truncated" } : { completion: "complete" };
}

/**
 * 创建已装配本仓库全部 Agent 工具的注册表。
 * 一个进程装配一次；工具实例（含 task 共享存储）由本函数创建并持有。
 */
export function createAgentToolRegistry(options: AgentToolRegistryOptions): ToolRegistry {
	const registry = new ToolRegistry();
	const cwd = options.cwd;

	const register = (tool: ToolEntrypoint, completionPolicy?: (details: unknown) => CompletionDecision): void => {
		registry.register(tool, completionPolicy !== undefined ? { completionPolicy } : {});
	};

	register(createReadTool(cwd, options.readCache, options.readOptions), readCompletion);
	register(createWriteTool(cwd, options.readCache));
	register(createGrepTool(cwd), grepCompletion);
	register(createGlobTool(cwd), scanCompletion);
	register(createListfTool(cwd));
	register(createPfetchTool(options.pfetchOptions), pfetchCompletion);

	const taskTools = createTaskTools(options.taskOptions ?? {});
	for (const tool of Object.values(taskTools)) register(tool);

	return registry;
}

/** task 存储装配的透传（宿主需要独立管理存储生命周期时使用）。 */
export { createTaskStore };
