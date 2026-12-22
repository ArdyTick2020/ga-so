/**
 * streaming.ts — Read 的分頁選行核心（工具私有）。
 *
 * 来源与适配（见 ../COMPLIANCE.md）：
 *   - 串流选行骨架（边读边计数、只存视窗相关行、超限后一行缓冲）：
 *     Pi coding-agent read.ts 的 selectLinesFromStream（MIT），改造点：
 *       1. 行号前缀加权字节上限（本工具输出带行号，与既有版一致）
 *       2. 超长行摘录（OpenCode read-filesystem.ts 的 OversizedLine 语义）
 *       3. BOM 剝除（仅首行行首一个 \uFEFF）与行尾 \r 剝除（OpenCode 同）
 *       4. NUL 所在行号记录，供二进制判定（OpenCode 的 firstNul 语义）
 *   - 截断判定收敛为单一 finalizePage：buffer 路径（小文件）与串流路径
 *     （大文件）产出同型 CandidatePage，走同一权威判定，保证两条路径结果等价。
 *
 * 行数语义：与既有版 / split("\n") 一致——"a\n" 为 2 行（含尾空行），空文件为 1 行。
 */

import { TextDecoder } from "node:util";
import { EXCERPT_CHARS, sliceHead, utf8Bytes } from "./truncate.ts";

/** 分页请求（已由 read-core 归一化：startLine0 为 0 起夹取后行号，limit 已校验） */
export interface PageRequest {
	/** 0 起行号 */
	startLine0: number;
	/** 最多显示行数（用户 limit）；undefined 表示不限（仍受 maxLines 约束） */
	limit: number | undefined;
	/** 单页最大行数 */
	maxLines: number;
	/** 单页最大字节数（含行号前缀） */
	maxBytes: number;
}

/** 一页选行结果 */
export interface PageSelection {
	/** 显示行（无行号前缀；超长行页仅含摘录一行） */
	lines: string[];
	/** 物理总行数（split 语义） */
	totalFileLines: number;
	/** 首显示行（0 起） */
	shownStart0: number;
	/** 末显示行（0 起，inclusive）；oversized 页为该超长行 */
	shownEnd0: number;
	truncated: boolean;
	truncatedBy: "lines" | "bytes" | null;
	/** 续读行号（1 起） */
	next?: number;
	oversizedLine?: { line: number; bytes: number; excerpt: string };
}

/** 候选页：两条收集路径的统一输入 */
export interface CandidatePage {
	lines: string[];
	/** 与 lines 平行的真实行字节数（超长行在串流路径中为累计值，非前辍长度） */
	lineBytes: number[];
	/** lines[0] 的 0 起物理行号 */
	firstLine0: number;
	totalFileLines: number;
	/** 首个 NUL 字节所在行（0 起）；-1 表示无 */
	firstNulLine: number;
}

/**
 * 权威截断/分页判定（buffer 与串流共用）。
 * 判定顺序：用户 limit > 超长行 > 行数上限 > 字节上限（与 Pi truncateHead 的
 * 「先行数迭代、字节触限 break、行数满格归 lines」等价）。
 */
export function finalizePage(cand: CandidatePage, req: PageRequest): PageSelection {
	// totalFileLines === 0 为合法空文件（office 渲染空集），仅允许 offset=1
	if (req.startLine0 >= cand.totalFileLines && !(cand.totalFileLines === 0 && req.startLine0 === 0)) {
		throw new Error(`起始行 ${req.startLine0 + 1} 超出档案范围（共 ${cand.totalFileLines} 行）`);
	}

	const out: string[] = [];
	let shownBytes = 0;
	let shownEnd0 = cand.firstLine0 - 1;
	let truncated = false;
	let truncatedBy: "lines" | "bytes" | null = null;
	let oversizedLine: PageSelection["oversizedLine"];
	let next: number | undefined;
	let stoppedLine0 = -1;
	let stoppedKind: "limit" | "bytes" | "lines" | "oversized" | "oversized-next" | null = null;

	for (let i = 0; i < cand.lines.length; i++) {
		const lineNo0 = cand.firstLine0 + i;
		if (req.limit !== undefined && i >= req.limit) {
			stoppedKind = "limit";
			stoppedLine0 = lineNo0;
			break;
		}
		const lineBytes = cand.lineBytes[i];
		if (lineBytes > req.maxBytes) {
			if (out.length === 0) {
				const excerpt = sliceHead(cand.lines[i], EXCERPT_CHARS);
				oversizedLine = { line: lineNo0 + 1, bytes: lineBytes, excerpt };
				out.push(excerpt);
				shownEnd0 = lineNo0;
				stoppedKind = "oversized";
				stoppedLine0 = lineNo0;
			} else {
				stoppedKind = "oversized-next";
				stoppedLine0 = lineNo0;
			}
			break;
		}
		if (out.length >= req.maxLines) {
			stoppedKind = "lines";
			stoppedLine0 = lineNo0;
			truncated = true;
			truncatedBy = "lines";
			break;
		}
		const cost = utf8Bytes(`${lineNo0 + 1}\t`) + lineBytes;
		if (shownBytes + cost > req.maxBytes) {
			stoppedKind = "bytes";
			stoppedLine0 = lineNo0;
			truncated = true;
			truncatedBy = "bytes";
			break;
		}
		out.push(cand.lines[i]);
		shownBytes += cost;
		shownEnd0 = lineNo0;
	}

	if (stoppedKind === "oversized") {
		truncated = true;
		truncatedBy = "bytes";
		next = stoppedLine0 + 2 <= cand.totalFileLines ? stoppedLine0 + 2 : undefined;
	} else if (stoppedKind !== null) {
		next = stoppedLine0 + 1;
	} else if (shownEnd0 + 1 < cand.totalFileLines) {
		next = shownEnd0 + 2;
	}

	return {
		lines: out,
		totalFileLines: cand.totalFileLines,
		shownStart0: cand.firstLine0,
		shownEnd0,
		truncated,
		truncatedBy,
		next,
		oversizedLine,
	};
}

