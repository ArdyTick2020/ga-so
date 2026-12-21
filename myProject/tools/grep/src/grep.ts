/**
 * src/grep.ts — Grep 内容搜索的执行引擎（移植 ripgrep 搜索流程）。
 *
 * 移植来源：ripgrep 15.1.0（crates/searcher 的流式逐行搜索、多行搜索、上下文与计数，
 * crates/ignore 的遍历过滤语义，Unlicense/MIT）。正则引擎见 src/re2-adapter.ts（RE2JS）。
 *
 * 关键行为（详见 COMPLIANCE.md 差异表）：
 *   - 逐行模式流式读取（StringDecoder 分块解码，内存占用 O(最长单行)），
 *     多行模式整文件缓冲但设 16MiB 上限（超限跳过并计数 skippedLarge）
 *   - 并发文件处理上限 8，结果按候选顺序确定性输出
 *   - 二进制文件（首 8KiB 含 NUL）跳过并计数（ripgrep 默认会报告二进制命中，
 *     本工具的 Agent 协议无二进制输出位置，故跳过——记录为差异）
 *   - 编码：UTF-8 解码（非法序列替换为 U+FFFD，不中断）；GBK/Latin-1 等非 UTF-8
 *     编码不转码（ripgrep --encoding 能力未移植，差异记录）
 *   - 行尾：\n 与 \r\n 均为行终止符，行文本剥离 \r；孤立 \r 视为普通字符（同 ripgrep）
 *   - byteOffset 按解码后文本重新编码为 UTF-8 计算：合法 UTF-8 精确，
 *     非法字节处与原文件字节偏移可能漂移（attested 限制）；
 *     charOffset/column 始终基于解码后文本，精确
 */

import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { GrepPatternError } from "../abc.ts";
import type {
	CompiledPattern,
	GrepConfig,
	GrepLine,
	GrepMatch,
	GrepOutputMode,
	GrepParams,
	GrepResult,
} from "../abc.ts";
import { compilePattern } from "./re2-adapter.ts";
import type { PatternMatch } from "../abc.ts";
import { GrepIgnoreMatcher } from "./ignore.ts";
import { matchesAnyFilter, parseFilterPattern, toPosix } from "./filter-glob.ts";
import type { FilterPattern } from "./filter-glob.ts";
import { matchesFileType, patternsForFileType } from "./file-types.ts";

export const DEFAULT_MAX_RESULTS = 100;
export const HARD_MAX_RESULTS = 5000;
export const DEFAULT_TIMEOUT_MS = 30000;
export const MAX_MULTILINE_BYTES = 16 * 1024 * 1024;
const CONCURRENCY = 8;
const BINARY_PROBE_BYTES = 8192;

export function resolveGrepConfig(params: GrepParams): GrepConfig {
	if (typeof params?.pattern !== "string" || params.pattern.length === 0) {
		throw new GrepPatternError("pattern 不能为空");
	}
	const ctx = (v: number | undefined, name: string): number => {
		if (v === undefined) return 0;
		if (!Number.isInteger(v) || v < 0 || v > 100) throw new Error(`${name} 必须是 0..100 的整数: ${String(v)}`);
		return v;
	};
	const beforeContext = params.beforeContext !== undefined ? ctx(params.beforeContext, "beforeContext") : ctx(params.context, "context");
	const afterContext = params.afterContext !== undefined ? ctx(params.afterContext, "afterContext") : ctx(params.context, "context");
	const maxResults = params.maxResults === undefined ? DEFAULT_MAX_RESULTS : params.maxResults;
	if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > HARD_MAX_RESULTS) {
		throw new Error(`maxResults 必须是 1..${HARD_MAX_RESULTS} 的整数: ${String(params.maxResults)}`);
	}
	const maxDepth = params.maxDepth === undefined ? Infinity : params.maxDepth;
	if (!(maxDepth === Infinity || (Number.isInteger(maxDepth) && maxDepth >= 0))) {
		throw new Error(`maxDepth 必须是非负整数: ${String(params.maxDepth)}`);
	}
	const timeoutMs = params.timeout === undefined ? DEFAULT_TIMEOUT_MS : params.timeout;
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error(`timeout 必须是正数毫秒: ${String(params.timeout)}`);
	const outputMode: GrepOutputMode = params.outputMode ?? "content";
	if (outputMode !== "content" && outputMode !== "files" && outputMode !== "count") {
		throw new Error(`outputMode 必须是 content|files|count: ${String(params.outputMode)}`);
	}
	if (params.fileType) patternsForFileType(params.fileType); // 未知类型提前明确报错
	return {
		literal: Boolean(params.literal),
		ignoreCase: Boolean(params.ignoreCase),
		wholeWord: Boolean(params.wholeWord),
		multiline: Boolean(params.multiline),
		invertMatch: Boolean(params.invertMatch),
		fileType: params.fileType,
		beforeContext,
		afterContext,
		maxResults,
		maxDepth,
		timeoutMs,
		outputMode,
		hidden: Boolean(params.hidden),
		followSymlinks: Boolean(params.followSymlinks),
		respectIgnore: params.respectIgnore === undefined ? true : Boolean(params.respectIgnore),
	};
}

