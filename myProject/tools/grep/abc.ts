/**
 * abc.ts — Grep 开发者私有抽象与接口规范（固定文件，不得改名）。
 *
 * 使用者：开发者（不是 Agent）。Agent 只能通过 bin.ts 使用 grep。
 *
 * 本文件只定义 Grep 专属的：
 *   - 数据模型（匹配项 / 文件输出行 / 搜索统计）
 *   - 参数与配置规范（含偏移单位的明确定义）
 *   - 正则引擎适配 / 文件遍历 / 忽略匹配的策略接口
 *   - 对外公开的执行入口 runGrep
 *
 * 移植来源：
 *   - 正则引擎：RE2JS（le0pard/re2js，commit 56070750ce66944821f802cf4b5cf14408a073ba，
 *     package.json version 2.11.0，MIT，© 2023 Oleksii Vasyliev）
 *     —— Go regexp / Rust regex 的线性时间自动机语义在 JS 中的移植（DFA/NFA）。
 *     原样内嵌于 src/re2js/（含 LICENSE），本工具的 src/re2-adapter.ts 为其 TS 适配层。
 *   - 搜索流程与过滤规则：ripgrep 15.1.0（commit af60c2de9d85e7f3d81c78601669468cf02dabab，
 *     Unlicense / MIT 二选一，© Andrew Gallant 等）
 *     —— crates/ignore（.gitignore/.ignore/.rgignore、隐藏文件、require_git）、
 *        crates/searcher（流式逐行、多行、上下文、计数）、crates/ignore/default_types.rs（文件类型表子集）。
 *   - 忽略规则匹配：沿用 listf 已验证的逐目录链式 gitignore 语义实现并扩展 .rgignore。
 *
 * 偏移单位（不得混用，三者同时报告）：
 *   - column / endColumn：1 起始的 UTF-16 码元列（JS 字符串索引语义），相对所在行行首。
 *   - charOffset：匹配起点在文件全文（解码后文本）中的 UTF-16 码元偏移，0 起始。
 *   - byteOffset：匹配起点在文件中的 UTF-8 字节偏移，0 起始；对合法 UTF-8 精确，
 *     对非法字节序列按解码后文本重新编码计（见 src/grep.ts 说明）。
 *
 * 注意：本文件不实现任何算法，只声明类型/接口/公开入口；具体实现见 src/*。
 */

/** 输出模式（对应 ripgrep 的默认内容输出 / -l / -c） */
export type GrepOutputMode = "content" | "files" | "count";

/** Agent 可调用的参数（默认值定义见 src/grep.ts 的 resolveGrepConfig） */
export interface GrepParams {
	/** 搜索模式（正则或字面量，见 literal）；必填非空；多模式可用 | 组合 */
	pattern: string;
	/** 单个搜索目标（文件或目录），默认 cwd */
	path?: string;
	/** 多个搜索目标（与 path 合并；重复文件自动去重） */
	paths?: string[];
	/** 按字面字符串搜索（RE2JS.quote 转义），默认 false */
	literal?: boolean;
	/** 大小写不敏感，默认 false */
	ignoreCase?: boolean;
	/** 全词匹配（匹配两侧不是 Unicode 词字符），默认 false */
	wholeWord?: boolean;
	/** 多行匹配：模式可跨行匹配整文件，默认 false（逐行流式） */
	multiline?: boolean;
	/** 反向匹配：输出不匹配的行（多行模式为未被任何匹配覆盖的行），默认 false */
	invertMatch?: boolean;
	/** 包含的路径模式（子集 glob：* ** ? [...]，不含 brace/extglob；见 src/filter-glob.ts） */
	include?: string[];
	/** 排除的路径模式（子集 glob 语义同上） */
	exclude?: string[];
	/** ripgrep --type 风格文件类型名（子集表见 src/file-types.ts；未知类型报错） */
	fileType?: string;
	/** 命中前上下文行数（与 context 的关系见 resolveGrepConfig），默认 0 */
	beforeContext?: number;
	/** 命中后上下文行数，默认 0 */
	afterContext?: number;
	/** 命中前后上下文行数（beforeContext/afterContext 未设时生效），默认 0 */
	context?: number;
	/** 最多命中数（匹配项计数，不含上下文行），默认 100，上限 5000 */
	maxResults?: number;
	/** 最大深入层级：以每个搜索根为原点，0 表示仅根目录直接子项；不设无限 */
	maxDepth?: number;
	/** 搜索超时毫秒，默认 30000；超时返回部分结果并标记 timedOut */
	timeout?: number;
	/** 输出模式，默认 content */
	outputMode?: GrepOutputMode;
	/** 是否包含隐藏文件/目录（.git 目录恒跳过），默认 false */
	hidden?: boolean;
	/** 是否跟随符号链接，默认 false */
	followSymlinks?: boolean;
	/** 是否遵循 .ignore/.rgignore 与 git 仓库内的 .gitignore，默认 true */
	respectIgnore?: boolean;
}

