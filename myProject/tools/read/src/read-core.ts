/**
 * read-core.ts — Read 工具的执行编排（工具私有）。
 *
 * 分流顺序：路径校验 → stat（目录/不存在/权限）→ Office 副档名 / 媒体魔数 →
 * 文本快路径（buffer+ReadCache）或串流路径 → 分页/二进制/去重 → 组装结果。
 * 算法细节见 streaming.ts / office-read.ts / media.ts；本文件只编排，
 * 不实现选行或渲染算法。路径解析与 ReadCache 均复用既有公共能力
 * （framework/foundation/fs-utils.resolvePath、framework/foundation/cache.ReadCache，
 * 与 kernel/tools/read.ts 同路径）。
 */

import * as fsp from "node:fs/promises";
import * as path from "node:path";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { resolvePath } from "../../../framework/foundation/fs-utils.ts";
import type { ReadCache } from "../../../framework/foundation/cache.ts";
import type { ReadParams, ReadToolDetails, ReadToolOptions } from "../abc.ts";
import { detectImageMime, isPdfMagic, MAX_MEDIA_BYTES, OFFICE_EXTENSIONS, SAMPLE_BYTES } from "./media.ts";
import { parseOfficeBuffer } from "./office-read.ts";
import { selectPageFromLines, selectPageFromStream, textToLines, type PageRequest, type PageSelection } from "./streaming.ts";
import { EXCERPT_CHARS, formatSize } from "./truncate.ts";

/** buffer 快路径上限：小于等于此时整档读入并可走 ReadCache（既有版整档读语义的保留范围） */
const FAST_BUFFER_MAX = 1024 * 1024;

export interface ReadOutcome {
	content: AgentToolResult["content"];
	details: ReadToolDetails;
}

function pageParams(params: ReadParams, options: ReadToolOptions): PageRequest {
	const rawOffset = params.offset;
	let startLine0: number;
	if (rawOffset === undefined) {
		startLine0 = 0;
	} else if (typeof rawOffset !== "number" || !Number.isFinite(rawOffset)) {
		throw new Error("offset 必须为数字（起始行号，1 起）");
	} else {
		// 与既有版一致：小于 1 夹取为第 1 行；小数向下取整
		startLine0 = Math.max(0, Math.floor(rawOffset) - 1);
	}

	const rawLimit = params.limit;
	let limit: number | undefined;
	if (rawLimit === undefined) {
		limit = undefined;
	} else if (typeof rawLimit !== "number" || !Number.isInteger(rawLimit) || rawLimit <= 0) {
		throw new Error("limit 必须为正整数（最多读取的行数）");
	} else {
		limit = rawLimit;
	}

	const maxLines = options.maxLines ?? 2000;
	const maxBytes = options.maxBytes ?? 50 * 1024;
	if (!Number.isInteger(maxLines) || maxLines <= 0) throw new Error("maxLines 必须为正整数");
	if (!Number.isInteger(maxBytes) || maxBytes <= 0) throw new Error("maxBytes 必须为正整数");
	return { startLine0, limit, maxLines, maxBytes };
}

function statError(file: string, error: unknown): Error {
	const code = (error as { code?: string })?.code;
	if (code === "ENOENT" || code === "ENOTDIR") return new Error(`文件不存在: ${file}`);
	if (code === "EACCES" || code === "EPERM") return new Error(`无权存取档案（权限不足）: ${file}`);
	const msg = error instanceof Error ? error.message : String(error);
	return new Error(`读取文件失败: ${file}（${code ?? msg}）`);
}

/** 读取档头样本（常规文件分流判定用） */
async function readHead(file: string, bytes: number): Promise<Buffer> {
	const handle = await fsp.open(file, "r");
	try {
		const buf = Buffer.alloc(Math.min(bytes, 64 * 1024));
		const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
		return buf.subarray(0, bytesRead);
	} finally {
		await handle.close();
	}
}

interface TextOutcomeInput {
	file: string;
	fileBytes: number;
	selection: PageSelection;
	firstNulLine: number;
	format: "text" | "office";
	officeType?: string;
	title?: string;
	author?: string;
	warnings?: string[];
	cache?: ReadCache;
	options: ReadToolOptions;
}