function asArray(v: string | string[] | undefined, name: string): string[] {
	if (v === undefined) return [];
	const list = Array.isArray(v) ? v : [v];
	for (const x of list) if (typeof x !== "string") throw new Error(`${name} 必须是字符串或字符串数组`);
	return list;
}

interface InternalLine extends GrepLine {
	sep?: boolean;
}

interface FileOutcome {
	rel: string;
	matches: GrepMatch[];
	lines: InternalLine[];
	error?: string;
	binary?: boolean;
	large?: boolean;
	scanned: boolean;
}

interface SearchState {
	cfg: GrepConfig;
	compiled: CompiledPattern;
	deadline: number;
	timedOut: boolean;
	signal?: AbortSignal;
	counter: number;
}

function abortError(): Error {
	const e = new Error("grep 搜索已取消");
	e.name = "AbortError";
	return e;
}

function checkState(state: SearchState): void {
	if (state.signal?.aborted) throw abortError();
	if (++state.counter % 256 !== 0) return;
	if (Date.now() > state.deadline) state.timedOut = true;
	if (state.signal?.aborted) throw abortError();
}

function relPosix(cwd: string, abs: string): string {
	const rel = path.relative(cwd, abs);
	return toPosix(rel) || path.basename(abs);
}

/** 字节偏移增量计算器（匹配按起始升序消费，避免 O(n²)） */
class ByteTracker {
	private lastPos = 0;
	private lastByte = 0;
	private text: string;
	constructor(text: string) { this.text = text; }
	byteAt(pos: number): number {
		if (pos < this.lastPos) {
			// 回退（极少见）：从头计算
			this.lastPos = 0;
			this.lastByte = 0;
		}
		this.lastByte += Buffer.byteLength(this.text.slice(this.lastPos, pos), "utf8");
		this.lastPos = pos;
		return this.lastByte;
	}
}

function normalizeMatchText(s: string): string {
	return s.replace(/\r\n/g, "\n");
}

// ---------- 上下文行收集（逐行模式，流式） ----------

class LineCollector {
	lines: InternalLine[] = [];
	private ring: { line: number; text: string }[] = [];
	private lastEmitted = 0;
	private groupOpen = false;
	private pendingAfter = 0;
	private rel: string;
	private before: number;
	private after: number;
	constructor(rel: string, before: number, after: number) {
		this.rel = rel;
		this.before = before;
		this.after = after;
	}

	/** 返回本行是否应作为匹配行输出（由调用方在匹配判定时调用） */
	matchLine(lineNo: number, text: string): void {
		const startNeeded = lineNo - this.before;
		// 相邻（含仅被后置上下文衔接）视为同一组，不插入分隔符；有未输出行间隔才加
		const continuing = startNeeded <= this.lastEmitted + 1;
		if (!continuing && this.lastEmitted > 0) {
			this.lines.push({ path: this.rel, line: 0, text: "", kind: "context", sep: true });
		}
		for (const ctxLine of this.ring) {
			if (ctxLine.line >= Math.max(startNeeded, this.lastEmitted + 1) && ctxLine.line < lineNo) {
				this.lines.push({ path: this.rel, line: ctxLine.line, text: ctxLine.text, kind: "context" });
				this.lastEmitted = ctxLine.line;
			}
		}
		this.lines.push({ path: this.rel, line: lineNo, text, kind: "match" });
		this.lastEmitted = lineNo;
		this.groupOpen = true;
		this.pendingAfter = this.after;
	}

