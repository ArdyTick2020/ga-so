/**
 * src/glob-match.ts — Glob 模式编译器（移植 fast-glob/micromatch 语义）。
 *
 * 移植来源：fast-glob v3.3.3（MIT）通过 micromatch/picomatch 实现模式语义；
 * 本文件以 TypeScript 原生工具独立实现同一可观察语义（不依赖任何第三方包）：
 *
 *   - `*` 非斜杠通配、 `?` 单字符（非斜杠）
 *   - `**` 作为完整路径段时跨零个或多个目录段；非完整段时退化为 `*`（picomatch 行为）
 *   - 字符组 `[abc]`、`[a-z]`、`[!...]`/`[^...]` 否定、组首 `]` 为字面值、转义
 *   - Brace Expansion `{a,b}`（嵌套、空备选、数字/字母序列 `{1..5}`/`{a..z}`；无逗号的 `{a}` 为字面）
 *   - Extglob `@(...)` `?(...)` `*(...)` `+(...)` `!(...)`（组内 `|` 分隔，可嵌套）
 *   - 反斜杠转义下一字符为字面值（POSIX 语义；候选路径的 `\` 由调用方先归一为 `/`）
 *   - dot 语义：dot=false 时 `*`/`?`/`[...]`/extglob/`**` 段不能匹配段首的点
 *     （与 micromatch 的 dot 选项一致；以点开头的显式段如 `.hidden` 不受影响）
 *   - 大小写：caseSensitive=false 时整体不区分大小写
 *
 * 已知与 picomatch 的实现级差异（记录在 COMPLIANCE.md）：`!(...)` 在段内非整段位置的
 * 语义用「否定预检 + 惰性消耗」近似；`**` 尾随段在 dot=false 时的点文件行为以
 * 段级预检近似。常见模式（整段 extglob、尾随 `/**`）与上游一致。
 */

import { GlobPatternError } from "../abc.ts";
import type { GlobMatchOptions, GlobMatcher } from "../abc.ts";

const MAX_BRACE_EXPANSIONS = 512;

export function escapeRegExpChar(ch: string): string {
	return /[.+^${}()*?|[\]\\]/.test(ch) ? "\\" + ch : ch;
}

/** 把候选路径归一为 posix 风格：反斜杠→斜杠、折叠多余斜杠、去掉前导 ./ */
export function toPosixPath(p: string): string {
	let out = String(p).replace(/\\/g, "/");
	out = out.replace(/\/{2,}/g, (m, off: number, s: string) => (off === 0 && s.startsWith("//") ? "//" : "/"));
	while (out.startsWith("./")) out = out.slice(2);
	return out;
}

/** 是否含未转义的动态字符 * ? [ { 或 extglob 起始 */
export function isDynamicPattern(pattern: string): boolean {
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === "\\") { i++; continue; }
		if (c === "*" || c === "?" || c === "[") return true;
		if (c === "{" && findBraceGroup(pattern, i) !== null) return true;
		if ((c === "@" || c === "!" || c === "+" ) && pattern[i + 1] === "(") return true;
	}
	return false;
}

/** 寻找从 start('{') 开始的匹配组，返回其中逗号分隔的备选项与结束位置；无逗号/序列则 null */
function findBraceGroup(pattern: string, start: number): { alternatives: string[]; end: number } | null {
	let depth = 0;
	let inClass = false;
	const parts: string[] = [];
	let cur = "";
	for (let i = start; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === "\\") { cur += c + (pattern[i + 1] ?? ""); i++; continue; }
		if (inClass) { cur += c; if (c === "]") inClass = false; continue; }
		if (c === "[") { inClass = true; cur += c; continue; }
		if (c === "{") { depth++; if (depth > 1) cur += c; continue; }
		if (c === "}") {
			depth--;
			if (depth === 0) {
				parts.push(cur);
				return parts.length > 1 ? { alternatives: parts, end: i } : null;
			}
			continue;
		}
		if (c === "," && depth === 1) { parts.push(cur); cur = ""; continue; }
		cur += c;
	}
	return null;
}

