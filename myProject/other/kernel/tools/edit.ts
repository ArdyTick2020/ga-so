import * as fs from "node:fs";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { assertExists, resolvePath } from "../../../other/foundation/fs-utils.ts";
import type { ReadCache } from "../../../other/foundation/cache.ts";

export interface EditParams {
	path: string;
	oldText: string;
	newText: string;
	replaceAll?: boolean;
}

/** 精确字符串替换；默认要求唯一匹配，避免误改 */
export function createEditTool(cwd: string, cache?: ReadCache): AgentTool<EditParams> {
	return {
		name: "edit",
		label: "Edit",
		description:
			"在文件中把 oldText 精确替换为 newText。默认要求 oldText 在文件中唯一出现；需要全量替换时传 replaceAll=true。",
		parameters: {
			type: "object",
			properties: {
				path: { type: "string", description: "目标文件路径" },
				oldText: { type: "string", description: "要被替换的原文（必须精确匹配，含缩进）" },
				newText: { type: "string", description: "替换后的新文本" },
				replaceAll: { type: "boolean", description: "是否替换所有出现位置，默认 false" },
			},
			required: ["path", "oldText", "newText"],
		},
		async execute(_id, params): Promise<AgentToolResult> {
			const file = resolvePath(params.path, cwd);
			assertExists(file);

			const before = fs.readFileSync(file, "utf8");
			const count = before.split(params.oldText).length - 1;

			if (count === 0) {
				throw new Error(`在 ${file} 中未找到要替换的文本。请先用 read 确认原文（含缩进与空白）。`);
			}
			if (count > 1 && !params.replaceAll) {
				throw new Error(`要替换的文本在 ${file} 中出现 ${count} 次，存在歧义。请提供更多上下文使其唯一，或传 replaceAll=true。`);
			}

			const after = params.replaceAll ? before.split(params.oldText).join(params.newText) : before.replace(params.oldText, params.newText);
			// 保持原文件编码换行风格：不做额外处理，按内容原样写回
			fs.writeFileSync(file, after, "utf8");
			cache?.invalidate(file);

			return {
				content: [{ type: "text", text: `已修改 ${file}，替换 ${params.replaceAll ? count : 1} 处` }],
				details: { path: file, replacements: params.replaceAll ? count : 1 },
			};
		},
	};
}
