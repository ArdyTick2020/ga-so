/**
 * media.ts — Read 的媒体魔数侦测与 Office 副档名分流（工具私有）。
 *
 * 参考（见 ../COMPLIANCE.md）：
 *   - 图片集合（png/jpeg/gif/webp/bmp）与「内容魔数优先于副档名」：
 *     Pi coding-agent read.ts（detectSupportedImageMimeTypeFromFile 语义，MIT）
 *   - 媒体摄入上限 20 MiB 与 PDF 的媒体归类：OpenCode read-filesystem.ts（MIT）
 *
 * 本文件只做无副作用的字节模式匹配，不读取文件、不枚举目录。
 */

/** 图片/PDF 媒体摄入上限（OpenCode MAX_MEDIA_INGEST_BYTES） */
export const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
/** 档头样本字节数（覆盖最长魔数 webp 的 12 字节并留有余量） */
export const SAMPLE_BYTES = 64 * 1024;

/**
 * Office / 结构化文档副档名集合（小写，不含点）。
 * docx/xlsx/pptx 系列收 OOXML 宏/模板变体（与 officeParser 的扩展名映射一致）；
 * odt/ods/odp/odg 为 ODF；pdf/rtf 为便携/遗留格式。
 */
export const OFFICE_EXTENSIONS: ReadonlySet<string> = new Set([
	"docx", "docm", "dotx", "dotm",
	"xlsx", "xlsm", "xltx", "xltm",
	"pptx", "pptm", "potx", "potm",
	"odt", "ods", "odp", "odg",
	"pdf", "rtf",
]);

function hasPrefix(buf: Uint8Array, prefix: readonly number[], offset = 0): boolean {
	if (buf.length < offset + prefix.length) return false;
	for (let i = 0; i < prefix.length; i++) {
		if (buf[offset + i] !== prefix[i]) return false;
	}
	return true;
}

function asciiAt(buf: Uint8Array, text: string, offset = 0): boolean {
	if (buf.length < offset + text.length) return false;
	for (let i = 0; i < text.length; i++) {
		if (buf[offset + i] !== text.charCodeAt(i)) return false;
	}
	return true;
}

/**
 * 由魔数侦测图片 MIME；不是图片返回 null。
 * BMP 采用严格校验（保留字段为 0 且 DIB 头长度在已知集合内），
 * 避免普通文本以 "BM" 开头被误判（file-type 的 bmp 宽松路线在此有意收紧）。
 */
export function detectImageMime(buf: Uint8Array): string | null {
	if (hasPrefix(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
	if (hasPrefix(buf, [0xff, 0xd8, 0xff])) return "image/jpeg";
	if (asciiAt(buf, "GIF87a") || asciiAt(buf, "GIF89a")) return "image/gif";
	if (asciiAt(buf, "RIFF") && asciiAt(buf, "WEBP", 8)) return "image/webp";
	if (isBmp(buf)) return "image/bmp";
	return null;
}

const BMP_DIB_SIZES: ReadonlySet<number> = new Set([12, 40, 52, 56, 64, 108, 124]);

function isBmp(buf: Uint8Array): boolean {
	if (buf.length < 18) return false;
	if (!(buf[0] === 0x42 && buf[1] === 0x4d)) return false; // "BM"
	// 6..9 reserved1, 10..13 reserved2：真 BMP 恒为 0
	if (buf[6] !== 0 || buf[7] !== 0 || buf[8] !== 0 || buf[9] !== 0) return false;
	if (buf[10] !== 0 || buf[11] !== 0 || buf[12] !== 0 || buf[13] !== 0) return false;
	const dibSize = buf[14] | (buf[15] << 8) | (buf[16] << 16) | (buf[17] << 24);
	return BMP_DIB_SIZES.has(dibSize);
}

/** PDF 魔数（%PDF-）：无 .pdf 副档名但内容为 PDF 时仍走结构化解析 */
export function isPdfMagic(buf: Uint8Array): boolean {
	return asciiAt(buf, "%PDF-");
}