/** 文本/office 共用结果组装：二进制判定 → 上下文去重 → meta/body/details */
function buildPagedOutcome(input: TextOutcomeInput): ReadOutcome {
	const { file, fileBytes, selection, firstNulLine, format, cache, options } = input;

	if (format === "text" && firstNulLine !== -1 && firstNulLine <= selection.shownEnd0) {
		throw new Error(`二进制文件不支持读取: ${file}（第 ${firstNulLine + 1} 行含 NUL 字节，档案共 ${fileBytes} 字节）`);
	}

	const a = selection.shownStart0 + 1;
	const b = selection.shownEnd0 + 1;
	const total = selection.totalFileLines;

	if (format === "text" && options.dedupInContext && cache) {
		const check = cache.trackSlice(file, a, b);
		if (check.duplicate) {
			return {
				content: [
					{
						type: "text",
						text: `[去重提示] ${file} 第 ${a}-${b} 行（共 ${total} 行）内容自上次读取后未变化且仍在当前上下文中，请勿重复全文读取。请直接基于已读内容回答或修改，如需查看其他区段请用 grep 或更换 offset/limit。`,
					},
				],
				details: { path: file, format, totalLines: total, shown: 0, offset: a, deduplicated: true, fileBytes },
			};
		}
	}

	let meta = total === 0
		? `[${file}] ${format === "office" ? `${(input.officeType ?? "office").toUpperCase()}，` : ""}共 0 行（无内容）`
		: format === "office"
			? `[${file}] ${(input.officeType ?? "office").toUpperCase()}，共 ${total} 行，显示 ${a}-${b}`
			: `[${file}] ${total} 行，显示 ${a}-${b}`;
	if (input.title || input.author) {
		const parts: string[] = [];
		if (input.title) parts.push(`标题「${input.title}」`);
		if (input.author) parts.push(`作者 ${input.author}`);
		meta += `（${parts.join("，")}）`;
	}
	if (selection.oversizedLine) {
		meta += `；第 ${selection.oversizedLine.line} 行过长（${formatSize(selection.oversizedLine.bytes)}，共 ${selection.oversizedLine.bytes} bytes），仅显示前 ${EXCERPT_CHARS} 字元`;
	}
	if (selection.next !== undefined) {
		meta += `，还有 ${Math.max(0, total - (selection.shownEnd0 + 1))} 行（使用 offset=${selection.next} 继续读取）`;
	}
	if (input.warnings && input.warnings.length > 0) {
		let w = input.warnings.join("；");
		if (w.length > 200) w = w.slice(0, 200) + "…";
		meta += `\n解析警告：${w}`;
	}

	const body = selection.lines.map((line, i) => `${a + i}\t${line}`).join("\n");
	const text = body ? `${meta}\n${body}` : meta;

	return {
		content: [{ type: "text", text }],
		details: {
			path: file,
			format,
			totalLines: total,
			shown: selection.lines.length,
			offset: a,
			next: selection.next,
			truncated: selection.truncated,
			truncatedBy: selection.truncatedBy,
			oversizedLine: selection.oversizedLine?.line,
			officeType: input.officeType,
			title: input.title,
			author: input.author,
			fileBytes,
		},
	};
}

