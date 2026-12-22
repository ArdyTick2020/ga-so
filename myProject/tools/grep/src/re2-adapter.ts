/**
 * src/re2-adapter.ts — RE2JS 引擎的类型化适配层（Grep 私有）。
 *
 * 引擎本体：src/re2js/* 原样内嵌自 le0pard/re2js（见 ../abc.ts 的移植来源与 LICENSE）。
 * 本层负责 Agent 友好的参数翻译与明确错误：
 *   - literal → RE2JS.quote（字面转义）
 *   - ignoreCase / multiline → RE2JS 公开标志（CASE_INSENSITIVE / DOTALL+MULTILINE）
 *     多行模式下 `.` 是否跨行由模式自身决定；DOTALL 仅当 multiline 且模式含 (?s) 时由用户控制，
 *     本层在 multiline 时追加 (?s) 前缀与 MULTILINE 标志一致的行为见 compilePattern 注释。
 *   - wholeWord → 前后 `(?<__grepwb_pre>^|\W)` / `(?<__grepwb_suf>\W|$)` 包装并在
 *     报告时还原用户匹配的精确起止与全部分组（包装组不暴露）
 *   - JS 风格模式翻译：RE2JS.translateRegExp 把 (?<name>)、\u{...}、\s 等 JS 写法译为 RE2；
 *     译后仍由 RE2 编译器校验，不支持的语法（lookahead/backreference/\k<>) 明确报错，
 *     【绝不】静默降级为 JavaScript RegExp（任务书 §4.1）。
 *
 * 与 Rust regex 的差异（完整对照见 COMPLIANCE.md）：
 *   - RE2 语法族与 Rust regex 同源（RE2/Go regexp 语法），但不保证与 Rust regex 或 PCRE2 完全兼容：
 *     Rust regex 支持 (?<name>) 与 (?P<name>) 两种命名（本层翻译后统一为 (?P<name>)）；
 *     Rust regex 的类嵌套/集合运算（如 [\w&&\S]）RE2 不支持，编译报错；
 *     RE2JS 的 \s 经 translate 后为 JS 空白类（与 Agent 既有 grep 工具的 JS RegExp 预期一致，
 *     但与 Rust regex 默认 Unicode \s 在范围上略有差异——Rust \s 含 U+000B 等，JS 类亦含，
 *     差异为 U+0085 NEL：JS 不含、Unicode 含）。
 *
 * 零长度匹配：直接使用 RE2JS matchAll 的推进语义（空匹配后前进一个码元），
 * 与 Go regexp FindAllString 的行为一致（见上游 Machine 找下一位置逻辑）。
 */

import { GrepPatternError } from "../abc.ts";
import type { CompiledPattern, PatternMatch } from "../abc.ts";
// @ts-ignore — 内嵌的 RE2JS 为纯 JS 模块，无类型声明；本层为其唯一适配边界
import { RE2JS } from "./re2js/index.js";

const MAX_PATTERN_LENGTH = 2000;
const MAX_PROGRAM_SIZE = 65536;
const WHOLE_PREFIX = "__grepwb_pre__";
const WHOLE_SUFFIX = "__grepwb_suf__";

interface RawExecArray extends Array<string | undefined> {
	index: number;
	groups: Record<string, string | null> | null;
}

/** 预扫描不支持的构件（跳过转义与字符组内内容），命中返回人工可读说明 */
function scanUnsupported(pattern: string): string | null {
	let inClass = false;
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === "\\") {
			const n = pattern[i + 1];
			if (!inClass && n === "k" && pattern[i + 2] === "<") {
				return "命名反向引用 \\k<name> 不受 RE2 支持（RE2 无反向引用）";
			}
			i++;
			continue;
		}
		if (inClass) { if (c === "]") inClass = false; continue; }
		if (c === "[") { inClass = true; continue; }
		if (c === "(" && pattern[i + 1] === "?") {
			const n = pattern[i + 2];
			if (n === "=") return "正向预查 (?=...) 不受 RE2 支持（线性时间自动机无预查）";
			if (n === "!") return "负向预查 (?!...) 不受 RE2 支持（线性时间自动机无预查）";
			if (n === "<" && (pattern[i + 3] === "=" || pattern[i + 3] === "!")) {
				return "lookbehind (?<=...) / (?<!...) 不受支持（本工具不启用 RE2JS lookbehind 模式）";
			}
		}
	}
	return null;
}

export interface CompileOptions {
	literal: boolean;
	ignoreCase: boolean;
	multiline: boolean;
	wholeWord: boolean;
}

const patternCache = new Map<string, CompiledPattern>();

function cacheKey(pattern: string, opts: CompileOptions): string {
	return `${opts.literal ? "L" : "R"}|${opts.ignoreCase ? "i" : ""}${opts.multiline ? "m" : ""}${opts.wholeWord ? "w" : ""}|${pattern}`;
}

/**
 * 编译模式。multiline=true 时：追加 MULTILINE 标志（^/$ 按行锚定），不强制 DOTALL——
 * `.` 跨行与否由模式中的 (?s) 控制（与 ripgrep 多行默认行为一致：-U 时 . 不跨行，
 * 需 (?s) 或 [\s\S]）。
 */