	otherLine(lineNo: number, text: string): void {
		if (this.groupOpen && this.pendingAfter > 0 && lineNo === this.lastEmitted + 1) {
			this.lines.push({ path: this.rel, line: lineNo, text, kind: "context" });
			this.lastEmitted = lineNo;
			this.pendingAfter--;
			if (this.pendingAfter === 0) this.groupOpen = false;
		}
	}

	pushRing(lineNo: number, text: string): void {
		this.ring.push({ line: lineNo, text });
		const keep = Math.max(this.before, 1);
		while (this.ring.length > keep) this.ring.shift();
	}
}

// ---------- 单文件：逐行流式搜索 ----------

async function searchFileLines(
	state: SearchState,
	abs: string,
	rel: string,
): Promise<FileOutcome> {
	const { cfg, compiled } = state;
	const outcome: FileOutcome = { rel, matches: [], lines: [], scanned: true };
	const collector = new LineCollector(rel, cfg.beforeContext, cfg.afterContext);
	const wantLines = cfg.outputMode === "content";
	let buffer = "";
	let lineNo = 0;
	let lineStartChar = 0;
	let lineStartByte = 0;
	let probedBytes = 0;
	let binary = false;

	const processLine = (rawLine: string, lineStartCharAt: number, lineStartByteAt: number): void => {
		lineNo++;
		const lineText = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
		const found = compiled.findAll(lineText);
		const isInvertHit = cfg.invertMatch && found.length === 0;
		const hitMatches: PatternMatch[] = cfg.invertMatch
			? isInvertHit
				? [{ text: lineText, start: 0, end: lineText.length, groups: [], namedGroups: {} }]
				: []
			: found;
		if (hitMatches.length > 0) {
			if (wantLines) collector.matchLine(lineNo, lineText);
			let groupTextStart = 0;
			let groupByteStart = 0;
			for (const m of hitMatches) {
				groupByteStart += Buffer.byteLength(lineText.slice(groupTextStart, m.start), "utf8");
				groupTextStart = m.start;
				outcome.matches.push({
					path: rel,
					line: lineNo,
					column: m.start + 1,
					endLine: lineNo,
					endColumn: m.end + 1,
					text: normalizeMatchText(m.text),
					lineText,
					groups: m.groups,
					namedGroups: m.namedGroups,
					byteOffset: lineStartByteAt + groupByteStart,
					charOffset: lineStartCharAt + m.start,
				});
			}
		} else if (wantLines) {
			collector.otherLine(lineNo, lineText);
		}
		if (wantLines) collector.pushRing(lineNo, lineText);
	};

	const stream = fs.createReadStream(abs, { highWaterMark: 64 * 1024 });
	const decoder = new StringDecoder("utf8");
	try {
		for await (const chunk of stream) {
			checkState(state);
			if (state.timedOut) { stream.destroy(); break; }
			const buf = chunk as Buffer;
			if (probedBytes < BINARY_PROBE_BYTES) {
				const probe = buf.subarray(0, BINARY_PROBE_BYTES - probedBytes);
				probedBytes += buf.length;
				if (probe.includes(0)) { binary = true; stream.destroy(); break; }
			}
			buffer += decoder.write(buf);
			let idx: number;
			while ((idx = buffer.indexOf("\n")) >= 0) {
				const rawWithNl = buffer.slice(0, idx + 1);
				const rawLine = rawWithNl.slice(0, -1);
				processLine(rawLine, lineStartChar, lineStartByte);
				lineStartChar += rawWithNl.length;
				lineStartByte += Buffer.byteLength(rawWithNl, "utf8");
				buffer = buffer.slice(idx + 1);
				checkState(state);
				if (state.timedOut) break;
			}
			if (state.timedOut) break;
		}
	} catch (e) {
		if ((e as Error).name === "AbortError") throw e;
		outcome.error = (e as Error).message;
		outcome.matches = [];
		outcome.lines = [];
		return outcome;
	}
	if (binary) {
		outcome.binary = true;
		outcome.matches = [];
		outcome.lines = [];
		return outcome;
	}
	if (!state.timedOut) {
		buffer += decoder.end();
		if (buffer.length > 0) {
			processLine(buffer, lineStartChar, lineStartByte);
		}
	}
	outcome.lines = collector.lines;
	return outcome;
}

