/**
 * abc.ts — Write 开发者私有抽象与接口规范（固定文件，不得改名）。
 *
 * 使用者：开发者（不是 Agent）。Agent 只能通过 bin.ts 使用 write。
 *
 * 本文件只定义 Write 专属的：
 *   - Agent 调用参数（WriteParams，与既有 write 工具 / Pi 语义对齐）
 *   - 工具结果 details（WriteToolDetails）
 *
 * Write 的语义边界（任务书硬约束）：只做整档创建 / 整档写入 / 整档覆盖；
 * 不做局部替换、补丁、行插入删除。本文件不为任何编辑类能力预留接口。
 *
 * 移植/参考来源（实现细节见 src/* 与 COMPLIANCE.md）：
 *   - 写入流程（父目录创建、整档覆盖、abort 检查点）：
 *     Pi coding-agent write.ts（MIT）
 *   - 同文件写操作串行化：Pi coding-agent file-mutation-queue.ts（MIT，
 *     移植其单路径队列核心；为 edit 服务的多路径变体依任务边界不移植）
 *   - 既有行为保留：resolvePath、写后 ReadCache.invalidate、中文成功文案与 details
 *
 * 注意：本文件不实现任何算法，只声明类型；具体实现见 src/*。
 */

/** Agent 可调用的参数 */
export interface WriteParams {
	/** 目标文件路径（相对当前工作目录或绝对路径，支持 ~ 展开，与既有 resolvePath 一致） */
	path: string;
	/** 完整文件内容（整档写入；不可为空字串以外的值代替） */
	content: string;
}

/** 返回 details 的结构（附加信息，不影响 content） */
export interface WriteToolDetails {
	/** 解析后的绝对路径 */
	path: string;
	/** 写入字节数（UTF-8） */
	bytes: number;
	/** 内容行数（按 \n 分段计数，与既有版一致） */
	lines: number;
}
