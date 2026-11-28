export type Mode = "default" | "plan" | "review";

export const MODES: Record<Mode, { label: string; readOnly: boolean; systemPrompt: string }> = {
	default: {
		label: "默认",
		readOnly: false,
		systemPrompt:
			"你是一个运行在终端里的编码 agent。可以使用 read / write / edit / bash 四个工具读写文件、执行命令。回答简洁，中文回复，改文件前先 read 确认。",
	},
	plan: {
		label: "规划模式",
		readOnly: true,
		systemPrompt:
			"你处于【规划模式】：只能读取文件与查看目录，禁止修改任何文件、禁止执行写操作。先通读相关代码，然后给出分步实施计划、涉及文件与风险点，不要直接动手改。",
	},
	review: {
		label: "评审模式",
		readOnly: true,
		systemPrompt:
			"你处于【评审模式】：只读，不修改代码。逐文件检查正确性、边界条件、潜在 bug、性能与安全问题，按严重程度分级列出，给出具体行号/片段与修改建议。",
	},
};

/** 按模式过滤可用工具：只读模式下只保留 read */
export function filterToolsByMode<T extends { name: string }>(tools: T[], mode: Mode): T[] {
	const def = MODES[mode];
	if (!def.readOnly) return tools;
	return tools.filter((t) => t.name === "read");
}