// ---------- 单文件：多行缓冲搜索 ----------

function buildLineIndex(text: string): { starts: number[]; texts: string[] } {
	const starts: number[] = [0];
	const texts: string[] = [];
	let pos = 0;
	while (true) {
		const nl = text.indexOf("\n", pos);
		if (nl < 0) {
			const last = text.slice(pos);
			texts.push(last.endsWith("\r") ? last.slice(0, -1) : last);
			break;
		}
		const raw = text.slice(pos, nl);
		texts.push(raw.endsWith("\r") ? raw.slice(0, -1) : raw);
		pos = nl + 1;
		starts.push(pos);
		if (pos >= text.length) break;
	}
	// starts[i] 是第 i+1 行的起点；texts 与行一一对应（末尾换行不产生多余空行，与逐行模式一致）
	while (starts.length > texts.length) starts.pop();
	return { starts, texts };
}

function lineAt(starts: number[], pos: number): number {
	let lo = 0, hi = starts.length - 1, ans = 0;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (starts[mid] <= pos) { ans = mid; lo = mid + 1; } else hi = mid - 1;
	}
	return ans; // 0 起始行号
}

async function searchFileMultiline(
	state: SearchState,
	abs: string,
	rel: string,
): Promise<FileOutcome> {
	const { cfg, compiled } = state;
	const outcome: FileOutcome = { rel, matches: [], lines: [], scanned: true };
	let buf: Buffer;
	try {
		const chunks: Buffer[] = [];
		let total = 0;
		for await (const chunk of fs.createReadStream(abs, { highWaterMark: 64 * 1024 })) {
			checkState(state);
			const b = chunk as Buffer;
			total += b.length;
			if (total > MAX_MULTILINE_BYTES) {
				outcome.large = true;
				return outcome;
			}
			chunks.push(b);
			if (state.timedOut) break;
		}
		buf = Buffer.concat(chunks);
	} catch (e) {
		if ((e as Error).name === "AbortError") throw e;
		outcome.error = (e as Error).message;
		return outcome;
	}
	if (buf.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
		outcome.binary = true;
		return outcome;
	}
	const text = new TextDecoder("utf-8").decode(buf);
	const { starts, texts } = buildLineIndex(text);
	const tracker = new ByteTracker(text);
	const all = compiled.findAll(text);

	const matchedLines = new Set<number>();
	for (const m of all) {
		const sl = lineAt(starts, m.start);
		const el = lineAt(starts, Math.max(m.start, m.end - 1));
		for (let l = sl; l <= el; l++) matchedLines.add(l);
	}

	const emitMatch = (m: PatternMatch): void => {
		const sl = lineAt(starts, m.start);
		const el = lineAt(starts, m.end);
		outcome.matches.push({
			path: rel,
			line: sl + 1,
			column: m.start - starts[sl] + 1,
			endLine: el + 1,
			endColumn: m.end - starts[el] + 1,
			text: normalizeMatchText(m.text),
			lineText: texts[sl] ?? "",
			groups: m.groups,
			namedGroups: m.namedGroups,
			byteOffset: tracker.byteAt(m.start),
			charOffset: m.start,
		});
	};

	if (!cfg.invertMatch) {
		for (const m of all) emitMatch(m);
	} else {
		for (let li = 0; li < texts.length; li++) {
			if (matchedLines.has(li)) continue;
			const lineText = texts[li];
			outcome.matches.push({
				path: rel,
				line: li + 1,
				column: 1,
				endLine: li + 1,
				endColumn: lineText.length + 1,
				text: lineText,
				lineText,
				groups: [],
				namedGroups: {},
				byteOffset: tracker.byteAt(starts[li]),
				charOffset: starts[li],
			});
		}
	}

	if (cfg.outputMode === "content" && outcome.matches.length > 0) {
		const hitLines = new Set<number>();
		for (const m of outcome.matches) {
			for (let l = m.line - 1; l <= m.endLine - 1; l++) hitLines.add(l);
		}
		const ranges: { from: number; to: number }[] = [];
		for (const l of [...hitLines].sort((a, b) => a - b)) {
			const from = Math.max(0, l - cfg.beforeContext);
			const to = Math.min(texts.length - 1, l + cfg.afterContext);
			const last = ranges[ranges.length - 1];
			if (last && from <= last.to + 1) last.to = Math.max(last.to, to);
			else ranges.push({ from, to });
		}
		ranges.forEach((r, idx) => {
			if (idx > 0) outcome.lines.push({ path: rel, line: 0, text: "", kind: "context", sep: true });
			for (let l = r.from; l <= r.to; l++) {
				outcome.lines.push({
					path: rel,
					line: l + 1,
					text: texts[l] ?? "",
					kind: hitLines.has(l) ? "match" : "context",
				});
			}
		});
	}
	return outcome;
}

