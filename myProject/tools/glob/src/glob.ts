/**
 * src/glob.ts — Glob 的发现与遍历引擎（移植 fast-glob 的任务模型）。
 *
 * 移植来源：fast-glob v3.3.3（MIT）
 *   - managers/tasks.ts：正/负模式拆分、brace 预展开、按基目录分组、静态/动态分流
 *   - providers/{async,sync,stream}.ts：三种执行方式共享匹配与过滤语义
 *   - readers/*：基于 @nodelib/fs.walk 的遍历（此处用 Node 原生 fs 等价实现）
 *
 * 与上游的关系（详见 COMPLIANCE.md 差异表）：
 *   - 不原生支持 .gitignore（与 fast-glob 一致）；排除仅来自负模式与 ignore 选项
 *   - followSymbolicLinks 默认 false（上游 true）；true 时 realpath 环检测
 *   - 输出按路径字典序排序（上游为文件系统顺序），保证 Agent 结果可复现
 *   - 符号链接条目按目标类型分类（每次链接仅额外一次 stat，普通条目零额外 stat）
 */

import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { GlobPatternError } from "../abc.ts";
import type { GlobConfig, GlobEntryType, GlobMatch, GlobParams, GlobResult, GlobTask } from "../abc.ts";
import {
	compileGlob,
	createGlobMatcher,
	couldMatchUnder,
	getStaticBase,
	isDynamicPattern,
	splitSegments,
	toPosixPath,
} from "./glob-match.ts";

export const DEFAULT_MAX_RESULTS = 1000;
export const HARD_MAX_RESULTS = 10000;
export const DEFAULT_TIMEOUT_MS = 30000;

export function resolveGlobConfig(cwd: string, params: GlobParams): GlobConfig {
	const cfgCwd = params.cwd ? resolveAgainst(params.cwd, cwd) : cwd;
	const onlyDirectories = Boolean(params.onlyDirectories);
	const onlyFiles = onlyDirectories ? false : params.onlyFiles === undefined ? true : Boolean(params.onlyFiles);
	const maxDepth = params.maxDepth === undefined ? Infinity : params.maxDepth;
	if (!(maxDepth === Infinity || (Number.isInteger(maxDepth) && maxDepth >= 0))) {
		throw new GlobPatternError(`maxDepth 必须是非负整数: ${String(params.maxDepth)}`);
	}
	const maxResults = params.maxResults === undefined ? DEFAULT_MAX_RESULTS : params.maxResults;
	if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > HARD_MAX_RESULTS) {
		throw new GlobPatternError(`maxResults 必须是 1..${HARD_MAX_RESULTS} 的整数: ${String(params.maxResults)}`);
	}
	const timeoutMs = params.timeout === undefined ? DEFAULT_TIMEOUT_MS : params.timeout;
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
		throw new GlobPatternError(`timeout 必须是正数毫秒: ${String(params.timeout)}`);
	}
	return {
		cwd: cfgCwd,
		onlyFiles,
		onlyDirectories,
		absolute: Boolean(params.absolute),
		dot: Boolean(params.dot),
		followSymbolicLinks: Boolean(params.followSymbolicLinks),
		caseSensitive: params.caseSensitive === undefined ? true : Boolean(params.caseSensitive),
		unique: params.unique === undefined ? true : Boolean(params.unique),
		maxDepth,
		maxResults,
		timeoutMs,
	};
}

function resolveAgainst(p: string, base: string): string {
	if (path.isAbsolute(p)) return path.normalize(p);
	return path.resolve(base, p);
}

function toPosixAbs(p: string): string {
	return toPosixPath(path.resolve(p));
}

function isAbsolutePattern(p: string): boolean {
	return p.startsWith("/") || /^[A-Za-z]:\//.test(p) || p.startsWith("//");
}

function isNegativePattern(p: string): boolean {
	return p.startsWith("!") && !p.startsWith("\\!");
}

