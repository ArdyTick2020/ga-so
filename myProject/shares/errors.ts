/**
 * shares —— 统一异常体系（configuration / protocol / model 等模块共用）。
 *
 * 设计依据（propmt-8 §7.2/§7.3）：
 * - 轻量错误类，不做复杂异常框架；
 * - 区分提示类（recoverable：用户修复配置/输入后可重试）与阻断类（fatal：Runtime
 *   无法继续执行的必要条件不满足）；
 * - 统一错误信息格式：[错误码] + Module/Severity/Location/Path/Message（+ Hint）；
 * - 敏感信息（API Key、密码、Token）绝不写入错误内容或日志——校验层负责在
 *   message/details 中省略敏感值（本文件只提供约定与格式化，不主动脱敏业务内容）。
 *
 * 依赖方向：本文件不依赖任何业务模块（share 不反向依赖业务模块，§8）。
 */

/** 错误所属模块标识（模块名约定见各模块文件头）。 */
export type AgentErrorModule = "configuration" | "protocol" | "model" | "share" | string;

/**
 * 严重程度：
 * - "fatal"：阻断类——Runtime 无法继续执行（.agent 缺失、主配置缺失/冲突、
 *   关键初始化失败等）；
 * - "recoverable"：提示类——用户修复配置或输入后可重试（未知 Key、字段类型
 *   错误、参数不符合约束等）。
 */
export type AgentErrorSeverity = "fatal" | "recoverable";

/** 统一异常。message 继承 Error 以兼容既有 throw/Error 语义与栈追踪。 */
export class AgentError extends Error {
	readonly module: AgentErrorModule;
	readonly severity: AgentErrorSeverity;
	/** 错误码：大写下划线，模块内唯一（如 CONFIG_UNKNOWN_KEY）。 */
	readonly code: string;
	/** 配置文件或数据来源位置（显示用相对路径，如 .agent/agent.config.yml）。 */
	readonly location?: string;
	/** 错误字段/节点的配置路径（如 model.apiKey；非配置类错误可省略）。 */
	readonly path?: string;
	/** 面向用户的修复提示（提示类错误应尽量给出）。 */
	readonly hint?: string;

	constructor(init: {
		module: AgentErrorModule;
		code: string;
		severity: AgentErrorSeverity;
		message: string;
		location?: string;
		path?: string;
		hint?: string;
	}) {
		super(init.message);
		this.name = "AgentError";
		this.module = init.module;
		this.code = init.code;
		this.severity = init.severity;
		this.location = init.location;
		this.path = init.path;
		this.hint = init.hint;
	}

	/** 阻断类错误（Runtime 无法继续）。 */
	get isBlocking(): boolean {
		return this.severity === "fatal";
	}

	/** 统一格式化输出（§7.3 错误信息规范）。 */
	format(): string {
		const lines: string[] = [];
		lines.push(`[${this.code}]`);
		lines.push(`Module: ${this.module}`);
		lines.push(`Severity: ${this.severity === "fatal" ? "FATAL" : "RECOVERABLE"}`);
		if (this.location !== undefined) lines.push(`Location: ${this.location}`);
		if (this.path !== undefined) lines.push(`Path: ${this.path}`);
		lines.push(`Message: ${this.message}`);
		if (this.hint !== undefined) lines.push(`Hint: ${this.hint}`);
		return lines.join("\n");
	}
}

/** 构造阻断类错误（Runtime 无法继续执行）。 */
export function fatal(
	module: AgentErrorModule,
	code: string,
	message: string,
	opts: { location?: string; path?: string; hint?: string } = {},
): AgentError {
	return new AgentError({ module, code, severity: "fatal", message, ...opts });
}

/** 构造提示类错误（用户修复后可重试）。 */
export function recoverable(
	module: AgentErrorModule,
	code: string,
	message: string,
	opts: { location?: string; path?: string; hint?: string } = {},
): AgentError {
	return new AgentError({ module, code, severity: "recoverable", message, ...opts });
}

/**
 * 把多个校验问题聚合为一条阻断错误（用于配置校验：一次性报告全部问题，
 * 每个问题单独定位到具体字段，§5.5）。
 * issues 为空时返回 undefined（调用方据此跳过抛错）。
 */
export function aggregateErrors(module: AgentErrorModule, code: string, issues: readonly AgentError[], location?: string): AgentError | undefined {
	if (issues.length === 0) return undefined;
	const header = issues.length === 1 ? "1 个配置问题：" : `${issues.length} 个配置问题：`;
	const details = issues.map((e) => {
		const loc = e.path !== undefined ? `  - [${e.path}] ${e.message}` : `  - ${e.message}`;
		return e.hint !== undefined ? `${loc}（${e.hint}）` : loc;
	});
	return new AgentError({
		module,
		code,
		severity: "fatal",
		message: header + "\n" + details.join("\n"),
		location,
	});
}

/** 运行时类型守卫：判断未知错误对象是否为 AgentError。 */
export function isAgentError(err: unknown): err is AgentError {
	return err instanceof AgentError;
}

/**
 * 从任意抛出值提取人类可读消息（catch 边界统一使用，避免把非 Error 值
 * 直接插值成 "[object Object]"）。
 */
export function errorMessage(err: unknown): string {
	if (err instanceof Error) return err.message;
	if (typeof err === "string") return err;
	return JSON.stringify(err);
}
