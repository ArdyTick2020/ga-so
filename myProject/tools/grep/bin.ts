/**
 * bin.ts — Grep 的【唯一】Agent 入口（固定文件名，不得改名）。
 *
 * 内容搜索移植自 ripgrep 15.1.0（搜索流程/过滤/上下文/计数，Unlicense/MIT）
 * 与 RE2JS（le0pard/re2js，commit 56070750，MIT；线性时间正则引擎，内嵌于 src/re2js/）。
 * 本工具回答「哪些文件的内容符合指定搜索条件？」，与 glob（路径模式发现）职责独立。
 *
 * 设计约束（来自 abc.ts / 任务书）：
 *   - Agent 只能 import 本文件；引擎适配、遍历与搜索算法全部放在 src/*，对外私有。
 *   - 本文件保持轻量：仅做参数校验、路径解析、调用 runGrep，并把结果
 *     包装成框架规定的 AgentToolResult。任何业务算法都不在此实现。
 *   - 不支持的正则语法（预查、反向引用等）由适配层明确抛错，绝不降级为 JS RegExp。
 *
 * 实现归属：runGrep 见 ./src/grep.ts；RE2JS 适配见 ./src/re2-adapter.ts；
 * 忽略规则见 ./src/ignore.ts；类型/接口见 ./abc.ts。
 */

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { assertExists, resolvePath, truncate } from "../../shares/fs-utils.ts";
import type { GrepParams } from "./abc.ts";
import { runGrep } from "./src/grep.ts";

/**
 * 创建 Grep 工具。这是 Agent 加载 grep 的唯一工厂（与 createListfTool 同款约定）。
 * @param cwd 当前工作目录（相对路径的基准）
 */
export function createGrepTool(cwd: string): AgentTool<GrepParams> {
	return {
		name: "grep",
		label: "Grep",
		description:
			"在文件或目录中搜索内容（ripgrep 流程 + RE2 线性时间正则，RE2JS 引擎）。支持字面量、大小写不敏感、全词、" +
			"多行匹配、反向匹配、捕获组/命名组、上下文行、三种输出模式（内容/文件列表/计数）、" +
			".gitignore/.ignore/.rgignore 过滤、文件类型与 include/exclude 过滤、深度与结果上限、超时与取消。" +
			"不支持 lookahead 与反向引用（会明确报错）。返回 path:line:内容 及结构化 matches（含列号与字节偏移）。",
		parameters: {
			type: "object",
			properties: {
				pattern: { type: "string", description: "搜索模式（正则；literal=true 时为字面量），如 \\bfoo\\s+bar\\b" },
				path: { type: "string", description: "搜索目标（文件或目录），默认当前工作目录" },
				paths: {
					type: "array",
					items: { type: "string" },
					description: "多个搜索目标（与 path 合并，重复文件去重）",
				},
				literal: { type: "boolean", description: "按字面字符串搜索，默认 false" },
				ignoreCase: { type: "boolean", description: "忽略大小写，默认 false" },
				wholeWord: { type: "boolean", description: "全词匹配（两侧非词字符），默认 false" },
				multiline: { type: "boolean", description: "多行匹配（模式可跨行），默认 false" },
				invertMatch: { type: "boolean", description: "反向匹配（输出未命中的行），默认 false" },
				include: {
					type: ["string", "array"],
					items: { type: "string" },
					description: "包含的路径模式（子集 glob：* ** ? [...]）",
				},
				exclude: {
					type: ["string", "array"],
					items: { type: "string" },
					description: "排除的路径模式（子集 glob）",
				},
				fileType: { type: "string", description: "ripgrep --type 风格文件类型，如 ts/rust/py/json" },
				beforeContext: { type: "number", description: "匹配前上下文行数，默认 0" },
				afterContext: { type: "number", description: "匹配后上下文行数，默认 0" },
				context: { type: "number", description: "前后上下文行数（before/afterContext 未设时生效），默认 0" },
				maxResults: { type: "number", description: "最多命中数，默认 100，上限 5000" },
				maxDepth: { type: "number", description: "最大深入层级（0=仅搜索根直接子项），默认无限" },
				timeout: { type: "number", description: "搜索超时毫秒，默认 30000；超时返回部分结果" },
				outputMode: {
					type: "string",
					enum: ["content", "files", "count"],
					description: "输出模式：content 内容 / files 仅路径 / count 每文件计数；默认 content",
				},
				hidden: { type: "boolean", description: "包含隐藏文件/目录（.git 恒跳过），默认 false" },
				followSymlinks: { type: "boolean", description: "跟随符号链接目录，默认 false" },
				respectIgnore: {
					type: "boolean",
					description: "遵循 .ignore/.rgignore 与 git 仓库内的 .gitignore，默认 true",
				},
			},
			required: ["pattern"],
		},
		async execute(_id, params, signal): Promise<AgentToolResult<any>> {
			const p = (params ?? {}) as GrepParams;
			const targets: string[] = [];
			if (p.path !== undefined) targets.push(p.path);
			if (Array.isArray(p.paths)) targets.push(...p.paths);
			if (targets.length === 0) targets.push(".");
			for (const t of targets) assertExists(resolvePath(t, cwd));
			const result = await runGrep(cwd, p, signal);
			const clipped = truncate(result.text);
			return {
				content: [{ type: "text", text: clipped.text }],
				details: {
					matches: result.matches,
					lines: result.lines,
					files: result.files,
					fileCounts: result.fileCounts,
					stats: result.stats,
					errors: result.errors,
					config: result.config,
				},
			};
		},
	};
}
