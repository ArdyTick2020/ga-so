import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { assertExists, resolvePath, truncate } from "../../../other/foundation/fs-utils.ts";

export interface LsParams {
	path?: string;
	depth?: number;
	showHidden?: boolean;
	limit?: number;
}

const IGNORED_DIRS = new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	"coverage",
	".cache",
	".venv",
	"venv",
	"__pycache__",
	".next",
	".nuxt",
	".turbo",
	".mini-pi",
	".pi-agent",
	".screenshots",
	".trae",
]);

const COLLATOR = new Intl.Collator("zh-Hans-CN");

function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes}B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/** 列出目录结构：支持层级深度、隐藏文件过滤与条目上限，避免大目录刷屏 */
export function createLsTool(cwd: string): AgentTool<LsParams> {
	return {
		name: "ls",
		label: "List",
		description: "列出目录及子目录中的文件与文件夹结构。支持 depth（默认 2）与 limit（默认 200）。",
		parameters: {
			type: "object",
			properties: {
				path: { type: "string", description: "目标目录路径，默认当前工作目录" },
				depth: { type: "number", description: "向下遍历层级，默认 2，最大 5" },
				showHidden: { type: "boolean", description: "是否包含隐藏文件（点开头），默认 false" },
				limit: { type: "number", description: "最多返回的条目数，默认 200" },
			},
		},
		async execute(_id, params): Promise<AgentToolResult> {
			const target = resolvePath(params?.path ?? ".", cwd);
			assertExists(target);
			const stat = fs.statSync(target);
			if (!stat.isDirectory()) {
				return {
					content: [{ type: "text", text: `${path.relative(cwd, target) || "."} (${formatSize(stat.size)})` }],
					details: { path: target, entries: 1, truncated: false },
				};
			}

			const maxDepth = Math.min(Math.max(Math.floor(params?.depth ?? 2), 1), 5);
			const showHidden = Boolean(params?.showHidden);
			const limit = Math.min(Math.max(Math.floor(params?.limit ?? 200), 1), 1000);

			const lines: string[] = [];
			let totalSeen = 0;
			let truncated = false;

			const walk = (dir: string, currentDepth: number, indent: string): void => {
				if (currentDepth > maxDepth || truncated) return;
				let entries: fs.Dirent[];
				try {
					entries = fs.readdirSync(dir, { withFileTypes: true });
				} catch {
					return;
				}

				const filtered = entries.filter((entry) => {
					if (!showHidden && entry.name.startsWith(".")) return false;
					if (entry.isSymbolicLink()) return false;
					if (entry.isDirectory() && IGNORED_DIRS.has(entry.name) && path.resolve(dir, entry.name) !== target) {
						return false;
					}
					return entry.isDirectory() || entry.isFile();
				});

				filtered.sort((a, b) => {
					const ad = a.isDirectory() ? 0 : 1;
					const bd = b.isDirectory() ? 0 : 1;
					if (ad !== bd) return ad - bd;
					return COLLATOR.compare(a.name, b.name);
				});

				for (const entry of filtered) {
					if (lines.length >= limit) {
						truncated = true;
						return;
					}
					totalSeen += 1;
					const abs = path.join(dir, entry.name);
					if (entry.isDirectory()) {
						lines.push(`${indent}${entry.name}/`);
						if (currentDepth < maxDepth) walk(abs, currentDepth + 1, `${indent}  `);
					} else {
						let sizeText = "";
						try {
							sizeText = ` (${formatSize(fs.statSync(abs).size)})`;
						} catch {
							sizeText = "";
						}
						lines.push(`${indent}${entry.name}${sizeText}`);
					}
				}
			};

			walk(target, 1, "");
			const relRoot = path.relative(cwd, target).split(path.sep).join("/") || ".";
			const header = `[${relRoot}] ${lines.length} 项${truncated ? `（已按上限 ${limit} 截断，可缩小 path 或调小 depth）` : ""}`;
			const body = lines.length ? lines.join("\n") : "(空目录)";
			const clipped = truncate(`${header}\n${body}`);

			return {
				content: [{ type: "text", text: clipped.text }],
				details: { path: target, entries: totalSeen, truncated },
			};
		},
	};
}