async function searchFile(state: SearchState, abs: string, rel: string): Promise<FileOutcome> {
	return state.cfg.multiline
		? searchFileMultiline(state, abs, rel)
		: searchFileLines(state, abs, rel);
}

// ---------- 文件收集（遍历 + 过滤） ----------

interface CollectState {
	cfg: GrepConfig;
	cwd: string;
	include: FilterPattern[];
	exclude: FilterPattern[];
	errors: { path: string; message: string }[];
	errorCount: number;
	signal?: AbortSignal;
}

function recordError(cs: CollectState, p: string, message: string): void {
	cs.errorCount++;
	if (cs.errors.length < 20) cs.errors.push({ path: p, message });
}

function findGitRoot(startDir: string): string | null {
	let dir = startDir;
	while (true) {
		if (fs.existsSync(path.join(dir, ".git"))) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

function ancChain(fromTop: string, to: string): string[] {
	const chain: string[] = [];
	let cur = to;
	while (true) {
		chain.unshift(cur);
		if (cur === fromTop) break;
		const parent = path.dirname(cur);
		if (parent === cur) break;
		cur = parent;
	}
	return chain;
}

async function classifyEntry(abs: string, d: fs.Dirent): Promise<"file" | "directory" | "other"> {
	if (d.isFile()) return "file";
	if (d.isDirectory()) return "directory";
	if (d.isSymbolicLink()) {
		try {
			const st = await fsp.stat(abs);
			return st.isFile() ? "file" : st.isDirectory() ? "directory" : "other";
		} catch {
			return "other";
		}
	}
	return "other";
}

function fileFiltersPass(cs: CollectState, abs: string): boolean {
	const relCwd = relPosix(cs.cwd, abs);
	const base = path.basename(abs);
	const candidates = [relCwd, base];
	if (cs.include.length > 0 && !candidates.some((c) => matchesAnyFilter(cs.include, c, false))) return false;
	if (cs.exclude.length > 0 && candidates.some((c) => matchesAnyFilter(cs.exclude, c, false))) return false;
	if (cs.cfg.fileType && !matchesFileType(cs.cfg.fileType, relCwd)) return false;
	return true;
}

async function walkDir(
	cs: CollectState,
	targetRoot: string,
	dirAbs: string,
	level: number,
	matcher: GrepIgnoreMatcher | null,
	ancestorReals: Set<string>,
	addFile: (abs: string) => void,
	counter: { n: number },
): Promise<void> {
	if (cs.signal?.aborted) throw abortError();
	if (Number.isFinite(cs.cfg.maxDepth) && level > cs.cfg.maxDepth) return;
	let entries: fs.Dirent[];
	try {
		entries = await fsp.readdir(dirAbs, { withFileTypes: true });
	} catch (e) {
		recordError(cs, relPosix(cs.cwd, dirAbs), (e as Error).message);
		return;
	}
	entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	for (const entry of entries) {
		if (++counter.n % 256 === 0 && cs.signal?.aborted) throw abortError();
		const abs = path.join(dirAbs, entry.name);
		const rawIsSymlink = entry.isSymbolicLink();
		const type = rawIsSymlink ? await classifyEntry(abs, entry) : entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other";
		if (entry.name === ".git" && type === "directory") continue; // .git 恒跳过
		if (!cs.cfg.hidden && entry.name.startsWith(".")) continue;
		if (matcher && matcher.isIgnored(abs, type === "directory")) continue;
		const relCwd = relPosix(cs.cwd, abs);
		if (type === "directory") {
			if (cs.exclude.length > 0 && matchesAnyFilter(cs.exclude, relCwd, true)) continue;
			const descendable = !rawIsSymlink || cs.cfg.followSymlinks;
			if (!descendable) continue;
			if (Number.isFinite(cs.cfg.maxDepth) && level >= cs.cfg.maxDepth) continue;
			if (matcher && cs.cfg.respectIgnore) {
				const gitHere = hasGitContext(cs, dirAbs);
				matcher.loadDirRules(abs, gitHere);
			}
			let childAncestors = ancestorReals;
			if (cs.cfg.followSymlinks) {
				let real: string;
				try { real = await fsp.realpath(abs); } catch { continue; }
				if (ancestorReals.has(real)) continue;
				childAncestors = new Set(ancestorReals);
				childAncestors.add(real);
			}
			await walkDir(cs, targetRoot, abs, level + 1, matcher, childAncestors, addFile, counter);
		} else if (type === "file") {
			if (!fileFiltersPass(cs, abs)) continue;
			if (Number.isFinite(cs.cfg.maxDepth) && level > cs.cfg.maxDepth) continue;
			addFile(abs);
		}
	}
}

function hasGitContext(cs: CollectState, dirAbs: string): boolean {
	// 当前目录链是否处于 git 仓库内：向上查找 .git（与 findGitRoot 同判定，逐目录缓存由 matcher 调用频率可接受）
	return findGitRoot(dirAbs) !== null;
}

async function collectFiles(
	cs: CollectState,
	targets: string[],
): Promise<string[]> {
	const out: string[] = [];
	const seen = new Set<string>();
	const counter = { n: 0 };
	const push = (abs: string): void => {
		const key = path.resolve(abs);
		if (seen.has(key)) return;
		seen.add(key);
		out.push(abs);
	};
	for (const targetAbs of targets) {
		let st: fs.Stats;
		try {
			st = await fsp.stat(targetAbs);
		} catch {
			throw new Error(`搜索路径不存在: ${targetAbs}`);
		}
		if (st.isFile()) {
			if (fileFiltersPass(cs, targetAbs)) push(targetAbs);
			continue;
		}
		if (!st.isDirectory()) continue;
		// 忽略链：git 根（或目标根）→ 目标根 逐级加载
		let matcher: GrepIgnoreMatcher | null = null;
		if (cs.cfg.respectIgnore) {
			matcher = new GrepIgnoreMatcher();
			const gitRoot = findGitRoot(targetAbs);
			const top = gitRoot ?? targetAbs;
			for (const dir of ancChain(top, targetAbs)) {
				matcher.loadDirRules(dir, gitRoot !== null);
			}
		}
		const ancestors = new Set<string>();
		if (cs.cfg.followSymlinks) {
			try { ancestors.add(await fsp.realpath(targetAbs)); } catch { /* ignore */ }
		}
		await walkDir(cs, targetAbs, targetAbs, 0, matcher, ancestors, push, counter);
	}
	return out;
}

// ---------- 主入口 ----------

export async function runGrep(cwd: string, params: GrepParams, signal?: AbortSignal): Promise<GrepResult> {
	const cfg = resolveGrepConfig(params);
	if (signal?.aborted) throw abortError();
	const compiled = compilePattern(params.pattern, {
		literal: cfg.literal,
		ignoreCase: cfg.ignoreCase,
		multiline: cfg.multiline,
		wholeWord: cfg.wholeWord,
	});
	const include = asArray(params.include, "include").map(parseFilterPattern);
	const exclude = asArray(params.exclude, "exclude").map(parseFilterPattern);
	const targetStrings: string[] = [];
	if (params.path !== undefined) targetStrings.push(params.path);
	if (params.paths !== undefined) {
		if (!Array.isArray(params.paths)) throw new Error("paths 必须是字符串数组");
		for (const p of params.paths) {
			if (typeof p !== "string" || !p) throw new Error("paths 必须是字符串数组");
			targetStrings.push(p);
		}
	}
	if (targetStrings.length === 0) targetStrings.push(".");
	const targets = targetStrings.map((p) => path.resolve(cwd, p));

	const collectState: CollectState = {
		cfg,
		cwd,
		include,
		exclude,
		errors: [],
		errorCount: 0,
		signal,
	};
	const files = await collectFiles(collectState, targets);

	const state: SearchState = {
		cfg,
		compiled,
		deadline: Date.now() + cfg.timeoutMs,
		timedOut: false,
		signal,
		counter: 0,
	};

	const outcomes: (FileOutcome | undefined)[] = new Array(files.length);
	let nextIndex = 0;
	let schedulingStopped = false;
	let foundApprox = 0;
	const worker = async (): Promise<void> => {
		while (true) {
			if (state.timedOut || schedulingStopped) return;
			if (signal?.aborted) throw abortError();
			const idx = nextIndex++;
			if (idx >= files.length) return;
			const abs = files[idx];
			const rel = relPosix(cwd, abs);
			let outcome: FileOutcome;
			try {
				outcome = await searchFile(state, abs, rel);
			} catch (e) {
				if ((e as Error).name === "AbortError") throw e;
				outcome = { rel, matches: [], lines: [], error: (e as Error).message, scanned: true };
			}
			outcomes[idx] = outcome;
			foundApprox += outcome.matches.length;
			if (foundApprox >= cfg.maxResults && !state.timedOut) schedulingStopped = true;
		}
	};
	await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(files.length, 1)) }, () => worker()));

	// 汇总（按候选顺序）
	const matches: GrepMatch[] = [];
	const lines: GrepLine[] = [];
	const internalLines: InternalLine[] = [];
	const fileCounts: { path: string; count: number }[] = [];
	let scannedFiles = 0;
	let filesMatched = 0;
	let skippedBinary = 0;
	let skippedLarge = 0;
	let errorCount = collectState.errorCount;
	const errors = [...collectState.errors];
	let truncated = schedulingStopped;
	for (const outcome of outcomes) {
		if (!outcome) continue;
		if (outcome.scanned) scannedFiles++;
		if (outcome.binary) skippedBinary++;
		if (outcome.large) skippedLarge++;
		if (outcome.error) {
			errorCount++;
			if (errors.length < 20) errors.push({ path: outcome.rel, message: outcome.error });
		}
		if (outcome.matches.length > 0) {
			filesMatched++;
			fileCounts.push({ path: outcome.rel, count: outcome.matches.length });
		}
		for (const m of outcome.matches) {
			if (matches.length < cfg.maxResults) matches.push(m);
			else truncated = true;
		}
		if (cfg.outputMode === "content") {
			for (const l of outcome.lines) internalLines.push(l);
		}
	}
	const totalMatches = fileCounts.reduce((s, f) => s + f.count, 0);
	if (state.timedOut) truncated = true;
	const status: GrepResult["stats"]["status"] = state.timedOut ? "timeout" : truncated ? "truncated" : "complete";

	for (const l of internalLines) {
		if (l.sep) continue;
		lines.push({ path: l.path, line: l.line, text: l.text, kind: l.kind });
	}

	const header = `[grep "${params.pattern}"] 命中 ${Math.min(totalMatches, cfg.maxResults)} 处（${filesMatched} 个文件，扫描 ${scannedFiles} 个文件）${truncated ? "（已达上限截断）" : ""}${state.timedOut ? "（超时停止，部分结果）" : ""}`;
	let body: string;
	if (cfg.outputMode === "files") {
		body = fileCounts.map((f) => f.path).join("\n") || "(无匹配内容)";
	} else if (cfg.outputMode === "count") {
		body = fileCounts.map((f) => `${f.path}:${f.count}`).join("\n") || "(无匹配内容)";
	} else {
		const rendered: string[] = [];
		let needSep = false;
		for (const l of internalLines) {
			if (l.sep) { needSep = true; continue; }
			if (needSep && rendered.length > 0) rendered.push("--");
			needSep = false;
			rendered.push(l.kind === "match" ? `${l.path}:${l.line}: ${l.text}` : `${l.path}:${l.line}- ${l.text}`);
		}
		body = rendered.join("\n") || "(无匹配内容)";
	}

	return {
		matches,
		lines,
		files: fileCounts.map((f) => f.path),
		fileCounts,
		stats: {
			scannedFiles,
			filesMatched,
			totalMatches: Math.min(totalMatches, cfg.maxResults),
			truncated,
			timedOut: state.timedOut,
			skippedBinary,
			skippedLarge,
			errors: errorCount,
			status,
		},
		config: cfg,
		errors,
		text: `${header}\n${body}`,
	};
}