/** 切分整档文字为行数组（buffer 路径）：剥首行 BOM、逐行剥尾 \r；split 语义不变 */
export function textToLines(text: string): string[] {
	const lines = text.split("\n");
	if (lines.length > 0 && lines[0].startsWith("\uFEFF")) lines[0] = lines[0].slice(1);
	for (let i = 0; i < lines.length; i++) {
		if (lines[i].endsWith("\r")) lines[i] = lines[i].slice(0, -1);
	}
	return lines;
}

/** buffer 路径：从完整行数组选页（小文件 / office 渲染行共用） */
export function selectPageFromLines(allLines: readonly string[], req: PageRequest): PageSelection {
	const totalFileLines = allLines.length;
	if (req.startLine0 >= totalFileLines && !(totalFileLines === 0 && req.startLine0 === 0)) {
		throw new Error(`起始行 ${req.startLine0 + 1} 超出档案范围（共 ${totalFileLines} 行）`);
	}
	const end = req.limit === undefined ? undefined : req.startLine0 + req.limit;
	const windowLines = allLines.slice(req.startLine0, end);
	const lineBytes = windowLines.map((l) => utf8Bytes(l));
	let firstNulLine = -1;
	for (let i = req.startLine0; i < allLines.length; i++) {
		if (allLines[i].includes("\0")) {
			firstNulLine = i;
			break;
		}
	}
	const cand: CandidatePage = {
		lines: [...windowLines],
		lineBytes,
		firstLine0: req.startLine0,
		totalFileLines,
		firstNulLine,
	};
	return finalizePage(cand, req);
}

/** 候选页附加信息（core 需要 firstNulLine；finalize 结果本身不携带） */
export interface StreamSelection {
	selection: PageSelection;
	firstNulLine: number;
}

/**
 * 串流路径：边读边选行（大文件）。改造自 Pi selectLinesFromStream：
 * 只保存视窗内的行（含越限后一行缓冲）；其余只计数，内存不随文件大小增长；
 * 超长行只保存至 maxBytes 的字节前辍（finalize 以累计字节判定 oversized）。
 * abort 时停止消费并抛错（串流由迭代器退出关闭）。
 */
export async function selectPageFromStream(
	chunks: AsyncIterable<Uint8Array>,
	req: PageRequest,
	signal?: AbortSignal,
): Promise<StreamSelection> {
	const startLine0 = req.startLine0;
	const endLine0 = req.limit === undefined ? Number.POSITIVE_INFINITY : startLine0 + req.limit;
	// 非致命 UTF-8 且保留 BOM（与 Buffer.toString("utf-8") 一致，BOM 在 finishLine 剥除）
	const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

	const storedLines: string[] = [];
	const storedLineBytes: number[] = [];
	let storedCost = 0;
	let storedPastCaps = false;
	let line = 0;
	let firstNulLine = -1;
	// 当前（视窗内）行收集状态
	let pieces: string[] | undefined = [];
	let lineBytes = 0;

	const appendToLine = (text: string, start: number, end: number): void => {
		if (!pieces) return;
		const piece = text.slice(start, end);
		// 超限行只保留前辍，其余字节仍累计（供 oversized 真实大小判定）
		if (lineBytes <= req.maxBytes) pieces.push(piece);
		lineBytes += utf8Bytes(piece);
	};

	const finishLine = (): void => {
		if (pieces) {
			let text = pieces.join("");
			let strippedBytes = 0;
			if (line === 0 && text.startsWith("\uFEFF")) {
				text = text.slice(1);
				strippedBytes += 3;
			}
			if (text.endsWith("\r")) {
				text = text.slice(0, -1);
				strippedBytes += 1;
			}
			storedLines.push(text);
			storedLineBytes.push(Math.max(0, lineBytes - strippedBytes));
			storedCost += utf8Bytes(`${line + 1}\t`) + storedLineBytes[storedLineBytes.length - 1];
			if (storedLines.length > req.maxLines || storedCost > req.maxBytes) storedPastCaps = true;
		}
		pieces = storedPastCaps ? undefined : [];
		lineBytes = 0;
	};

	const select = (text: string): void => {
		let position = 0;
		while (true) {
			const selected = line >= startLine0 && line < endLine0;
			const newline = text.indexOf("\n", position);
			const end = newline === -1 ? text.length : newline;
			if (firstNulLine === -1) {
				const nul = text.indexOf("\0", position);
				if (nul !== -1 && nul < end) firstNulLine = line;
			}
			if (selected && end > position) appendToLine(text, position, end);
			if (newline === -1) break;
			if (selected) finishLine();
			line++;
			position = newline + 1;
		}
	};

	for await (const chunk of chunks) {
		if (signal?.aborted) throw new Error("Operation aborted");
		select(decoder.decode(chunk, { stream: true }));
	}
	select(decoder.decode());
	if (line >= startLine0 && line < endLine0) finishLine();

	const cand: CandidatePage = {
		lines: storedLines,
		lineBytes: storedLineBytes,
		firstLine0: startLine0,
		totalFileLines: line + 1,
		firstNulLine,
	};
	return { selection: finalizePage(cand, req), firstNulLine };
}
