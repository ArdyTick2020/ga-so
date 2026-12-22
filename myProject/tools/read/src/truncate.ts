/**
 * truncate.ts — Read 的页边裁剪与文本工具（工具私有）。
 *
 * 主要移植对象（Pi coding-agent truncate.ts，MIT License，
 * 详见 ../COMPLIANCE.md）：truncateHead 的整行裁剪语义、formatSize、sliceHead。
 * 本工具的改造：以「行数组 + 行号前缀加权字节」方式在 streaming.ts 内统一判定，
 * 本文件保留可独立测试的整行裁剪函数（truncateHeadLines）作为同一语义的
 * 纯函数实现，供 buffer 路径与测试直接使用。
 */

/** 默认单页上限（Pi DEFAULT_MAX_LINES / OpenCode MAX_READ_LINES） */
export const DEFAULT_MAX_LINES = 2000;
/** 默认单页字节上限（Pi DEFAULT_MAX_BYTES / OpenCode MAX_READ_BYTES） */
export const DEFAULT_MAX_BYTES = 50 * 1024;
/** 超长行摘录字数上限（OpenCode EXCERPT_CHARS） */
export const EXCERPT_CHARS = 2000;

export function utf8Bytes(text: string): number {
	return Buffer.byteLength(text, "utf-8");
}

/** 格式化为人类可读大小（移植自 Pi truncate.ts 的 formatSize） */
export function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes}B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}
function isLowSurrogate(code: number): boolean {
	return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * 返回至多前 maxUnits 个 UTF-16 码元，不切分 surrogate pair
 * （移植自 Pi truncate.ts 的 sliceHead，MIT）。
 */
export function sliceHead(text: string, maxUnits: number): string {
	const end = Math.max(0, maxUnits);
	return isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end)) ? text.slice(0, end - 1) : text.slice(0, end);
}

/** 统计行数：按 Pi splitLinesForCounting 语义（末尾 \n 不产生额外物理行） */
export function countLinesForCap(text: string): number {
	if (text.length === 0) return 0;
	const lines = text.split("\n");
	if (text.endsWith("\n")) lines.pop();
	return lines.length;
}

/**
 * 整行头部裁剪（移植自 Pi truncateHead，MIT，语义不变）：
 * 行数 / 字节数任一先触上限即停；第一行单行超字节上限时空内容 + firstLineExceedsLimit。
 * 本工具的主路径（streaming.ts）使用逐行 finalize 以处理行号加权与超长摘录；
 * 此函数供 buffer 场景与单元测试使用，语义须一致。
 */
export interface TruncateHeadResult {
	content: string;
	truncated: boolean;
	truncatedBy: "lines" | "bytes" | null;
	totalLines: number;
	totalBytes: number;
	outputLines: number;
	outputBytes: number;
	firstLineExceedsLimit: boolean;
	maxLines: number;
	maxBytes: number;
}

export function truncateHead(content: string, options: { maxLines?: number; maxBytes?: number } = {}): TruncateHeadResult {
	const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

	const totalBytes = utf8Bytes(content);
	const lines = content.length === 0 ? [] : content.split("\n");
	if (content.endsWith("\n") && lines.length > 0) lines.pop();
	const totalLines = lines.length;

	const base = { totalLines, totalBytes, maxLines, maxBytes };
	if (totalLines <= maxLines && totalBytes <= maxBytes) {
		return { content, truncated: false, truncatedBy: null, outputLines: totalLines, outputBytes: totalBytes, firstLineExceedsLimit: false, ...base };
	}

	if (lines.length > 0 && utf8Bytes(lines[0]) > maxBytes) {
		return { content: "", truncated: true, truncatedBy: "bytes", outputLines: 0, outputBytes: 0, firstLineExceedsLimit: true, ...base };
	}

	const output: string[] = [];
	let outputBytesCount = 0;
	let truncatedBy: "lines" | "bytes" = "lines";
	for (let i = 0; i < lines.length && i < maxLines; i++) {
		const lineBytes = utf8Bytes(lines[i]) + (i > 0 ? 1 : 0);
		if (outputBytesCount + lineBytes > maxBytes) {
			truncatedBy = "bytes";
			break;
		}
		output.push(lines[i]);
		outputBytesCount += lineBytes;
	}
	if (output.length >= maxLines && outputBytesCount <= maxBytes) truncatedBy = "lines";

	const out = output.join("\n");
	return { content: out, truncated: true, truncatedBy, outputLines: output.length, outputBytes: utf8Bytes(out), firstLineExceedsLimit: false, ...base };
}
