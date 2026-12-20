/**
 * abc.ts — Listf 开发者私有抽象与接口规范（固定文件，不得改名）。
 *
 * 使用者：开发者（不是 Agent）。Agent 只能通过 bin.ts 使用 listf。
 *
 * 本文件只定义 Listf 专属的：
 *   - 数据模型（目录树节点 / 文件汇总 / Git 状态）
 *   - 参数与配置规范
 *   - 遍历 / 裁剪 / 排序 / 过滤策略接口
 *   - 对外公开的执行入口 runListf
 *
 * 移植来源：Broot v1.63.0（commit 2dbcad643002ce44b96eabec5201b9ba7aecb5ea，MIT License，© 2018 Canop）。
 * 对应 Broot 原始模块：
 *   - src/tree/tree_options.rs (TreeOptions)         → ListfOptions
 *   - src/tree/sort.rs (Sort)                        → SortKey
 *   - src/tree/tree_line.rs (TreeLine)              → TreeLine
 *   - src/tree_build/bline.rs (BLine)                → 遍历内部节点
 *   - src/tree_build/builder.rs (gather_lines/trim)  → traversal + pruning
 *   - src/git/ignore.rs + ignore crate               → ignore.ts (gitignore 语义)
 *   - src/git/status_computer.rs (gix)               → git.ts (git CLI)
 *   - src/file_sum/sum_computation.rs (FileSum)      → stats.ts
 *   - src/conf/* (default.toml + import)             → config.ts
 *
 * 注意：本文件不实现任何算法，只声明类型/接口/公开入口；具体实现见 src/*。
 */

/** Broot TreeOptions.show_hidden / only_folders / respect_git_ignore 等映射 */
export type SortKey =
	| "name" // Broot Sort::None —— 仅按名称（不强制目录优先）
	| "count" // Broot Sort::Count —— 仅显示一层，按文件数
	| "date" // Broot Sort::Date  —— 仅显示一层，按修改时间
	| "size" // Broot Sort::Size  —— 仅显示一层，按大小
	| "typeDirsFirst" // Broot Sort::TypeDirsFirst
	| "typeDirsLast"; // Broot Sort::TypeDirsLast

export type LineType = "dir" | "file" | "link" | "pruning";

/** Agent 可调用的参数（与旧 listf 兼容：path/depth/showHidden/limit 保留） */
export interface ListfParams {
	/** 目标目录；默认当前工作目录 */
	path?: string;
	/** 向下遍历层级；Broot 默认无限（max_depth=None），此处保留旧 listf 默认 2 以兼容 */
	depth?: number;
	/** 是否包含隐藏文件/目录（点开头）；Broot show_hidden 默认 false */
	showHidden?: boolean;
	/** 最多返回的扁平条目数（展示预算）；Broot targeted_size/height；旧 listf 默认 200 */
	limit?: number;
	/** 仅显示目录（Broot only_folders 默认 false） */
	onlyDirs?: boolean;
	/** 遵循 .gitignore/.ignore 忽略规则（Broot respect_git_ignore 默认 true） */
	respectGitIgnore?: boolean;
	/** 排序方式（Broot Sort，默认 name） */
	sort?: SortKey;
	/** 是否显示目录/文件大小（Broot show_sizes 默认 false） */
	showSizes?: boolean;
	/** 是否显示数量统计（Broot show_counts 默认 false） */
	showCounts?: boolean;
	/** 是否显示修改时间（Broot show_dates 默认 false） */
	showDates?: boolean;
	/** 是否显示 Unix 权限（Broot show_permissions 默认 false，仅 unix） */
	showPermissions?: boolean;
	/** 是否显示 Git 文件状态（Broot show_git_file_info 级别 1，默认 false） */
	showGit?: boolean;
	/** 仅显示有 Git 状态（非 nul）的文件（Broot filter_by_git_status 级别 2，默认 false） */
	gitFilter?: boolean;
	/** 名称过滤模式（子串或正则）；Broot pattern */
	pattern?: string;
	/** 是否按正则解释 pattern（否则子串，默认 false） */
	patternIsRegex?: boolean;
	/** 裁剪根的直接子节点（Broot trim_root 默认 false） */
	trimRoot?: boolean;
}