/** 合并校验后的运行配置 */
export interface GrepConfig {
	literal: boolean;
	ignoreCase: boolean;
	wholeWord: boolean;
	multiline: boolean;
	invertMatch: boolean;
	fileType?: string;
	beforeContext: number;
	afterContext: number;
	maxResults: number;
	maxDepth: number; // Infinity 表示无限
	timeoutMs: number;
	outputMode: GrepOutputMode;
	hidden: boolean;
	followSymlinks: boolean;
	respectIgnore: boolean;
}

/** 一条匹配（机器可读，details.matches） */
export interface GrepMatch {
	/** 相对工具 cwd 的 posix 路径 */
	path: string;
	/** 起始行号（1 起始） */
	line: number;
	/** 起始列（1 起始，UTF-16 码元，相对行首） */
	column: number;
	/** 结束行号（多行匹配时 > line；单行匹配等于 line） */
	endLine: number;
	/** 结束列（1 起始、排他语义的下一字符列，UTF-16 码元，相对结束行行首） */
	endColumn: number;
	/** 匹配文本本身（可能含换行符，归一化为 \n） */
	text: string;
	/** 起始行整行文本（不含行尾换行；上下文行见 details.lines） */
	lineText: string;
	/** 捕获组 1..n 的文本（未参与匹配为 null）；wholeWord 包装组已剔除 */
	groups: (string | null)[];
	/** 命名捕获组（JS (?<name>) 与 RE2 (?P<name>) 均可），无则为空对象 */
	namedGroups: Record<string, string | null>;
	/** 起点 UTF-8 字节偏移（文件内，0 起始） */
	byteOffset: number;
	/** 起点 UTF-16 码元偏移（解码后全文，0 起始） */
	charOffset: number;
}

/** 上下文输出行（outputMode=content 时的 details.lines，含上下文） */
export interface GrepLine {
	path: string;
	line: number;
	text: string;
	kind: "match" | "context";
}

export interface GrepStats {
	/** 实际扫描的文件数 */
	scannedFiles: number;
	/** 命中匹配的文件数 */
	filesMatched: number;
	/** 总匹配数（outputMode=files 时仍为完整扫描计数，见 COMPLIANCE） */
	totalMatches: number;
	/** 因达到 maxResults 被截断 */
	truncated: boolean;
	/** 因 timeout 停止（部分结果） */
	timedOut: boolean;
	/** 跳过的二进制文件数 */
	skippedBinary: number;
	/** 跳过的超大文件数（仅多行模式上限触发） */
	skippedLarge: number;
	/** 读取/遍历失败的文件与目录数 */
	errors: number;
	status: "complete" | "truncated" | "timeout";
}

export interface GrepResult {
	matches: GrepMatch[];
	/** outputMode=content 时含上下文的逐行项（相邻组已合并、无组分隔符，kind 区分） */
	lines: GrepLine[];
	/** outputMode=files 时的命中路径列表 */
	files: string[];
	/** outputMode=count 时每文件计数（仅命中文件） */
	fileCounts: { path: string; count: number }[];
	stats: GrepStats;
	config: GrepConfig;
	errors: { path: string; message: string }[];
	/** Agent 友好的文本输出 */
	text: string;
	/** 详细的单文件读取错误（最多 20 条，超出仅计数） */
	errorsTruncated?: boolean;
}

/** 编译后的模式匹配器（src/re2-adapter.ts 实现，RE2JS 适配层） */
export interface CompiledPattern {
	/** 实际编译的 RE2 源（便于诊断：含 translate/wholeWord 包装） */
	source: string;
	groupCount: number;
	namedGroups(): Record<string, number>;
	programSize(): number;
	/** 在整段文本中找全部非重叠匹配（零长度匹配按 RE2JS matchAll 语义推进） */
	findAll(text: string): PatternMatch[];
	test(text: string): boolean;
}

export interface PatternMatch {
	text: string;
	/** UTF-16 码元起始 / 排他结束（相对被测文本） */
	start: number;
	end: number;
	groups: (string | null)[];
	namedGroups: Record<string, string | null>;
}

/** 模式编译/校验错误（非法正则、不支持语法、复杂度超限） */
export class GrepPatternError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "GrepPatternError";
	}
}
