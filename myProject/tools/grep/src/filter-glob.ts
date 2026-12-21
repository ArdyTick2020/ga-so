/**
 * src/filter-glob.ts — Grep 的文件过滤子集匹配器（include/exclude 与文件类型）。
 *
 * 职责边界（任务书 §6）：完整 glob 引擎属于 glob 工具，grep 禁止重复实现完整引擎、
 * 禁止调用 glob 的 bin.ts。本文件仅实现过滤所需的最小子集，且语义与 glob 引擎的
 * 对应子集一致（同一套段匹配规则由测试对照）：
 *   - `*`（段内多字符，不跨 /）、`?`、字符组 `[...]`（含范围与 !/^ 否定）、`**` 整段跨段
 *   - 无斜杠模式匹配任意层级的路径后缀（路径段或 basename 的任一后缀起点，与 ripgrep -g 的常见用法一致）
 *   - 以 `/` 结尾的模式只匹配目录
 * 本子集不支持 brace/extglob（include 模式中出现时按字面字符处理并可能不命中，
 * 需要复杂模式时应先用 glob 工具定位文件再传 paths）。
 *
 * 移植来源：ripgrep crates/globset 的 Glob 语义子集（Unlicense/MIT），
 * 匹配算法为自加的段级递归匹配（与 glob 工具对小模式的行为一致）。
 */

export function toPosix(p: string): string {
	return p.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\.\//, "");
}

function escapeChar(ch: string): string {
	return /[.+^${}()*?|[\]\\]/.test(ch) ? "\\" + ch : ch;
}

/** 把单个 glob 段（不含 /）编译为锚定正则；** 在段内退化为 * */
export function compileFilterSegment(seg: string): RegExp {
	let src = "^";
	for (let i = 0; i < seg.length; i++) {
		const c = seg[i];
		if (c === "*") {
			if (seg[i + 1] === "*") i++; // ** 段内 = *
			src += "[^/]*";
		} else if (c === "?") {
			src += "[^/]";
		} else if (c === "[") {
			const end = seg.indexOf("]", i + 1);
			if (end < 0) { src += "\\["; continue; }
			let body = seg.slice(i + 1, end);
			let neg = false;
			if (body.startsWith("!") || body.startsWith("^")) { neg = true; body = body.slice(1); }
			// 转义 body 中的正则特殊字符（保留 - 的范围语义）
			const esc = body.replace(/\\/g, "\\\\").replace(/\[/g, "\\[");
			src += `[${neg ? "^" : ""}${esc}]`;
			i = end;
		} else if (c === "\\") {
			const n = seg[i + 1];
			src += n !== undefined ? escapeChar(n) : "\\\\";
			if (n !== undefined) i++;
		} else {
			src += escapeChar(c);
		}
	}
	src += "$";
	try {
		return new RegExp(src);
	} catch {
		return new RegExp("^$");
	}
}

/** 段序列匹配（支持 ** 整段） */
export function matchSegments(patternSegs: string[], pathSegs: string[]): boolean {
	const rec = (pi: number, si: number): boolean => {
		if (pi === patternSegs.length) return si === pathSegs.length;
		const p = patternSegs[pi];
		if (p === "**") {
			if (pi === patternSegs.length - 1) return true;
			for (let k = si; k <= pathSegs.length; k++) if (rec(pi + 1, k)) return true;
			return false;
		}
		if (si >= pathSegs.length) return false;
		if (!compileFilterSegment(p).test(pathSegs[si])) return false;
		return rec(pi + 1, si + 1);
	};
	return rec(0, 0);
}

export interface FilterPattern {
	raw: string;
	dirOnly: boolean;
	noSlash: boolean;
	segs: string[];
}

/** 归一化一个过滤模式：去掉首导 ./ 与首导 /，剥离尾 / 并标记 dirOnly */
export function parseFilterPattern(raw: string): FilterPattern {
	let p = toPosix(raw.trim());
	let dirOnly = false;
	if (p.endsWith("/") && p.length > 1) { dirOnly = true; p = p.replace(/\/+$/, ""); }
	if (p.startsWith("/")) p = p.slice(1);
	if (p.startsWith("./")) p = p.slice(2);
	const segs = p.split("/").filter((s) => s !== "" && s !== ".");
	return { raw, dirOnly, noSlash: !p.includes("/"), segs };
}

/**
 * 判断相对路径（posix）是否命中过滤模式。
 * 无斜杠模式：与路径的任一后缀段序列匹配（等价于globstar前缀的常见 -g 语义）。
 */
export function matchFilterPattern(fp: FilterPattern, relPosix: string, isDir: boolean): boolean {
	if (fp.dirOnly && !isDir) return false;
	const segs = toPosix(relPosix).split("/").filter(Boolean);
	if (fp.segs.length === 0) return false;
	if (fp.noSlash) {
		for (let i = 0; i < segs.length; i++) {
			if (matchSegments(fp.segs, segs.slice(i))) return true;
		}
		return false;
	}
	return matchSegments(fp.segs, segs);
}

/** 多模式命中判断（任一命中）；空列表表示不设限 */
export function matchesAnyFilter(patterns: FilterPattern[], relPosix: string, isDir: boolean): boolean {
	return patterns.some((fp) => matchFilterPattern(fp, relPosix, isDir));
}
