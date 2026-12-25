import * as fs from "node:fs";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { assertExists, isBinary, MAX_BYTES, MAX_LINES, resolvePath, truncate } from "../../../other/foundation/fs-utils.ts";
import type { ReadCache } from "../../../other/foundation/cache.ts";

export interface ReadParams {
	path: string;
	offset?: number; // 起始行（1 起）
	limit?: number; // 读取行数
}

export interface ReadToolOptions {
	/** 开启后在同一未裁剪上下文中拦截完全相同的重复读取，防止死循环爆窗 */
	dedupInContext?: boolean;
}

/** 与源码语义一致：带行号返回，便于 edit 精准定位 */
export function createReadTool(cwd: string, cache?: ReadCache, options?: ReadToolOptions): AgentTool<ReadParams> {
	return {
		name: "read",
		label: "Read",
		description:
			"读取文件内容，返回带行号的结果。支持 offset/limit 分页。大文件自动截断。",
		parameters: {
			type: "object",
			properties: {
				path: { type: "string", description: "文件路径，相对当前工作目录或绝对路径" },
				offset: { type: "number", description: "起始行号（从 1 开始），默认 1" },
				limit: { type: "number", description: "最多读取的行数" },
			},
			required: ["path"],
		},
		async execute(_id, params): Promise<AgentToolResult> {
			const file = resolvePath(params.path, cwd);
			assertExists(file);

			const cached = cache?.get(file);
			const raw = cached !== undefined ? Buffer.from(cached, "utf8") : fs.readFileSync(file);
			if (!cached) cache?.set(file, raw.toString("utf8"));
			if (isBinary(raw)) {
				throw new Error(`二进制文件不支持读取: ${file} (${raw.length} 字节)`);
			}

			const all = raw.toString("utf8").split("\n");
			const start = Math.max((params.offset ?? 1) - 1, 0);
			const end = params.limit ? Math.min(all.length, start + params.limit) : all.length;

			if (options?.dedupInContext && cache) {
				const check = cache.trackSlice(file, start + 1, end);
				if (check.duplicate) {
					return {
						content: [
							{
								type: "text",
								text: `[去重提示] ${file} 第 ${start + 1}-${end} 行（共 ${all.length} 行）内容自上次读取后未变化且仍在当前上下文中，请勿重复全文读取。请直接基于已读内容回答或修改，如需查看其他区段请用 grep 或更换 offset/limit。`,
							},
						],
						details: { path: file, totalLines: all.length, shown: 0, deduplicated: true },
					};
				}
			}

			const slice = all.slice(start, end);
			let body = slice.map((line, i) => `${start + i + 1}\t${line}`).join("\n");
			body = truncate(body, MAX_LINES, MAX_BYTES).text;

			const meta = `[${file}] ${all.length} 行，显示 ${start + 1}-${start + slice.length}`;
			return {
				content: [{ type: "text", text: `${meta}\n${body}` }],
				details: { path: file, totalLines: all.length, shown: slice.length },
			};
		},
	};
}
