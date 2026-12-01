/**
 * LSP 补全契约：前端只传「当前缓冲 + 光标位置」，后端负责符号索引与排序。
 */

/** 补全项类型：与 LSP CompletionItemKind 对齐的子集 */
export type CompletionKind =
	| "function"
	| "class"
	| "interface"
	| "variable"
	| "constant"
	| "keyword"
	| "field"
	| "method"
	| "module"
	| "property"
	| "snippet";

/** 单个补全项 */
export interface CompletionItem {
	/** 展示文本 */
	label: string;
	/** 实际插入文本，缺省与 label 一致 */
	insertText?: string;
	/** 条目类型，前端据此选图标 */
	kind: CompletionKind;
	/** 右侧说明：来源文件:行号 / 关键字 / 语言内置 */
	detail?: string;
	/** 补充说明（签名、声明片段），可选 */
	documentation?: string;
	/** 排序加权：越大越靠前 */
	boost?: number;
}

/** 补全请求：content 为编辑器当前文本（可含未保存改动） */
export interface CompleteRequest {
	/** 文档 key，缺省为目标文件虚拟路径 */
	path?: string;
	/** 当前完整文本；缺省时回落到磁盘内容 */
	content?: string;
	/** 光标所在行，1 起 */
	line?: number;
	/** 光标所在列，1 起（按 UTF-16 码元计，与编辑器一致） */
	column?: number;
}

/** 补全响应 */
export interface CompleteResponse {
	items: CompletionItem[];
	/** 本次解析出的前缀，便于前端调试与高亮 */
	prefix: string;
	/** 索引规模，排障用 */
	stats: { files: number; symbols: number };
	/** 服务端计算耗时（毫秒） */
	elapsedMs?: number;
}
