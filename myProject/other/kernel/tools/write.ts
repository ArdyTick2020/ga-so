import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { resolvePath } from "../../../other/foundation/fs-utils.ts";
import type { ReadCache } from "../../../other/foundation/cache.ts";

export interface WriteParams {
	path: string;
	content: string;
}

export function createWriteTool(cwd: string, cache?: ReadCache): AgentTool<WriteParams> {
	return {
		name: "write",
		label: "Write",
		description: "写入文件（覆盖）。目录不存在会自动创建。",
		parameters: {
			type: "object",
			properties: {
				path: { type: "string", description: "目标文件路径" },
				content: { type: "string", description: "完整文件内容" },
			},
			required: ["path", "content"],
		},
		async execute(_id, params): Promise<AgentToolResult> {
			const file = resolvePath(params.path, cwd);
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, params.content, "utf8");
			cache?.invalidate(file);
			const lines = params.content.split("\n").length;
			return {
				content: [{ type: "text", text: `已写入 ${file}（${lines} 行，${Buffer.byteLength(params.content)} 字节）` }],
				details: { path: file, bytes: Buffer.byteLength(params.content), lines },
			};
		},
	};
}