export function compilePattern(pattern: string, opts: CompileOptions): CompiledPattern {
	const key = cacheKey(pattern, opts);
	const cached = patternCache.get(key);
	if (cached) return cached;
	if (pattern.length === 0) throw new GrepPatternError("pattern 不能为空");
	if (pattern.length > MAX_PATTERN_LENGTH) {
		throw new GrepPatternError(`pattern 过长（>${MAX_PATTERN_LENGTH} 字符），疑似异常输入`);
	}
	const compiled = compilePatternUncached(pattern, opts);
	if (patternCache.size > 64) patternCache.clear();
	patternCache.set(key, compiled);
	return compiled;
}

/** 供测试观察缓存命中（验证「避免重复编译」） */
export function _patternCacheSize(): number {
	return patternCache.size;
}

export function clearPatternCache(): void {
	patternCache.clear();
}

function compilePatternUncached(pattern: string, opts: CompileOptions): CompiledPattern {
	const unsupported = scanUnsupported(pattern);
	if (unsupported) throw new GrepPatternError(`不支持的正则语法：${unsupported}（pattern: ${pattern.slice(0, 80)}）`);

	let source: string;
	if (opts.literal) {
		source = RE2JS.quote(pattern);
	} else {
		try {
			source = RE2JS.translateRegExp(pattern);
		} catch (e) {
			throw new GrepPatternError(`正则翻译失败（${(e as Error).message}）pattern: ${pattern.slice(0, 80)}`);
		}
	}
	if (opts.wholeWord) {
		source = `(?<${WHOLE_PREFIX}>^|\\W)(${source})(?<${WHOLE_SUFFIX}>\\W|$)`;
	}

	let flags = 0;
	if (opts.ignoreCase) flags |= RE2JS.CASE_INSENSITIVE;
	if (opts.multiline) flags |= RE2JS.MULTILINE;

	let re: any;
	try {
		re = RE2JS.compile(source, flags);
	} catch (e) {
		throw new GrepPatternError(`正则编译失败: ${(e as Error).message}（pattern: ${pattern.slice(0, 80)}）`);
	}
	const programSize: number = typeof re.programSize === "function" ? re.programSize() : 0;
	if (programSize > MAX_PROGRAM_SIZE) {
		throw new GrepPatternError(`正则复杂度超限（programSize=${programSize} > ${MAX_PROGRAM_SIZE}），拒绝编译`);
	}
	const groupCountRaw: number = re.groupCount();
	const namedRaw: Record<string, number> = re.namedGroups() ?? {};

	return {
		source,
		get groupCount() {
			// wholeWord 时包装组占 2 个编号，用户组从 3 起（1 为整组，整组本身是包装组2）
			return opts.wholeWord ? Math.max(0, groupCountRaw - 2) : groupCountRaw;
		},
		namedGroups() {
			const out: Record<string, number> = {};
			for (const [name, idx] of Object.entries(namedRaw)) {
				if (name === WHOLE_PREFIX || name === WHOLE_SUFFIX) continue;
				out[name] = opts.wholeWord ? idx - 2 : idx;
			}
			return out;
		},
		programSize() {
			return programSize;
		},
		findAll(text: string): PatternMatch[] {
			const out: PatternMatch[] = [];
			for (const m of re.matchAll(text) as Iterable<RawExecArray>) {
				out.push(toPatternMatch(m, text, opts.wholeWord));
			}
			return out;
		},
		test(text: string): boolean {
			return re.test(text);
		},
	};
}

function toPatternMatch(m: RawExecArray, text: string, wholeWord: boolean): PatternMatch {
	if (!wholeWord) {
		const groups: (string | null)[] = [];
		for (let i = 1; i < m.length; i++) groups.push(m[i] ?? null);
		const named: Record<string, string | null> = {};
		if (m.groups) for (const [k, v] of Object.entries(m.groups)) named[k] = v ?? null;
		return {
			text: m[0] ?? "",
			start: m.index,
			end: m.index + (m[0] ?? "").length,
			groups,
			namedGroups: named,
		};
	}
	// wholeWord：m[1]=前缀组 m[2]=用户整组 m[3]=后缀组；用户组在 m 上的编号 = 用户编号 + 2
	// 用命名组定位用户整组的起止比推导文本偏移更可靠（前缀可能为空、前缀 \W 为单个字符）
	const full = m[0] ?? "";
	const userText = m[2] ?? "";
	const prefixText = m[1] ?? "";
	const userStart = m.index + prefixText.length;
	const userEnd = userStart + userText.length;
	void full; void text;
	const groups: (string | null)[] = [];
	// 组编号顺序：1=前缀命名组 2=用户整组 3..(末-1)=用户内部分组 末=后缀命名组
	for (let i = 3; i < m.length - 1; i++) groups.push(m[i] ?? null);
	const named: Record<string, string | null> = {};
	if (m.groups) {
		for (const [k, v] of Object.entries(m.groups)) {
			if (k === WHOLE_PREFIX || k === WHOLE_SUFFIX) continue;
			named[k] = v ?? null;
		}
	}
	return { text: userText, start: userStart, end: userEnd, groups, namedGroups: named };
}

/** 便捷 API：编译并在整段文本上找全部匹配 */
export function findAllMatches(pattern: string, text: string, opts: CompileOptions): PatternMatch[] {
	return compilePattern(pattern, opts).findAll(text);
}