function expandSequence(inner: string): string[] | null {
	const m = /^(-?\d+|[a-zA-Z])\.\.(-?\d+|[a-zA-Z])(?:\.\.(-?\d+))?$/.exec(inner);
	if (!m) return null;
	const [, from, to, stepRaw] = m;
	const step = stepRaw ? parseInt(stepRaw, 10) : 1;
	if (!step) return null;
	if (/^\d+$/.test(from) || /^-?\d+$/.test(from)) {
		if (!/^-?\d+$/.test(to)) return null;
		const a = parseInt(from, 10), b = parseInt(to, 10);
		const width = from.replace(/^-/, "").length;
		const padded = from.startsWith("0") || from.startsWith("-0") ? width : 0;
		const out: string[] = [];
		const dir = b >= a ? Math.abs(step) : -Math.abs(step);
		for (let v = a; dir > 0 ? v <= b : v >= b; v += dir) {
			out.push(padded ? String(v).padStart(padded + (v < 0 ? 1 : 0), v < 0 ? "-" : "0").replace(/^-0/, "-") : String(v));
			if (out.length > 4096) throw new GlobPatternError(`brace 序列展开过大: {${inner}}`);
		}
		return out;
	}
	if (!/^[a-zA-Z]$/.test(from) || !/^[a-zA-Z]$/.test(to)) return null;
	const a = from.charCodeAt(0), b = to.charCodeAt(0);
	const out: string[] = [];
	const dir = b >= a ? Math.abs(step) : -Math.abs(step);
	for (let v = a; dir > 0 ? v <= b : v >= b; v += dir) {
		out.push(String.fromCharCode(v));
		if (out.length > 4096) throw new GlobPatternError(`brace 序列展开过大: {${inner}}`);
	}
	return out;
}

/** Brace Expansion：展开全部组合（带上限保护）。消费者必须先展开再编译（fast-glob tasks 同款顺序）。 */
export function expandBraces(pattern: string, limit = MAX_BRACE_EXPANSIONS): string[] {
	let results = [pattern];
	let guard = 0;
	while (true) {
		const next: string[] = [];
		let expandedAny = false;
		for (const pat of results) {
			const found = findFirstExpandable(pat);
			if (!found) { next.push(pat); continue; }
			expandedAny = true;
			for (const alt of found.alternatives) {
				next.push(pat.slice(0, found.start) + alt + pat.slice(found.end + 1));
				if (next.length > limit) throw new GlobPatternError(`brace 展开结果过多（>${limit}）: ${pattern}`);
			}
		}
		results = next;
		if (!expandedAny) return results;
		if (++guard > 32) throw new GlobPatternError(`brace 展开层次过深: ${pattern}`);
	}
}

function findFirstExpandable(pattern: string): { start: number; end: number; alternatives: string[] } | null {
	let inClass = false;
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === "\\") { i++; continue; }
		if (inClass) { if (c === "]") inClass = false; continue; }
		if (c === "[") { inClass = true; continue; }
		if (c === "{") {
			const seqEnd = pattern.indexOf("}", i);
			if (seqEnd > i) {
				const seq = expandSequence(pattern.slice(i + 1, seqEnd));
				if (seq) return { start: i, end: seqEnd, alternatives: seq };
			}
			const group = findBraceGroup(pattern, i);
			if (group) return { start: i, end: group.end, alternatives: group.alternatives };
		}
	}
	return null;
}

/** 寻找 extglob 的匹配右括号（处理嵌套括号、转义与字符组），找不到返回 -1 */
function findExtglobEnd(pattern: string, openIdx: number): number {
	let depth = 0;
	let inClass = false;
	for (let i = openIdx; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === "\\") { i++; continue; }
		if (inClass) { if (c === "]") inClass = false; continue; }
		if (c === "[") { inClass = true; continue; }
		if (c === "(") depth++;
		else if (c === ")") { depth--; if (depth === 0) return i; }
	}
	return -1;
}

function splitTopLevel(s: string, sep: string): string[] {
	const parts: string[] = [];
	let depth = 0, inClass = false, cur = "";
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (c === "\\") { cur += c + (s[i + 1] ?? ""); i++; continue; }
		if (inClass) { cur += c; if (c === "]") inClass = false; continue; }
		if (c === "[") { inClass = true; cur += c; continue; }
		if (c === "(") { depth++; cur += c; continue; }
		if (c === ")") { depth--; cur += c; continue; }
		if (c === sep && depth === 0) { parts.push(cur); cur = ""; continue; }
		cur += c;
	}
	parts.push(cur);
	return parts;
}

/** 解析字符组（从 '[' 起），返回正则片段与结束位置 index（指向 ']'）；无闭合返回 null */
function parseCharClass(pattern: string, start: number): { source: string; end: number; explicitDot: boolean } | null {
	let i = start + 1;
	let negated = false;
	if (pattern[i] === "!" || pattern[i] === "^") { negated = true; i++; }
	let body = "";
	let explicitDot = false;
	// 组首的 ] 是字面值
	if (pattern[i] === "]") { body += "\\]"; i++; }
	let first = true;
	for (; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === "\\") {
			const n = pattern[i + 1];
			if (n === undefined) return null;
			body += escapeRegExpChar(n);
			i++;
			first = false;
			continue;
		}
		if (c === "]" && !first) {
			return { source: `[${negated ? "^" : ""}${translateClassBody(body)}]`, end: i, explicitDot: explicitDot && !negated };
		}
		if (c === "]" && first) { body += "\\]"; first = false; continue; }
		if (c === ".") explicitDot = true;
		// 范围 a-z 若包含 . 则视为显式（粗略判断：a 与 z 的码位区间含 '.'）
		if (pattern[i + 1] === "-" && pattern[i + 2] && pattern[i + 2] !== "]") {
			const lo = c.charCodeAt(0), hi = pattern[i + 2].charCodeAt(0);
			if (lo <= 46 && hi >= 46) explicitDot = true;
		}
		body += c === "[" ? "\\[" : c;
		first = false;
	}
	return null;
}

