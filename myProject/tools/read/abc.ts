/**
 * abc.ts — Read 开发者私有抽象与接口规范（固定文件，不得改名）。
 *
 * 使用者：开发者（不是 Agent）。Agent 只能通过 bin.ts 使用 read。
 *
 * 本文件只定义 Read 专属的：
 *   - Agent 调用参数（ReadParams，与既有 read 工具 / Pi / OpenCode 语义对齐）
 *   - 嵌入者选项（ReadToolOptions：上下文去重、单页上限）
 *   - 工具结果 details（ReadToolDetails）
 *
 * 移植/参考来源（实现细节见 src/* 与 COMPLIANCE.md）：
 *   - 文本分页 / 截断 / 图片附件：Pi coding-agent read.ts + truncate.ts（MIT）
 *   - 分页语义 / 超长行摘录 / 媒体上限：OpenCode core read-filesystem.ts（MIT）
 *   - Office/结构化文档解析：officeParser（MIT，可选软依赖，见 src/office-read.ts）
 *   - 既有行为保留：ReadCache（framework/foundation/cache.ts）、dedupInContext、
 *     resolvePath 语义、带行号输出与中文错误/提示文案
 *
 * 注意：本文件不实现任何算法，只声明类型；具体实现见 src/*。
 */

/** Agent 可调用的参数（offset 为 1 起行号，与既有 read 一致） */
export interface ReadParams {
	/** 文件路径（相对当前工作目录或绝对路径，支持 ~ 展开，与既有 resolvePath 一致） */
	path: string;
	/** 起始行号（1 起），默认 1；小于 1 夹取为 1；非数字报错 */
	offset?: number;
	/** 最多读取的行数；必须为正整数（0 / 负数 / 小数报错），默认不限（仍受单页上限约束） */
	limit?: number;
}

/** 嵌入者选项（非 Agent 参数） */
export interface ReadToolOptions {
	/**
	 * 开启后在同一未裁剪上下文中拦截完全相同的重复读取（沿用既有语义，
	 * 依赖 framework/foundation/cache.ts 的 ReadCache.trackSlice）。
	 */
	dedupInContext?: boolean;
	/** 单页最大显示行数，默认 2000（Pi DEFAULT_MAX_LINES / OpenCode MAX_READ_LINES 同值） */
	maxLines?: number;
	/** 单页最大显示字节数（含行号前缀），默认 50 * 1024（Pi / OpenCode 同值） */
	maxBytes?: number;
	/**
	 * 注入 office 解析器加载器（测试 / 高级嵌入用）。默认动态 import("officeparser")；
	 * 未安装该可选依赖时，Office 格式给出明确错误，纯文本 / 图片读取不受影响。
	 */
	loadOfficeParser?: () => Promise<unknown>;
}

/** 返回 details 的结构（附加信息，不影响 content） */
export interface ReadToolDetails {
	/** 解析后的绝对路径 */
	path: string;
	/** 本次读取命中的内容类型 */
	format: "text" | "image" | "office";
	/** 文件物理总行数（以 \n 分段的 split 语义；office 为渲染行数；image 为 0） */
	totalLines: number;
	/** 本页实际显示的行数（image 为 0；去重命中为 0） */
	shown: number;
	/** 本页第一行的行号（1 起；image 为 1） */
	offset: number;
	/** 续读行号（1 起）；到达文件末尾时省略 */
	next?: number;
	/** 是否因单页上限截断（用户 limit 提前停止不算截断，但仍给出 next） */
	truncated?: boolean;
	/** 截断原因 */
	truncatedBy?: "lines" | "bytes" | null;
	/** 超长行行号（该行仅以摘录形式显示时存在） */
	oversizedLine?: number;
	/** 上下文去重命中 */
	deduplicated?: boolean;
	/** 图片 MIME 类型（format === "image" 时） */
	mime?: string;
	/** Office 实际解析类型（format === "office" 时，如 docx） */
	officeType?: string;
	/** 文档元数据标题（office 提供时） */
	title?: string;
	/** 文档元数据作者（office 提供时） */
	author?: string;
	/** 文件字节大小 */
	fileBytes: number;
}