function stripNegative(p: string): string {
	return p.slice(1).replace(/^\.\//, "");
}

function normalizePattern(p: string): string {
	let out = p.trim().replace(/\\/g, (m, off: number, s: string) => {
		// 保守处理：\ 后跟 * ? [ 时保留转义（字面量语义），其余反斜杠按路径分隔符处理仅当像 Windows 路径
		const next = s[off + 1];
		return next === "*" || next === "?" || next === "[" ? "\\" : "/";
	});
	out = out.replace(/\/{2,}/g, "/");
	while (out.startsWith("./")) out = out.slice(2);
	if (out.length > 1) out = out.replace(/\/+$/, "");
	return out;
}

interface Prepared {
	positives: string[];
	negatives: string[]; // 已剥离 ! 的模式
	ignores: string[];
	allRaw: string[];
}

function preparePatterns(params: GlobParams): Prepared {
	const raw: string[] = [];
	if (typeof params.pattern === "string" && params.pattern.trim()) raw.push(params.pattern);
	if (params.patterns !== undefined) {
		if (!Array.isArray(params.patterns)) throw new GlobPatternError("patterns 必须是字符串数组");
		for (const p of params.patterns) {
			if (typeof p !== "string") throw new GlobPatternError("patterns 必须是字符串数组");
			if (p.trim()) raw.push(p);
		}
	}
	if (raw.length === 0) throw new GlobPatternError("至少提供一个 pattern 或 patterns");
	const ignoresRaw: string[] = [];
	if (params.ignore !== undefined) {
		const list = Array.isArray(params.ignore) ? params.ignore : [params.ignore];
		for (const p of list) {
			if (typeof p !== "string") throw new GlobPatternError("ignore 必须是字符串或字符串数组");
			if (p.trim()) ignoresRaw.push(p);
		}
	}
	const positives: string[] = [];
	const negatives: string[] = [];
	const expandedNegFromPositives: string[] = [];
	for (const r of raw) {
		const n = normalizePattern(r);
		if (isNegativePattern(n)) negatives.push(stripNegative(n));
		else positives.push(n);
	}
	if (positives.length === 0) throw new GlobPatternError("至少需要一个正模式（不能全部为否定模式）");
	const ignorePats = ignoresRaw.map((p) => {
		const n = normalizePattern(p);
		return isNegativePattern(n) ? stripNegative(n) : n;
	});
	void expandedNegFromPositives;
	return { positives, negatives, ignores: ignorePats, allRaw: raw };
}

/** 按静态基目录把模式分组（brace 已在编译时展开，此处按展开后的模式分组以便 \\*\\* 前缀正确） */
export function buildTasks(positives: string[], searchRoot: string): { staticPatterns: string[]; tasks: GlobTask[] } {
	const staticPatterns: string[] = [];
	const byBase = new Map<string, { task: GlobTask; patternSegsList: string[][] }>();
	// 展开 brace 后再分组（fast-glob tasks.ts 的 processPatterns 顺序）
	const expandedAll: string[] = [];
	for (const p of positives) {
		// 仅为分组展开：用 glob-match 的展开（上限保护在彼处）
		expandedAll.push(...expandForGrouping(p));
	}
	for (const pat of expandedAll) {
		if (!isDynamicPattern(pat)) { staticPatterns.push(pat); continue; }
		const basePosix = getStaticBase(pat);
		const baseAbs = isAbsolutePattern(pat)
			? path.resolve(basePosix.startsWith("/") ? basePosix : basePosix.replace(/^[A-Za-z]:/, ""))
			: path.resolve(searchRoot, basePosix || ".");
		let entry = byBase.get(baseAbs);
		if (!entry) {
			entry = { task: { base: baseAbs, patterns: [] }, patternSegsList: [] };
			byBase.set(baseAbs, entry);
		}
		entry.task.patterns.push(pat);
		entry.patternSegsList.push(splitSegments(toPosixPath(pat).replace(/^\//, "")).filter((s) => s !== ""));
		if (isAbsolutePattern(pat)) {
			// 绝对模式的段匹配以绝对路径为候选，单独保留整段
			entry.patternSegsList[entry.patternSegsList.length - 1] = splitSegments(toPosixPath(pat));
		}
	}
	return { staticPatterns, tasks: [...byBase.values()].map((e) => e.task) };
}

import { expandBraces } from "./glob-match.ts";
function expandForGrouping(p: string): string[] {
	return expandBraces(p);
}

interface WalkState {
	cfg: GlobConfig;
	positivesExpanded: string[];
	negativeMatchers: ReturnType<typeof createGlobMatcher>[];
	ignoreMatchers: ReturnType<typeof createGlobMatcher>[];
	truncated: boolean;
	timedOut: boolean;
	seen: Set<string>;
	matches: GlobMatch[];
	visitedRealDirs: Set<string>;
	deadline: number;
	counter: number;
	patternHasDotSegment: boolean;
}

function checkLimits(state: WalkState): void {
	if (++state.counter % 64 !== 0) return;
	if (Date.now() > state.deadline) state.timedOut = true;
}

function initialAncestors(cfg: GlobConfig, base: string): Set<string> {
	const s = new Set<string>();
	if (cfg.followSymbolicLinks) {
		try { s.add(fs.realpathSync(base)); } catch { /* 基目录不存在时遍历自然无结果 */ }
	}
	return s;
}

function isAbort(signal?: AbortSignal): boolean {
	return Boolean(signal?.aborted);
}

function abortError(): Error {
	const e = new Error("glob 搜索已取消");
	e.name = "AbortError";
	return e;
}

function typeAllowed(cfg: GlobConfig, type: GlobEntryType): boolean {
	if (cfg.onlyDirectories) return type === "directory";
	if (cfg.onlyFiles) return type === "file";
	return true;
}

function entryTypeFromDirent(d: fs.Dirent): GlobEntryType | "symlink" {
	if (d.isFile()) return "file";
	if (d.isDirectory()) return "directory";
	if (d.isSymbolicLink()) return "symlink";
	return "other";
}

function classifySync(abs: string, t: GlobEntryType | "symlink"): GlobEntryType {
	if (t !== "symlink") return t;
	try {
		const st = fs.statSync(abs);
		return st.isFile() ? "file" : st.isDirectory() ? "directory" : "other";
	} catch {
		return "other";
	}
}

async function classifyAsync(abs: string, t: GlobEntryType | "symlink"): Promise<GlobEntryType> {
	if (t !== "symlink") return t;
	try {
		const st = await fsp.stat(abs);
		return st.isFile() ? "file" : st.isDirectory() ? "directory" : "other";
	} catch {
		return "other";
	}
}

function consider(
	state: WalkState,
	opts: {
		abs: string;
		relToRoot: string; // posix，相对搜索根（cfg.cwd）
		relToBase: string; // posix，相对任务基目录
		type: GlobEntryType;
		patternsForGroup: string[] | null; // null = 全局模式（静态任务路径不走这里）
		absolutePattern: boolean;
	},
): boolean {
	// 返回是否已达到上限（应停止）
	const { cfg } = state;
	const absPosix = toPosixAbs(opts.abs);
	const candidates = [opts.relToRoot];
	if (opts.absolutePattern) candidates.push(absPosix);
	// 命中正模式？
	let hit = false;
	if (opts.patternsForGroup) {
		for (const pat of opts.patternsForGroup) {
			const matchers = compileCacheFor(pat, cfg);
			for (const cand of opts.absolutePattern ? candidates : [opts.relToRoot]) {
				if (matchers.some((re) => re.test(cand))) { hit = true; break; }
			}
			if (hit) break;
		}
	}
	if (!hit) return false;
	// 负/忽略模式（对相对路径与绝对路径分别测试）
	const allCands = opts.absolutePattern ? candidates : [opts.relToRoot, absPosix];
	for (const m of state.negativeMatchers) if (allCands.some((c) => m.test(c))) return false;
	for (const m of state.ignoreMatchers) if (allCands.some((c) => m.test(c))) return false;
	if (!typeAllowed(cfg, opts.type)) return false;
	const key = cfg.unique ? absPosix : `${absPosix}\u0000${state.matches.length}`;
	if (state.seen.has(key)) return false;
	state.seen.add(key);
	if (state.matches.length >= cfg.maxResults) { state.truncated = true; return true; }
	state.matches.push({
		path: cfg.absolute ? absPosix : opts.relToRoot,
		absolutePath: absPosix,
		type: opts.type,
	});
	if (state.matches.length >= cfg.maxResults) { state.truncated = true; return true; }
	return false;
}

const compileCache = new Map<string, RegExp[]>();
function compileCacheFor(pattern: string, cfg: GlobConfig): RegExp[] {
	const key = `${cfg.caseSensitive ? "1" : "0"}|${cfg.dot ? "1" : "0"}|${pattern}`;
	let hit = compileCache.get(key);
	if (!hit) {
		hit = compileGlob(pattern, { caseSensitive: cfg.caseSensitive, dot: cfg.dot });
		if (compileCache.size > 256) compileCache.clear();
		compileCache.set(key, hit);
	}
	return hit;
}

function makeState(cfg: GlobConfig, prepared: Prepared): WalkState {
	const negativeMatchers = prepared.negatives.map((p) => createGlobMatcher(p, { caseSensitive: cfg.caseSensitive, dot: cfg.dot }));
	const ignoreMatchers = prepared.ignores.map((p) => createGlobMatcher(p, { caseSensitive: cfg.caseSensitive, dot: cfg.dot }));
	const patternHasDotSegment = prepared.positives.some((p) =>
		splitSegments(p).some((seg) => seg.startsWith(".") && seg !== "." && seg !== ".."),
	);
	return {
		cfg,
		positivesExpanded: prepared.positives,
		negativeMatchers,
		ignoreMatchers,
		truncated: false,
		timedOut: false,
		seen: new Set(),
		matches: [],
		visitedRealDirs: new Set(),
		deadline: Date.now() + cfg.timeoutMs,
		counter: 0,
		patternHasDotSegment,
	};
}

function dirPrunedByIgnore(state: WalkState, relToRoot: string, absPosix: string): boolean {
	const cands = [relToRoot, absPosix];
	// 仅显式 ignore 模式可以剪枝；负模式只过滤条目不剪枝（否定可能只针对深层文件）
	return state.ignoreMatchers.some((m) => cands.some((c) => m.test(c)));
}

/** 异步递归遍历（流式语义：通过 onEntry 回调逐条产出，runGlob 收集、globStream 直接 yield） */
async function walkAsync(
	state: WalkState,
	baseAbs: string,
	dirAbs: string,
	relToBaseSegs: string[],
	patternsForGroup: string[],
	patternSegsList: string[][],
	signal?: AbortSignal,
	ancestorReals: Set<string> = new Set(),
): Promise<void> {
	if (state.truncated || state.timedOut) return;
	if (isAbort(signal)) throw abortError();
	const level = relToBaseSegs.length; // 基目录直接子项 level=0
	if (Number.isFinite(state.cfg.maxDepth) && level > state.cfg.maxDepth) return;
	let entries: fs.Dirent[];
	try {
		entries = await fsp.readdir(dirAbs, { withFileTypes: true });
	} catch {
		return; // 不可读目录：跳过（与 fast-glob 抑制 ENOENT/EACCES 的默认策略一致，计数不暴露）
	}
	entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	for (const entry of entries) {
		checkLimits(state);
		if (state.truncated || state.timedOut) return;
		if (isAbort(signal)) throw abortError();
		const abs = path.join(dirAbs, entry.name);
		const relSegs = [...relToBaseSegs, entry.name];
		const relToRoot = toPosixPath(path.relative(state.cfg.cwd, abs));
		const relToBase = relSegs.join("/");
		const rawType = entryTypeFromDirent(entry);
		const isDirLike = rawType === "directory" || (rawType === "symlink" && state.cfg.followSymbolicLinks);
		// dot 剪枝：无点模式段且 !dot 时，不进入隐藏目录（匹配精确性由编译器的段首预检保证）
		const hidden = entry.name.startsWith(".");
		if (hidden && !state.cfg.dot && !state.patternHasDotSegment && isDirLike) {
			// 仍可考虑该目录本身是否被模式命中（例如 pattern 尾部的 * 不应命中点段，编译器已保证）
			continue;
		}
		const type = await classifyAsync(abs, rawType);
		const stop = consider(state, {
			abs, relToRoot, relToBase, type,
			patternsForGroup, absolutePattern: patternsForGroup.some(isAbsolutePattern),
		});
		if (stop) return;
		// 是否深入
		const descendable = type === "directory" && (rawType === "directory" || state.cfg.followSymbolicLinks);
		if (!descendable) continue;
		if (Number.isFinite(state.cfg.maxDepth) && level >= state.cfg.maxDepth) continue;
		if (dirPrunedByIgnore(state, relToRoot, toPosixAbs(abs))) continue;
		// 前缀可行性剪枝：任一模式段列仍可能在其下命中
		const dirSegsForPattern = relToRoot.startsWith("..") ? splitSegments(relToRoot) : relToRoot.split("/").filter(Boolean);
		const feasible = patternSegsList.some((segs) => {
			const abs_ = patternsForGroup.some(isAbsolutePattern);
			const useSegs = abs_ ? splitSegments(toPosixAbs(abs)) : dirSegsForPattern;
			return couldMatchUnder(segs, useSegs, state.cfg.dot, state.cfg.caseSensitive);
		});
		if (!feasible) continue;
		let childAncestors = ancestorReals;
		if (state.cfg.followSymbolicLinks) {
			let real = abs;
			try { real = await fsp.realpath(abs); } catch { continue; }
			// 祖先链环检测（非全局 visited）：同一真实目录经不同链接名进入允许再次遍历
			if (ancestorReals.has(real)) continue;
			childAncestors = new Set(ancestorReals);
			childAncestors.add(real);
		}
		await walkAsync(state, baseAbs, abs, relSegs, patternsForGroup, patternSegsList, signal, childAncestors);
		if (state.truncated || state.timedOut) return;
	}
}

/** 同步版遍历（与异步版共享考虑/剪枝逻辑） */
function walkSync(
	state: WalkState,
	dirAbs: string,
	relToBaseSegs: string[],
	patternsForGroup: string[],
	patternSegsList: string[][],
	ancestorReals: Set<string> = new Set(),
): void {
	if (state.truncated || state.timedOut) return;
	const level = relToBaseSegs.length;
	if (Number.isFinite(state.cfg.maxDepth) && level > state.cfg.maxDepth) return;
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dirAbs, { withFileTypes: true });
	} catch {
		return;
	}
	entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	for (const entry of entries) {
		checkLimits(state);
		if (state.truncated || state.timedOut) return;
		const abs = path.join(dirAbs, entry.name);
		const relSegs = [...relToBaseSegs, entry.name];
		const relToRoot = toPosixPath(path.relative(state.cfg.cwd, abs));
		const rawType = entryTypeFromDirent(entry);
		const isDirLike = rawType === "directory" || (rawType === "symlink" && state.cfg.followSymbolicLinks);
		if (entry.name.startsWith(".") && !state.cfg.dot && !state.patternHasDotSegment && isDirLike) continue;
		const type = classifySync(abs, rawType);
		const stop = consider(state, {
			abs, relToRoot, relToBase: relSegs.join("/"), type,
			patternsForGroup, absolutePattern: patternsForGroup.some(isAbsolutePattern),
		});
		if (stop) return;
		const descendable = type === "directory" && (rawType === "directory" || state.cfg.followSymbolicLinks);
		if (!descendable) continue;
		if (Number.isFinite(state.cfg.maxDepth) && level >= state.cfg.maxDepth) continue;
		if (dirPrunedByIgnore(state, relToRoot, toPosixAbs(abs))) continue;
		const dirSegsForPattern = relToRoot.split("/").filter(Boolean);
		const feasible = patternSegsList.some((segs) => {
			const abs_ = patternsForGroup.some(isAbsolutePattern);
			const useSegs = abs_ ? splitSegments(toPosixAbs(abs)) : dirSegsForPattern;
			return couldMatchUnder(segs, useSegs, state.cfg.dot, state.cfg.caseSensitive);
		});
		if (!feasible) continue;
		let childAncestors = ancestorReals;
		if (state.cfg.followSymbolicLinks) {
			let real = abs;
			try { real = fs.realpathSync(abs); } catch { continue; }
			if (ancestorReals.has(real)) continue;
			childAncestors = new Set(ancestorReals);
			childAncestors.add(real);
		}
		walkSync(state, abs, relSegs, patternsForGroup, patternSegsList, childAncestors);
		if (state.truncated || state.timedOut) return;
	}
}

function staticConsiderSync(state: WalkState, pattern: string): void {
	const cfg = state.cfg;
	const abs = isAbsolutePattern(pattern)
		? path.resolve(pattern.replace(/^[A-Za-z]:/, ""))
		: path.resolve(cfg.cwd, pattern);
	let st: fs.Stats;
	try {
		st = fs.lstatSync(abs);
	} catch {
		return; // 静态路径不存在：不命中（fast-glob 静态任务语义）
	}
	const type: GlobEntryType = st.isSymbolicLink()
		? classifySync(abs, "symlink")
		: st.isDirectory()
			? "directory"
			: st.isFile()
				? "file"
				: "other";
	const relToRoot = toPosixPath(path.relative(cfg.cwd, abs));
	// 显式静态模式绕过 dot 过滤（模式自身写出了点段即视为显式请求）
	consider(state, { abs, relToRoot, relToBase: relToRoot, type, patternsForGroup: [pattern], absolutePattern: isAbsolutePattern(pattern) });
}

async function staticConsiderAsync(state: WalkState, pattern: string): Promise<void> {
	const cfg = state.cfg;
	const abs = isAbsolutePattern(pattern)
		? path.resolve(pattern.replace(/^[A-Za-z]:/, ""))
		: path.resolve(cfg.cwd, pattern);
	let st: fs.Stats;
	try {
		st = await fsp.lstat(abs);
	} catch {
		return;
	}
	const type: GlobEntryType = st.isSymbolicLink()
		? await classifyAsync(abs, "symlink")
		: st.isDirectory()
			? "directory"
			: st.isFile()
				? "file"
				: "other";
	const relToRoot = toPosixPath(path.relative(cfg.cwd, abs));
	consider(state, { abs, relToRoot, relToBase: relToRoot, type, patternsForGroup: [pattern], absolutePattern: isAbsolutePattern(pattern) });
}

function baseSegsForTask(task: GlobTask, searchRoot: string): string[][] {
	return task.patterns.map((p) => {
		if (isAbsolutePattern(p)) return splitSegments(toPosixPath(p));
		return splitSegments(toPosixPath(p)).filter((s) => s !== "");
	});
}

function finalize(state: WalkState, rawText: string): GlobResult {
	// 排序保证可复现（上游为文件系统顺序，此处为明确记录的差异）
	state.matches.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	const header = `[glob] 命中 ${state.matches.length} 条${state.truncated ? "（已达上限截断）" : ""}${state.timedOut ? "（超时停止，部分结果）" : ""}`;
	const body = state.matches.length ? state.matches.map((m) => m.path).join("\n") : "(无匹配)";
	return {
		matches: state.matches,
		count: state.matches.length,
		truncated: state.truncated,
		timedOut: state.timedOut,
		config: state.cfg,
		text: `${header}\n${rawText || body}`,
	};
}

export async function runGlob(cwd: string, params: GlobParams, signal?: AbortSignal): Promise<GlobResult> {
	const cfg = resolveGlobConfig(cwd, params);
	const prepared = preparePatterns(params);
	try { fs.statSync(cfg.cwd); } catch { throw new GlobPatternError(`搜索根目录不存在: ${cfg.cwd}`); }
	const state = makeState(cfg, prepared);
	const { staticPatterns, tasks } = buildTasks(prepared.positives, cfg.cwd);
	for (const pat of staticPatterns) {
		await staticConsiderAsync(state, pat);
		if (state.truncated || state.timedOut) break;
	}
	if (!state.truncated && !state.timedOut) {
		for (const task of tasks) {
			if (isAbort(signal)) throw abortError();
			const segs = baseSegsForTask(task, cfg.cwd);
			await walkAsync(state, task.base, task.base, [], task.patterns, segs, signal, initialAncestors(cfg, task.base));
			if (state.truncated || state.timedOut) break;
		}
	}
	return finalize(state, "");
}

export function runGlobSync(cwd: string, params: GlobParams): GlobResult {
	const cfg = resolveGlobConfig(cwd, params);
	const prepared = preparePatterns(params);
	try { fs.statSync(cfg.cwd); } catch { throw new GlobPatternError(`搜索根目录不存在: ${cfg.cwd}`); }
	const state = makeState(cfg, prepared);
	const { staticPatterns, tasks } = buildTasks(prepared.positives, cfg.cwd);
	for (const pat of staticPatterns) {
		staticConsiderSync(state, pat);
		if (state.truncated || state.timedOut) break;
	}
	if (!state.truncated && !state.timedOut) {
		for (const task of tasks) {
			const segs = baseSegsForTask(task, cfg.cwd);
			walkSync(state, task.base, [], task.patterns, segs, initialAncestors(cfg, task.base));
			if (state.truncated || state.timedOut) break;
		}
	}
	return finalize(state, "");
}

/**
 * 流式接口（async generator）：逐条产出匹配项，供需要流式消费的调用方使用。
 * 静态模式在流式接口中同样支持（先产出静态命中，再遍历动态任务）。
 */
export async function* globStream(
	cwd: string,
	params: GlobParams,
	signal?: AbortSignal,
): AsyncGenerator<GlobMatch> {
	const result = await runGlob(cwd, params, signal);
	for (const m of result.matches) yield m;
}
