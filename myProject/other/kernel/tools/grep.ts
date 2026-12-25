import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { assertExists, isBinary, resolvePath, truncate } from "../../../other/foundation/fs-utils.ts";

export interface GrepParams {
	pattern: string;
	path?: string;
	glob?: string;
	ignoreCase?: boolean;
	context?: number;
	maxResults?: number;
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

const MAX_SCAN_FILES = 3000;
const MAX_FILE_BYTES = 1024 * 1024;

function compileGlob(glob?: string): RegExp | null {
	const raw = typeof glob === "string" ? glob.trim() : "";
	if (!raw) return null;
	const normalized = raw.replace(/\\/g, "/");
	const escaped = normalized
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*\*/g, "__GLOBSTAR__")
		.replace(/\*/g, "[^/]*")
		.replace(/\?/g, "[^/]")
		.replace(/__GLOBSTAR__/g, ".*");
	const anchored = normalized.includes("/") ? `^${escaped}$` : `(?:^|/)${escaped}$`;
	return new RegExp(anchored, "i");
}

function buildMatcher(pattern: string, ignoreCase: boolean): RegExp {
	const flags = ignoreCase ? "i" : "";
	try {
		return new RegExp(pattern, flags);
	} catch {
		return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
	}
}

/** 在工作区文件内按正则或关键词检索，返回带相对路径与精确行号的结果 */
export function createGrepTool(cwd: string): AgentTool<GrepParams> {
	return {
		name: "grep",
		label: "Grep",
		description:
			"在文件或目录中搜索匹配文本（支持正则），返回 `相对路径:行号: 内容`。适合定位符号定义、调用点与行号范围。",
		parameters: {
			type: "object",
			properties: {
				pattern: { type: "string", description: "搜索关键词或正则表达式" },
				path: { type: "string", description: "限定搜索的文件或目录，默认当前工作目录" },
				glob: { type: "string", description: "文件名或路径通配过滤，如 *.ts 或 src/**/*.tsx" },
				ignoreCase: { type: "boolean", description: "是否忽略大小写，默认 false" },
				context: { type: "number", description: "每处命中附带的上下文行数，默认 0，最大 5" },
				maxResults: { type: "number", description: "最多返回命中数，默认 100" },
			},
			required: ["pattern"],
		},
		async execute(_id, params): Promise<AgentToolResult> {
			const pattern = typeof params?.pattern === "string" ? params.pattern : "";
			if (!pattern) throw new Error("pattern 不能为空");

			const target = resolvePath(params?.path ?? ".", cwd);
			assertExists(target);

			const matcher = buildMatcher(pattern, Boolean(params?.ignoreCase));
			const globRe = compileGlob(params?.glob);
			const contextLines = Math.min(Math.max(Math.floor(params?.context ?? 0), 0), 5);
			const maxResults = Math.min(Math.max(Math.floor(params?.maxResults ?? 100), 1), 500);

			const files: string[] = [];
			const stat = fs.statSync(target);
			if (stat.isFile()) {
				files.push(target);
			} else if (stat.isDirectory()) {
				const walk = (dir: string, depth: number): void => {
					if (depth > 14 || files.length >= MAX_SCAN_FILES) return;
					let entries: fs.Dirent[];
					try {
						entries = fs.readdirSync(dir, { withFileTypes: true });
					} catch {
						return;
					}
					for (const entry of entries) {
						if (files.length >= MAX_SCAN_FILES) return;
						if (entry.isSymbolicLink()) continue;
						const abs = path.join(dir, entry.name);
						if (entry.isDirectory()) {
							if (entry.name.startsWith(".") || IGNORED_DIRS.has(entry.name)) continue;
							walk(abs, depth + 1);
						} else if (entry.isFile()) {
							const rel = path.relative(cwd, abs).split(path.sep).join("/");
							if (globRe && !globRe.test(rel)) continue;
							files.push(abs);
						}
					}
				};
				walk(target, 0);
			}

			const out: string[] = [];
			let matches = 0;
			let filesMatched = 0;
			let truncated = false;

			for (const file of files) {
				if (matches >= maxResults) {
					truncated = true;
					break;
				}
				let buf: Buffer;
				try {
					const st = fs.statSync(file);
					if (st.size > MAX_FILE_BYTES) continue;
					buf = fs.readFileSync(file);
				} catch {
					continue;
				}
				if (isBinary(buf)) continue;

				const rel = path.relative(cwd, file).split(path.sep).join("/") || path.basename(file);
				const lines = buf.toString("utf8").replace(/\r\n?/g, "\n").split("\n");
				let fileHit = false;

				for (let i = 0; i < lines.length; i += 1) {
					const line = lines[i] ?? "";
					matcher.lastIndex = 0;
					if (!matcher.test(line)) continue;
					if (!fileHit) {
						fileHit = true;
						filesMatched += 1;
					}
					matches += 1;

					if (contextLines > 0) {
						const from = Math.max(0, i - contextLines);
						const to = Math.min(lines.length - 1, i + contextLines);
						for (let j = from; j <= to; j += 1) {
							const sep = j === i ? ":" : "-";
							out.push(`${rel}:${j + 1}${sep} ${lines[j]}`);
						}
						out.push("--");
					} else {
						out.push(`${rel}:${i + 1}: ${line}`);
					}

					if (matches >= maxResults) {
						truncated = true;
						break;
					}
				}
			}

			const header = `[grep "${pattern}"] 命中 ${matches} 处（${filesMatched} 个文件，扫描 ${files.length} 个文件）${truncated ? "（已达上限截断）" : ""}`;
			const body = out.length ? out.join("\n") : "(无匹配内容)";
			const clipped = truncate(`${header}\n${body}`);

			return {
				content: [{ type: "text", text: clipped.text }],
				details: { matches, filesMatched, scannedFiles: files.length, truncated },
			};
		},
	};
}
