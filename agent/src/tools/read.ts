import * as fs from "node:fs";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { assertExists, isBinary, MAX_BYTES, MAX_LINES, resolvePath, truncate } from "../utils/fs-utils.ts";
import type { ReadCache } from "../cache.ts";

export interface ReadParams {
	path: string;
	offset?: number; // 起始行（1 起）
	limit?: number; // 读取行数
}

/** 与源码语义一致：带行号返回，便于 edit 精准定位 */
export function createReadTool(cwd: string, cache?: ReadCache): AgentTool<ReadParams> {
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
			const end = params.limit ? start + params.limit : all.length;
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
