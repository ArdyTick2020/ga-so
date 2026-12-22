/**
 * bin.ts — Write 的【唯一】Agent 入口（固定文件名，不得改名）。
 *
 * 设计约束（与 listf/grep/glob/read 同款惯例）：
 *   - Agent 只能 import 本文件；内部算法全部在 src/*，对外私有。
 *   - 本文件保持轻量：仅组装 AgentTool（schema/说明）并委派 runWrite，
 *     不在此实现任何写入算法。
 *
 * Write 的语义边界：整档创建 / 整档写入 / 整档覆盖；父目录自动创建；
 * 同文件并发写入经变更队列串行化；如需局部修改请使用其他专用工具
 * （本工具不承担局部替换职责）。
 *
 * 实现归属：编排 ./src/write-core.ts；队列 ./src/file-mutation-queue.ts；类型 ./abc.ts。
 */

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ReadCache } from "../../framework/foundation/cache.ts";
import type { WriteParams } from "./abc.ts";
import { runWrite } from "./src/write-core.ts";

/**
 * 创建 Write 工具。这是 Agent 加载 write 的唯一工厂（与既有 createWriteTool 同款约定，
 * 签名保持相容：注册点见 agent-factory.ts 的 createCodingTools）。
 * @param cwd 当前工作目录（相对路径的基准）
 * @param cache 可选 ReadCache（写入成功后使对应缓存失效）
 */
export function createWriteTool(cwd: string, cache?: ReadCache): AgentTool<WriteParams> {
	return {
		name: "write",
		label: "Write",
		description: "写入文件（完整覆盖写入）。目录不存在会自动创建；同文件多次写入串行执行。",
		parameters: {
			type: "object",
			properties: {
				path: { type: "string", description: "目标文件路径" },
				content: { type: "string", description: "完整文件内容" },
			},
			required: ["path", "content"],
		},
		async execute(_id: string, params: WriteParams, signal?: AbortSignal): Promise<AgentToolResult<any>> {
			return runWrite(params, cwd, cache, signal);
		},
	};
}
