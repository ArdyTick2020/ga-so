/**
 * Kernel 层规范：系统提示词模板契约（propmt-6 职责审计后保留，spec §5）。
 * 默认模板文本、片段特征提取、剧集摘要与模板管理器实现位于 other/kernel/prompt-template.ts。
 */
export interface PromptPlaceholderSpec {
	key: string;
	token: string;
	required: boolean;
	description: string;
}

export const PROMPT_PLACEHOLDERS: PromptPlaceholderSpec[] = [
	{
		key: "user_input",
		token: "{{user_input}}",
		required: true,
		description: "用户本轮输入的原始问题文本（保留原意，不做改写）",
	},
	{
		key: "task_recovery",
		token: "{{task_recovery}}",
		required: false,
		description: "任务中断或需要续接时注入的原目标、已完成步骤、中断点与待办列表",
	},
	{
		key: "retrieved_history",
		token: "{{retrieved_history}}",
		required: false,
		description: "系统按相关性与近期未完成优先级动态检索出的历史任务上下文",
	},
	{
		key: "external_dependencies",
		token: "{{external_dependencies}}",
		required: false,
		description: "本轮用户在输入框显式附加的文件、目录、代码片段与图片路径（与历史检索隔离）",
	},
];

export interface PromptTemplateConfig {
	template: string;
	updatedAt: string;
	isDefault: boolean;
}

export interface ExternalFileAttachment {
	path: string;
	name?: string;
	kind?: "file" | "folder";
}

export interface ExternalSelectionAttachment {
	path: string;
	name?: string;
	from: number;
	to: number;
	code: string;
}

export interface ExternalDependenciesInput {
	refs?: ExternalFileAttachment[];
	selections?: ExternalSelectionAttachment[];
	imagePaths?: string[];
	nonVisionImageNotice?: boolean;
}