/** 合并后的运行配置（默认 < 项目配置 < 参数覆盖） */
export interface ListfConfig {
	showHidden: boolean;
	onlyDirs: boolean;
	respectGitIgnore: boolean;
	sort: SortKey;
	showSizes: boolean;
	showCounts: boolean;
	showDates: boolean;
	showPermissions: boolean;
	showGit: boolean;
	gitFilter: boolean;
	trimRoot: boolean;
	/** 展示预算（扁平条目上限） */
	limit: number;
	/** 遍历深度上限；undefined 表示不限（Broot 默认） */
	maxDepth?: number;
	/** 名称过滤模式 */
	pattern?: string;
	patternIsRegex: boolean;
	/** 日期时间格式 */
	dateTimeFormat: string;
}

/** Broot FileSum：区分「已知」「部分」「未扫描」三种规模状态 */
export type SumState = "none" | "direct" | "partial" | "full";

export interface FileSum {
	state: SumState;
	/** 文件总大小（递归；仅当 state 为 full/partial 时可靠） */
	totalBytes: number;
	/** 直接文件数 */
	files: number;
	/** 直接子目录数 */
	subDirs: number;
	/** 递归文件数（仅全扫描后为完整值） */
	filesRecursive: number;
	/** 递归子目录数 */
	subDirsRecursive: number;
}

/** Broot LineGitStatus（按 git 语义拆分工作区/暂存区） */
export interface LineGitStatus {
	untracked: boolean;
	modifiedWorktree: boolean;
	modifiedStaged: boolean;
	deletedWorktree: boolean;
	deletedStaged: boolean;
	renamed: boolean;
	conflicted: boolean;
	ignored: boolean;
}

/** 目录树中的一行（对应 Broot TreeLine） */
export interface TreeLine {
	id: number;
	parentId: number | null;
	depth: number;
	/** 相对根的路径（posix 风格） */
	subpath: string;
	name: string;
	type: LineType;
	hasError: boolean;
	/** 未列出的兄弟/子节点数量（Broot unlisted）；0 表示已全部列出 */
	unlisted: number;
	/** 该节点是否已被完整扫描（false 时统计为部分/未知） */
	scanned: boolean;
	/** 文件大小（仅文件） */
	size: number;
	/** mtime（ms） */
	mtime: number;
	/** ctime（ms），unix 优先 */
	ctime: number;
	/** unix 权限字符串，如 rwxr-xr-x；非 unix 为空 */
	permissions: string;
	/** 符号链接目标（若是链接） */
	linkTarget?: string;
	sum?: FileSum;
	git?: LineGitStatus;
}

/** 扫描完整性（Broot build_report：已扫描 vs 未扫描） */
export interface ScanReport {
	/** 是否在预算内完整扫描了根下的可见层 */
	complete: boolean;
	/** 因预算被裁剪而未展开的目录数 */
	prunedDirs: number;
	/** 因预算停止而未扫描的条目数（估算） */
	unscannedEntries: number;
	/** 遍历中遇到的权限/IO 错误目录数 */
	errorDirs: number;
	/** 跳过的循环符号链接数 */
	cyclicLinks: number;
}

export interface ListfResult {
	root: string;
	lines: TreeLine[];
	stats: ScanReport;
	config: ListfConfig;
	/** Agent 友好的文本输出 */
	text: string;
}

/**
 * 忽略规则匹配器接口（对应 Broot Ignorer / ignore crate 的语义）。
 * 由 src/ignore.ts 实现，供遍历与过滤复用。
 */
export interface IgnoreMatcher {
	/** 判断相对路径是否应被忽略；isDir 决定目录专用规则是否生效 */
	isIgnored(relativePath: string, isDir: boolean): boolean;
}

/**
 * 排序比较器接口（对应 Broot Sort）。
 * 输入两个已构造好的 TreeLine，返回负数/0/正数。
 * 注意：Broot 规定 count/date/size 排序时仅显示一层（prevent_deep_display）。
 */
export interface SortComparator {
	key: SortKey;
	compare(a: TreeLine, b: TreeLine): number;
}

/**
 * 公开执行入口：runListf(root, params, options?) —— 见 src/listf.ts 的实现，
 * bin.ts 与开发者测试均通过它进入 listf。此处不重复声明，避免与实现产生签名漂移。
 */
