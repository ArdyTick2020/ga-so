import * as fs from "node:fs";
import * as path from "node:path";

export const MAX_LINES = 2000;
export const MAX_BYTES = 50 * 1024;

export function resolvePath(p: string, cwd: string): string {
	// 支持 ~ 展开
	const expanded = p.startsWith("~") ? path.join(process.env.HOME ?? cwd, p.slice(1)) : p;
	return path.resolve(cwd, expanded);
}

export interface Truncated {
	text: string;
	truncated: boolean;
}

/** 按行数 + 字节数双重截断，超限时保留头部并提示 */
export function truncate(text: string, maxLines = MAX_LINES, maxBytes = MAX_BYTES): Truncated {
	let out = text;
	let truncated = false;

	const lines = out.split("\n");
	if (lines.length > maxLines) {
		out = lines.slice(0, maxLines).join("\n");
		truncated = true;
	}
	if (Buffer.byteLength(out, "utf8") > maxBytes) {
		// 按字节粗裁（只在极端大文件时触发）
		out = Buffer.from(out, "utf8").subarray(0, maxBytes).toString("utf8");
		truncated = true;
	}
	if (truncated) {
		out += `\n\n[输出已截断：仅显示前 ${maxLines} 行 / ${maxBytes} 字节]`;
	}
	return { text: out, truncated };
}

/** 文件不存在时抛出清晰错误 */
export function assertExists(file: string): void {
	if (!fs.existsSync(file)) {
		throw new Error(`文件不存在: ${file}`);
	}
}

export function isBinary(buf: Buffer): boolean {
	// 简化判定：含 NUL 或不可打印字符比例过高
	if (buf.includes(0)) return true;
	const sample = buf.subarray(0, 512);
	let bad = 0;
	for (const b of sample) {
		if (b < 9 || (b > 13 && b < 32)) bad++;
	}
	return bad / Math.max(sample.length, 1) > 0.3;
}
