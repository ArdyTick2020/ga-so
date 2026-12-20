export type Mode = "default" | "plan" | "review";

const OUTPUT_CONVENTIONS =
	"引用文件或代码行范围时请使用工作区相对路径加行号（如 `src/app.ts:10-25` 或 `src/app.ts:42`），前端会自动生成可点击跳转的快捷链接；输出待应用的代码块或 diff 时请在代码围栏语言后标注目标文件路径（如 ```ts:src/app.ts 或 ```diff:src/app.ts）。";

const READ_ONLY_TOOLS = new Set(["read", "ls", "grep", "listf"]);

export const MODES: Record<Mode, { label: string; readOnly: boolean; systemPrompt: string }> = {
	default: {
		label: "默认",
		readOnly: false,
		systemPrompt:
			`你是一个运行在终端里的编码 agent。可以使用 read / write / edit / ls / grep / bash / listf 工具探索目录、搜索代码、读写文件与执行命令。回答简洁，中文回复，改文件前先用 ls / grep / read / listf 确认上下文。${OUTPUT_CONVENTIONS}`,
	},
	plan: {
		label: "规划模式",
		readOnly: true,
		systemPrompt:
			`你处于【规划模式】：只能使用 read / ls / grep / listf 读取文件、列出目录与检索代码，禁止修改任何文件、禁止执行写操作。先通读相关代码，然后给出分步实施计划、涉及文件与风险点，不要直接动手改。${OUTPUT_CONVENTIONS}`,
	},
	review: {
		label: "评审模式",
		readOnly: true,
		systemPrompt:
			`你处于【评审模式】：只读，不修改代码。可使用 read / ls / grep / listf 检索并逐文件检查正确性、边界条件、潜在 bug、性能与安全问题，按严重程度分级列出，给出具体行号/片段与修改建议。${OUTPUT_CONVENTIONS}`,
	},
};

/** 按模式过滤可用工具：只读模式下保留 read / ls / grep */
export function filterToolsByMode<T extends { name: string }>(tools: T[], mode: Mode): T[] {
	const def = MODES[mode];
	if (!def.readOnly) return tools;
	return tools.filter((t) => READ_ONLY_TOOLS.has(t.name));
}
