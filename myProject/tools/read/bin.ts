/**
 * bin.ts — Read 的【唯一】Agent 入口（固定文件名，不得改名）。
 *
 * 设计约束（与 listf/grep/glob 同款惯例）：
 *   - Agent 只能 import 本文件；内部算法全部在 src/*，对外私有。
 *   - 本文件保持轻量：仅组装 AgentTool（schema/说明）并委派 runRead，
 *     不在此实现任何业务算法。
 *
 * 移植/参考来源：Pi coding-agent read.ts（MIT）、OpenCode read-filesystem.ts（MIT）、
 * officeParser（MIT，可选软依赖）。逐项映射与差异见 COMPLIANCE.md。
 *
 * 实现归属：编排 ./src/read-core.ts；选行 ./src/streaming.ts；
 * Office 渲染 ./src/office-read.ts；媒体侦测 ./src/media.ts；
 * 裁剪工具 ./src/truncate.ts；类型 ./abc.ts。
 */

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ReadCache } from "../../framework/foundation/cache.ts";
import type { ReadParams, ReadToolOptions } from "./abc.ts";
import { runRead } from "./src/read-core.ts";

/**
 * 创建 Read 工具。这是 Agent 加载 read 的唯一工厂（与既有 createReadTool 同款约定，
 * 签名保持相容：注册点见 agent-factory.ts 的 createCodingTools 换入处）。
 * @param cwd 当前工作目录（相对路径的基准）
 * @param cache 可选 ReadCache（小文件内容缓存与上下文切片去重；也可不传）
 * @param options 嵌入者选项（dedupInContext / 单页上限 / office 解析器注入）
 */
export function createReadTool(cwd: string, cache?: ReadCache, options?: ReadToolOptions): AgentTool<ReadParams> {
	const opts: ReadToolOptions = options ?? {};
	if (opts.maxLines !== undefined && (!Number.isInteger(opts.maxLines) || opts.maxLines <= 0)) {
		throw new Error("createReadTool: maxLines 必须为正整数");
	}
	if (opts.maxBytes !== undefined && (!Number.isInteger(opts.maxBytes) || opts.maxBytes <= 0)) {
		throw new Error("createReadTool: maxBytes 必须为正整数");
	}

	return {
		name: "read",
		label: "Read",
		description:
			"读取文件内容，返回带行号的结果。支持 offset/limit 分页；大文件自动分页截断并给出续读 offset；" +
			"图片以附件返回；DOCX/XLSX/PPTX/PDF/ODF/RTF 等结构化文件以保持结构的行返回（需可选依赖 officeparser）。",
		parameters: {
			type: "object",
			properties: {
				path: { type: "string", description: "文件路径，相对当前工作目录或绝对路径" },
				offset: { type: "number", description: "起始行号（从 1 开始），默认 1" },
				limit: { type: "number", description: "最多读取的行数（正整数）" },
			},
			required: ["path"],
		},
		async execute(_id: string, params: ReadParams, signal?: AbortSignal): Promise<AgentToolResult<any>> {
			return runRead(params, cwd, cache, opts, signal);
		},
	};
}
