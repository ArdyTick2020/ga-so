/**
 * bin.ts — Glob 的【唯一】Agent 入口（固定文件名，不得改名）。
 *
 * 移植自 fast-glob v3.3.3（MIT，© 2021 Denis Malinochkin）。本工具回答
 * 「哪些文件或目录符合指定路径模式？」，与 grep（内容搜索）职责独立。
 *
 * 设计约束（来自 abc.ts / 任务书）：
 *   - Agent 只能 import 本文件；模式编译与遍历算法全部放在 src/*，对外私有。
 *   - 本文件保持轻量：仅做参数校验、cwd 解析、调用 runGlob，并把结果
 *     包装成框架规定的 AgentToolResult。任何业务算法都不在此实现。
 *
 * 实现归属：模式编译见 ./src/glob-match.ts；发现/遍历见 ./src/glob.ts；
 * 类型/接口见 ./abc.ts。
 */

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { assertExists, resolvePath, truncate } from "../../shares/fs-utils.ts";
import type { GlobParams } from "./abc.ts";
import { runGlob } from "./src/glob.ts";

/**
 * 创建 Glob 工具。这是 Agent 加载 glob 的唯一工厂（与 createListfTool 同款约定）。
 * @param cwd 当前工作目录（相对路径的基准）
 */
export function createGlobTool(cwd: string): AgentTool<GlobParams> {
	return {
		name: "glob",
		label: "Glob",
		description:
			"按路径模式查找文件或目录（移植自 fast-glob）。支持 *、**、?、字符组、brace 展开与 extglob，" +
			"多模式与否定模式、忽略模式、隐藏文件控制、符号链接跟随、大小写控制、最大深度与结果上限。" +
			"返回相对（或绝对）路径列表与类型（file/directory）。原生不支持 .gitignore 过滤。",
		parameters: {
			type: "object",
			properties: {
				pattern: { type: "string", description: "单个匹配模式，如 src/**/*.ts" },
				patterns: {
					type: "array",
					items: { type: "string" },
					description: "多个匹配模式（可含否定模式 !xxx）",
				},
				cwd: { type: "string", description: "搜索根目录，默认当前工作目录" },
				ignore: {
					type: ["string", "array"],
					items: { type: "string" },
					description: "排除模式（fast-glob ignore 选项）",
				},
				onlyFiles: { type: "boolean", description: "仅返回文件，默认 true" },
				onlyDirectories: { type: "boolean", description: "仅返回目录，默认 false" },
				absolute: { type: "boolean", description: "输出绝对路径，默认 false" },
				dot: { type: "boolean", description: "允许匹配点开头条目，默认 false" },
				followSymbolicLinks: {
					type: "boolean",
					description: "跟随符号链接目录，默认 false（fast-glob 默认 true，本工具为安全约定改默认）",
				},
				caseSensitive: { type: "boolean", description: "大小写敏感，默认 true" },
				unique: { type: "boolean", description: "结果去重，默认 true" },
				maxDepth: {
					type: "number",
					description: "最大深入层级（0=仅搜索根直接子项），默认无限",
				},
				maxResults: { type: "number", description: "最多返回条数，默认 1000，上限 10000" },
				timeout: { type: "number", description: "搜索超时（毫秒），默认 30000；超时返回部分结果" },
			},
		},
		async execute(_id, params, signal): Promise<AgentToolResult<any>> {
			const p = (params ?? {}) as GlobParams;
			const root = resolvePath(p.cwd ?? ".", cwd);
			assertExists(root);
			const result = await runGlob(cwd, p, signal);
			const clipped = truncate(result.text);
			return {
				content: [{ type: "text", text: clipped.text }],
				details: {
					matches: result.matches,
					count: result.count,
					truncated: result.truncated,
					timedOut: result.timedOut,
					config: result.config,
				},
			};
		},
	};
}