function translateClassBody(body: string): string {
	// body 已处理转义；保留范围连字符与普通字符，仅确保 ] 已转义（parseCharClass 已处理）
	return body;
}

/**
 * 把（不含 brace 的）模式片段编译为正则源（无锚点）。
 * fragment=true 时 ** 视为 .*（extglob 备选内部使用）。
 */
function compileFragment(pattern: string, dot: boolean): string {
	let re = "";
	let segStart = true;
	let i = 0;
	const n = pattern.length;
	while (i < n) {
		const c = pattern[i];
		// extglob: @( ?( *( +( !(
		if ((c === "@" || c === "?" || c === "*" || c === "+" || c === "!") && pattern[i + 1] === "(") {
			const close = findExtglobEnd(pattern, i + 1);
			if (close > 0) {
				const inner = pattern.slice(i + 2, close);
				const alts = splitTopLevel(inner, "|").map((a) => compileFragment(a, dot));
				const altSrc = alts.join("|");
				const dotGuard = segStart && !dot && !inner.startsWith(".") ? "(?!\\.)" : "";
				if (c === "@") re += `${dotGuard}(?:${altSrc})`;
				else if (c === "?") re += `${dotGuard}(?:${altSrc})?`;
				else if (c === "*") re += `${dotGuard}(?:${altSrc})*`;
				else if (c === "+") re += `${dotGuard}(?:${altSrc})+`;
				else {
					// !(...)：否定预检后惰性消耗本段其余字符
					let j = close + 1;
					let rest = "";
					while (j < n && pattern[j] !== "/") {
						if (pattern[j] === "\\") { rest += pattern[j] + (pattern[j + 1] ?? ""); j += 2; continue; }
						rest += pattern[j]; j++;
					}
					const restSrc = rest ? compileFragment(rest, dot) : "";
					re += `${dotGuard}(?:(?!(?:${altSrc})(?:${restSrc})?(?:/|$))[^/]*?)`;
				}
				i = close + 1;
				segStart = false;
				continue;
			}
		}
		if (c === "/") { re += "/"; i++; segStart = true; continue; }
		if (c === "*") {
			if (pattern[i + 1] === "*") {
				const after = pattern[i + 2];
				const wholeSegmentBefore = segStart;
				if (after === "/" || after === undefined) {
					if (after === "/") {
						// **/ 跨零个或多个目录段
						re += dot ? "(?:[^/]+/)*" : "(?:(?!\\.)[^/]+/)*";
						i += 3; segStart = true; continue;
					}
					// 尾随 **（整段）
					if (wholeSegmentBefore && re.endsWith("/")) {
						re = re.slice(0, -1) + "(?:/.*)?";
					} else if (wholeSegmentBefore && i === 0) {
						re += ".*";
					} else if (wholeSegmentBefore) {
						re += dot ? ".*" : "(?![^/]*\\.)[^/]*(?:/.*)?";
					} else {
						re += "[^/]*";
					}
					i += 2; segStart = false; continue;
				}
				// 非整段的 ** 退化为 *
				re += (segStart && !dot) ? "(?!\\.)[^/]*" : "[^/]*";
				i += 2; segStart = false; continue;
			}
			re += (segStart && !dot) ? "(?!\\.)[^/]*" : "[^/]*";
			i++; segStart = false; continue;
		}
		if (c === "?") {
			re += (segStart && !dot) ? "(?!\\.)[^/]" : "[^/]";
			i++; segStart = false; continue;
		}
		if (c === "[") {
			const cls = parseCharClass(pattern, i);
			if (cls) {
				if (segStart && !dot && !cls.explicitDot) re += "(?!\\.)";
				re += cls.source;
				i = cls.end + 1; segStart = false; continue;
			}
			re += "\\["; i++; segStart = false; continue;
		}
		if (c === "\\") {
			const next = pattern[i + 1];
			if (next !== undefined) { re += escapeRegExpChar(next); i += 2; } else { re += "\\\\"; i++; }
			segStart = false; continue;
		}
		re += escapeRegExpChar(c);
		segStart = false;
		i++;
	}
	return re;
}

