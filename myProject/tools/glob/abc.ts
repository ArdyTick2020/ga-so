/**
 * abc.ts — Glob 开发者私有抽象与接口规范（固定文件，不得改名）。
 *
 * 使用者：开发者（不是 Agent）。Agent 只能通过 bin.ts 使用 glob。
 *
 * 本文件只定义 Glob 专属的：
 *   - 数据模型（匹配结果 / 结果类型）
 *   - 参数与配置规范
 *   - 模式编译 / 任务分组 / 目录遍历的策略接口
 *   - 对外公开的执行入口 runGlob / runGlobSync / globStream
 *
 * 移植来源：fast-glob v3.3.3（commit 48687898dd26d4e935a0e5ecf6720e7c5aeac15d，
 * MIT License，© 2021 Denis Malinochkin）。模式匹配语义与 micromatch/picomatch 一致，
 * 任务生成与静态/动态分流参考 fast-glob 的 managers/tasks.ts 与 providers/*。
 * 对应 fast-glob 原始模块：
 *   - src/settings.ts（Options 默认值）            → GlobConfig 默认值
 *   - src/managers/tasks.ts（generate/分组）        → src/glob.ts 任务分组
 *   - src/utils/pattern.ts（brace 展开/静态判定）   → src/glob-match.ts
 *   - src/providers/matchers/*（micromatch 匹配）   → src/glob-match.ts 编译器
 *   - src/readers/*（同步/异步/流式读取）            → src/glob.ts 三种执行方式
 *
 * 注意：本文件不实现任何算法，只声明类型/接口/公开入口；具体实现见 src/*。
 */

/** 匹配条目的类型（按需 stat：普通条目由 Dirent 给出，仅符号链接需额外 stat） */
export type GlobEntryType = "file" | "directory" | "other";

/** Agent 可调用的参数（默认值与 fast-glob Settings 对齐，例外见 README） */
export interface GlobParams {
	/** 单个匹配模式（与 patterns 二选一或同时使用，合并） */
	pattern?: string;
	/** 多个匹配模式（支持否定模式 !pattern） */
	patterns?: string[];
	/** 搜索根目录（相对路径以工具 cwd 为基准）；默认 cwd */
	cwd?: string;
	/** 显式排除模式（fast-glob 的 ignore 选项原生行为；glob 不原生支持 .gitignore） */
	ignore?: string | string[];
	/** 仅返回文件（fast-glob 默认 true；onlyDirectories=true 时强制 false） */
	onlyFiles?: boolean;
	/** 仅返回目录（fast-glob 默认 false） */
	onlyDirectories?: boolean;
	/** 输出绝对路径（fast-glob 默认 false） */
	absolute?: boolean;
	/** 允许 * / ? 等匹配以点开头的条目（fast-glob 默认 false） */
	dot?: boolean;
	/**
	 * 是否跟随符号链接目录向下遍历（fast-glob 默认 true）。
	 * 本工具默认 false（Agent 安全约定：避免符号链接逃逸搜索根）；显式 true 时启用
	 * realpath 环检测。此项为明确记录的默认值差异，见 COMPLIANCE.md。
	 */
	followSymbolicLinks?: boolean;
	/** 大小写敏感匹配（fast-glob 默认 true） */
	caseSensitive?: boolean;
	/** 结果按绝对路径去重（fast-glob 默认 true） */
	unique?: boolean;
	/** 最大深入层级：以模式静态基目录为原点，0 表示仅基目录直接子项；不设为无限 */
	maxDepth?: number;
	/** 最多返回条目数；超出截断并在结果中标记 truncated */
	maxResults?: number;
	/** 搜索超时（毫秒）；超时返回部分结果并标记 timedOut（不抛错） */
	timeout?: number;
}

/** 合并校验后的运行配置 */
export interface GlobConfig {
	cwd: string;
	onlyFiles: boolean;
	onlyDirectories: boolean;
	absolute: boolean;
	dot: boolean;
	followSymbolicLinks: boolean;
	caseSensitive: boolean;
	unique: boolean;
	maxDepth: number; // Infinity 表示无限
	maxResults: number;
	timeoutMs: number;
}

/** 一条匹配结果 */
export interface GlobMatch {
	/** 输出路径：absolute=true 时为绝对路径，否则为相对 cwd 的 posix 路径 */
	path: string;
	/** 绝对路径（posix 风格归一化在 Windows 上同样以 / 分隔逻辑路径） */
	absolutePath: string;
	type: GlobEntryType;
}

export interface GlobResult {
	matches: GlobMatch[];
	count: number;
	/** 是否因 maxResults 截断（与 timedOut 区分） */
	truncated: boolean;
	/** 是否因 timeout 停止（返回部分结果） */
	timedOut: boolean;
	config: GlobConfig;
	/** Agent 友好的文本输出 */
	text: string;
}

/** 模式编译选项（src/glob-match.ts 实现） */
export interface GlobMatchOptions {
	caseSensitive: boolean;
	dot: boolean;
}

/**
 * 匹配器接口：把（已展开 brace 的）模式编译为正则并测试候选路径。
 * 候选路径必须先归一化为 posix 分隔（见 src/glob.ts）。
 */
export interface GlobMatcher {
	pattern: string;
	test(candidate: string): boolean;
}

/**
 * Glob 任务（对应 fast-glob managers/tasks.ts 的 Task）：
 * 按静态基目录分组，同一基目录的模式合并为一次遍历。
 */
export interface GlobTask {
	/** 静态基目录（绝对文件系统路径） */
	base: string;
	/** 该基目录下要匹配的正模式（已展开 brace） */
	patterns: string[];
}

export class GlobPatternError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "GlobPatternError";
	}
}