export async function runRead(
	params: ReadParams,
	cwd: string,
	cache: ReadCache | undefined,
	options: ReadToolOptions,
	signal?: AbortSignal,
): Promise<ReadOutcome> {
	if (signal?.aborted) throw new Error("Operation aborted");
	if (!params || typeof params.path !== "string" || params.path.trim() === "") {
		throw new Error("path 不可为空（必须为档案路径字串）");
	}
	if (params.path.includes("\0")) {
		throw new Error("非法路径（含 NUL 字节）");
	}
	const req = pageParams(params, options);
	const file = resolvePath(params.path, cwd);

	let stat: Awaited<ReturnType<typeof fsp.stat>>;
	try {
		stat = await fsp.stat(file);
	} catch (error) {
		throw statError(file, error);
	}
	if (stat.isDirectory()) {
		throw new Error(`路径是目录，请使用 ls 工具浏览: ${file}`);
	}
	const fileBytes = stat.size;
	const ext = path.extname(file).slice(1).toLowerCase();
	const loadOfficeParser = options.loadOfficeParser;

	// 结构化文档分流一：副档名命中 Office 集合 → 解析器
	if (OFFICE_EXTENSIONS.has(ext)) {
		const buf = await fsp.readFile(file).catch((e) => { throw statError(file, e); });
		if (signal?.aborted) throw new Error("Operation aborted");
		const parsed = await parseOfficeBuffer(buf, { loader: loadOfficeParser, fileLabel: `${ext.toUpperCase()} 档案` });
		const selection = selectPageFromLines(parsed.lines, req);
		return buildPagedOutcome({
			file, fileBytes, selection, firstNulLine: -1, format: "office",
			officeType: parsed.officeType, title: parsed.title, author: parsed.author,
			warnings: parsed.warnings, cache, options,
		});
	}

	// 媒体/结构化魔数分流：只对常规文件取样（特殊档直接串流文字）
	if (stat.isFile() && fileBytes > 0) {
		const head = await readHead(file, SAMPLE_BYTES).catch((e) => { throw statError(file, e); });
		const mime = detectImageMime(head);
		if (mime) {
			if (fileBytes > MAX_MEDIA_BYTES) {
				throw new Error(`图片超过摄入上限不可读取: ${file}（${formatSize(fileBytes)}，上限 ${formatSize(MAX_MEDIA_BYTES)}）`);
			}
			const buf = await fsp.readFile(file).catch((e) => { throw statError(file, e); });
			if (signal?.aborted) throw new Error("Operation aborted");
			return {
				content: [
					{ type: "text", text: `Read image file ${file} [${mime}]` },
					{ type: "image", data: buf.toString("base64"), mimeType: mime },
				],
				details: { path: file, format: "image", totalLines: 0, shown: 0, offset: 1, mime, fileBytes },
			};
		}
		if (isPdfMagic(head)) {
			const buf = await fsp.readFile(file).catch((e) => { throw statError(file, e); });
			if (signal?.aborted) throw new Error("Operation aborted");
			const parsed = await parseOfficeBuffer(buf, { loader: loadOfficeParser, fileLabel: "PDF 档案" });
			const selection = selectPageFromLines(parsed.lines, req);
			return buildPagedOutcome({
				file, fileBytes, selection, firstNulLine: -1, format: "office",
				officeType: parsed.officeType, title: parsed.title, author: parsed.author,
				warnings: parsed.warnings, cache, options,
			});
		}
	}

	// 文本分流二：小档 buffer 快路径（可走 ReadCache），大档串流
	if (stat.isFile() && fileBytes <= FAST_BUFFER_MAX) {
		const cached = cache?.get(file);
		let lines: string[];
		let firstNulLine = -1;
		if (cached !== undefined) {
			lines = textToLines(cached);
		} else {
			const raw = await fsp.readFile(file).catch((e) => { throw statError(file, e); });
			if (signal?.aborted) throw new Error("Operation aborted");
			const text = raw.toString("utf8");
			cache?.set(file, text);
			lines = textToLines(text);
		}
		// selectPageFromLines 不回传 firstNulLine（finalize 时已在内部知道 oversized 等），此处重算供二进制判定
		for (let i = 0; i < lines.length; i++) {
			if (lines[i].includes("\0")) { firstNulLine = i; break; }
		}
		const selection = selectPageFromLines(lines, req);
		return buildPagedOutcome({ file, fileBytes, selection, firstNulLine, format: "text", cache, options });
	}

	// 串流路径：以档案打开时的快照大小为界（常规文件），特殊档读到 EOF
	const handle = await fsp.open(file, "r").catch((e) => { throw statError(file, e); });
	try {
		const chunks = handle.createReadStream(
			stat.isFile() && fileBytes > 0 ? { start: 0, end: fileBytes - 1, autoClose: false } : { autoClose: false },
		);
		const { selection, firstNulLine } = await selectPageFromStream(chunks, req, signal);
		return buildPagedOutcome({ file, fileBytes, selection, firstNulLine, format: "text", cache, options });
	} finally {
		await handle.close().catch(() => {});
	}
}