/** 把单个已展开 brace 的模式编译为锚定正则源 */
export function compileExpandedPattern(pattern: string, dot: boolean): string {
	const normalized = pattern.replace(/\/{2,}/g, "/");
	return `^${compileFragment(normalized, dot)}$`;
}

/** 编译模式（支持 brace）为一组锚定正则（任一命中即匹配） */
export function compileGlob(pattern: string, options: GlobMatchOptions): RegExp[] {
	const expanded = expandBraces(pattern);
	const flags = options.caseSensitive ? "" : "i";
	return expanded.map((p) => {
		try {
			return new RegExp(compileExpandedPattern(p, options.dot), flags);
		} catch (e) {
			throw new GlobPatternError(`模式编译失败: ${pattern}: ${(e as Error).message}`);
		}
	});
}

/** 便捷匹配（内部高频路径应使用预编译的 compileGlob） */
export function matchGlob(pattern: string, candidate: string, options: GlobMatchOptions): boolean {
	const cand = toPosixPath(candidate);
	return compileGlob(pattern, options).some((re) => re.test(cand));
}

/** 创建 GlobMatcher（abc.ts 接口的实现） */
export function createGlobMatcher(pattern: string, options: GlobMatchOptions): GlobMatcher {
	const regexes = compileGlob(pattern, options);
	return {
		pattern,
		test(candidate: string): boolean {
			const cand = toPosixPath(candidate);
			return regexes.some((re) => re.test(cand));
		},
	};
}

/** 按未转义的 / 切分模式段（字符组内的 / 不切分） */
export function splitSegments(pattern: string): string[] {
	const segs: string[] = [];
	let cur = "";
	let inClass = false;
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === "\\") { cur += c + (pattern[i + 1] ?? ""); i++; continue; }
		if (inClass) { cur += c; if (c === "]") inClass = false; continue; }
		if (c === "[") { inClass = true; cur += c; continue; }
		if (c === "/") { segs.push(cur); cur = ""; continue; }
		cur += c;
	}
	segs.push(cur);
	return segs;
}

/** 静态基目录（posix）：第一个动态段之前的前缀；全部静态时返回整串（调用方需区分静态任务） */
export function getStaticBase(pattern: string): string {
	const isAbs = pattern.startsWith("/") || /^[A-Za-z]:\//.test(pattern);
	const drive = /^[A-Za-z]:\//.test(pattern) ? pattern.slice(0, 3) : "";
	const body = drive ? pattern.slice(3) : pattern;
	const segs = splitSegments(body).filter((s, idx, arr) => !(idx === 0 && s === "" && arr.length > 1));
	const baseSegs: string[] = [];
	for (const seg of segs) {
		if (seg === "" || seg === ".") continue;
		if (isDynamicPattern(seg)) break;
		baseSegs.push(seg);
	}
	const joined = baseSegs.join("/");
	if (drive) return joined ? `${drive}${joined}` : drive.replace(/\/$/, "");
	if (isAbs) return joined ? `/${joined}` : "/";
	return joined;
}

/**
 * 前缀可行性（目录剪枝）：dirSegs 是否可能成为该模式下的某个深层条目的祖先。
 * dirSegs 与模式段逐段对齐；模式段 `**` 可吞掉任意多个 dir 段；
 * 其余段用段级正则全段匹配。模式段耗尽而 dir 段尚余则不可行。
 */
const segmentRegexCache = new Map<string, RegExp[]>();
function segmentRegexes(seg: string, dot: boolean, caseSensitive: boolean): RegExp[] {
	const key = `${dot ? "1" : "0"}|${caseSensitive ? "1" : "0"}|${seg}`;
	let hit = segmentRegexCache.get(key);
	if (!hit) {
		hit = compileGlob(seg, { dot, caseSensitive });
		if (segmentRegexCache.size > 512) segmentRegexCache.clear();
		segmentRegexCache.set(key, hit);
	}
	return hit;
}

export function couldMatchUnder(patternSegs: string[], dirSegs: string[], dot: boolean, caseSensitive: boolean): boolean {
	const segMatchers = patternSegs.map((seg) =>
		seg === "**" ? null : segmentRegexes(seg, dot, caseSensitive),
	);
	const rec = (pi: number, di: number): boolean => {
		if (di === dirSegs.length) return true; // 已到达目标目录深度，模式剩余部分可继续向下
		if (pi >= patternSegs.length) return false; // 模式耗尽但路径还有更深段
		if (patternSegs[pi] === "**") {
			// ** 吞掉 0..其余段
			for (let k = di; k <= dirSegs.length; k++) if (rec(pi + 1, k)) return true;
			return false;
		}
		const re = segMatchers[pi]!;
		if (!re.some((r) => r.test(dirSegs[di]))) return false;
		return rec(pi + 1, di + 1);
	};
	return rec(0, 0);
}
