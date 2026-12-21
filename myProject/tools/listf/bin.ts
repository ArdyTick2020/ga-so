/**
 * bin.ts — Listf 的【唯一】Agent 入口（固定文件名，不得改名）。
 *
 * 移植自 Broot v1.63.0（MIT，© 2018 Canop）。Broot 是终端下的目录树浏览器，
 * 本工具把它的目录浏览能力（树形遍历 / 预算裁剪 / 过滤与忽略规则 / Git 状态 /
 * 排序与元数据 / 统计）暴露给 Agent，供其高效「浏览」大型仓库而不刷屏。
 *
 * 设计约束（来自 abc.ts / 任务书）：
 *   - Agent 只能 import 本文件；listf 的内部算法全部放在 src/*，对外私有。
 *   - 本文件保持轻量：仅做参数解析、路径解析、调用 runListf，并把结果
 *     包装成框架规定的 AgentToolResult。任何业务算法都不在此实现。
 *
 * 实现归属：runListf 见 ./src/listf.ts；类型/接口见 ./abc.ts。
 */

import * as path from "node:path";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { assertExists, resolvePath, truncate } from "../../shares/fs-utils.ts";
import type { ListfParams } from "./abc.ts";
import { runListf } from "./src/listf.ts";

/**
 * 创建 Listf 工具。这是 Agent 加载 listf 的唯一工厂（与 createLsTool 同款约定）。
 * @param cwd 当前工作目录（相对路径的基准）
 */
export function createListfTool(cwd: string): AgentTool<ListfParams> {
	return {
		name: "listf",
		label: "Browse (Broot)",
		description:
			"浏览目录树（移植自 Broot）。支持层级深度、隐藏文件、名称过滤、.gitignore 忽略、" +
			"Git 状态、大小/数量/时间元数据、按名称/大小/时间/数量/类型排序，以及预算裁剪（大目录不会刷屏）。" +
			"返回扁平的条目列表（含 depth 与 unlisted 标记，用于区分「已折叠/未扫描」与「空」）。",
		parameters: {
			type: "object",
			properties: {
				path: { type: "string", description: "目标目录路径，默认当前工作目录" },
				depth: {
					type: "number",
					description: "向下遍历层级；默认 2（Broot 本身不限，此处保留旧 listf 兼容值）",
				},
				showHidden: { type: "boolean", description: "是否包含隐藏文件/目录（点开头），默认 true" },
				limit: {
					type: "number",
					description: "最多返回的扁平条目数（展示预算）；超出部分以 unlisted 标记，默认 200",
				},
				onlyDirs: { type: "boolean", description: "仅显示目录，默认 false" },
				respectGitIgnore: { type: "boolean", description: "遵循 .gitignore/.ignore 忽略规则，默认 true" },
				sort: {
					type: "string",
					enum: ["name", "count", "date", "size", "typeDirsFirst", "typeDirsLast"],
					description: "排序方式（Broot Sort）：默认 name；count/date/size 仅显示一层",
				},
				showSizes: { type: "boolean", description: "显示文件/目录大小，默认 false" },
				showCounts: { type: "boolean", description: "显示文件/目录数量统计，默认 false" },
				showDates: { type: "boolean", description: "显示修改时间，默认 false" },
				showPermissions: { type: "boolean", description: "显示 Unix 权限字符串，默认 false" },
				showGit: { type: "boolean", description: "显示 Git 文件状态（修改/新增/删除/忽略等），默认 false" },
				gitFilter: { type: "boolean", description: "仅显示有 Git 状态（非 nul）的条目，默认 false" },
				pattern: { type: "string", description: "名称过滤模式（子串或正则）" },
				patternIsRegex: { type: "boolean", description: "是否按正则解释 pattern（否则子串），默认 false" },
				trimRoot: { type: "boolean", description: "裁剪根的直接子节点（默认 false：根的子项始终完整列出）" },
			},
		},
		async execute(_id, params): Promise<AgentToolResult> {
			const target = resolvePath(params?.path ?? ".", cwd);
			assertExists(target);
			const result = await runListf(target, (params ?? {}) as ListfParams);
			const clipped = truncate(result.text);
			return {
				content: [{ type: "text", text: clipped.text }],
				details: {
					root: result.root,
					entries: result.lines.length,
					stats: result.stats,
					config: result.config,
					lines: result.lines,
				},
			};
		},
	};
}
