/**
 * src/ignore.ts — Grep 忽略规则匹配器（gitignore 语义，逐目录链式）。
 *
 * 移植来源：ripgrep 15.1.0 crates/ignore（gitignore.rs / dir.rs，Unlicense/MIT）行为
 * 的 TypeScript 等价实现；匹配核心改编自 listf 的 src/ignore.ts（Broot/ignore crate
 * 语义，已由 listf 测试验证）。在此之上的 grep 专属扩展：
 *   - `.rgignore` 文件（ripgrep 专属，优先级高于同目录 .gitignore/.ignore）
 *   - require_git 语义（ripgrep 默认）：`.gitignore` 与 `.git/info/exclude` 仅在
 *     git 仓库上下文（当前目录或任一祖先有 .git）生效；`.ignore`/`.rgignore` 恒生效
 *
 * 语义要点（与 git 一致）：
 *   - 规则按加载顺序评估，最后命中决定结果（`!` 否定可解忽略）
 *   - 每条规则带 baseDir 作用域；锚定模式（路径含 / 或以 / 开头）相对 baseDir 匹配，
 *     无斜杠模式匹配任意层级的文件名/段名
 *   - 目录专用规则（尾随 /）只命中目录；命中目录即忽略其全部内容（遍历层剪枝）
 *   - 空行与 # 注释忽略；\# 与 \! 为字面值；行尾未转义空格剥离
 *
 * 已知简化（与 listf 同源）：模式内 `**` 仅整段语义完整支持，段内 `**`
 * 退化处理；行尾空格的转义计数按简单规则。
 */

import * as fs from "node:fs";
import * as path from "node:path";

interface Rule {
	baseDir: string;
	negated: boolean;
	dirOnly: boolean;
	anchored: boolean;
	parts: string[];
}

function splitPosix(p: string): string[] {
	return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
}

/** 剥离行尾未转义空格（gitignore 规范） */
function stripTrailingSpaces(line: string): string {
	let end = line.length;
	while (end > 0 && line[end - 1] === " ") {
		let backslashes = 0;
		let k = end - 2;
		while (k >= 0 && line[k] === "\\") { backslashes++; k--; }
		if (backslashes % 2 === 1) break; // 被转义的空格保留
		end--;
	}
	return line.slice(0, end);
}

export class GrepIgnoreMatcher {
	private rules: Rule[] = [];

	/** 加载单个规则文件（不存在宽容） */
	loadFile(fileAbs: string, baseDir: string): void {
		let content: string;
		try {
			content = fs.readFileSync(fileAbs, "utf8");
		} catch {
			return;
		}
		for (const rawLine of content.split("\n")) {
			const line = stripTrailingSpaces(rawLine.replace(/\r$/, ""));
			if (line === "") continue;
			if (line.startsWith("#")) continue;
			this.addRule(line, baseDir);
		}
	}

	/**
	 * 加载一个目录的规则。git 上下文下顺序为 .gitignore → .git/info/exclude（仅当该目录本身是仓库根）
	 * → .ignore → .rgignore；后加载的优先级更高（最后命中胜出）。
	 */
	loadDirRules(dirAbs: string, git: boolean): void {
		if (git) {
			this.loadFile(path.join(dirAbs, ".gitignore"), dirAbs);
			this.loadFile(path.join(dirAbs, ".git", "info", "exclude"), dirAbs);
		}
		this.loadFile(path.join(dirAbs, ".ignore"), dirAbs);
		this.loadFile(path.join(dirAbs, ".rgignore"), dirAbs);
	}

	private addRule(line: string, baseDir: string): void {
		let pat = line;
		let negated = false;
		if (pat.startsWith("\\!") || pat.startsWith("\\#")) {
			pat = pat.slice(1); // 字面的 ! 或 #
		} else if (pat.startsWith("!")) {
			negated = true;
			pat = pat.slice(1);
		}
		if (pat === "") return;
		let dirOnly = false;
		if (pat.endsWith("/")) { dirOnly = true; pat = pat.slice(0, -1); }
		if (pat === "") return;
		pat = pat.replace(/\\/g, "/").replace(/\/+/g, "/");
		while (pat.startsWith("./")) pat = pat.slice(2);
		const anchored = pat.startsWith("/") || pat.includes("/");
		const p = pat.startsWith("/") ? pat.slice(1) : pat;
		const parts = splitPosix(p);
		if (parts.length === 0) return;
		this.rules.push({ baseDir, negated, dirOnly, anchored, parts });
	}

	isIgnored(absPath: string, isDir: boolean): boolean {
		if (!absPath) return false;
		let ignored = false;
		for (const rule of this.rules) {
			const segs = this.relativeSegs(absPath, rule.baseDir);
			if (segs === null || segs.length === 0) continue;
			if (this.ruleMatches(rule, segs, isDir)) ignored = !rule.negated;
		}
		return ignored;
	}

	private relativeSegs(absPath: string, baseDir: string): string[] | null {
		const norm = absPath.replace(/\\/g, "/").replace(/\/+$/, "");
		const base = baseDir.replace(/\\/g, "/").replace(/\/+$/g, "");
		if (norm === base) return [];
		if (norm.startsWith(base + "/")) return splitPosix(norm.slice(base.length + 1));
		return null;
	}

	private ruleMatches(rule: Rule, segs: string[], isDir: boolean): boolean {
		if (rule.dirOnly && !isDir) {
			// 目录规则也可命中目录下的文件路径前缀由遍历剪枝保证；此处对文件不命中
			return false;
		}
		if (rule.anchored) return this.matchSegs(rule.parts, segs);
		if (rule.parts.length === 1) return segs.some((s) => this.segMatch(rule.parts[0], s));
		return this.suffixMatch(rule.parts, segs);
	}

	private suffixMatch(parts: string[], segs: string[]): boolean {
		const max = segs.length - parts.length;
		for (let i = 0; i <= max; i++) if (this.matchSegs(parts, segs.slice(i))) return true;
		return false;
	}

	private matchSegs(p: string[], s: string[]): boolean {
		if (p.length === 0) return s.length === 0;
		if (s.length === 0) return p.every((x) => x === "**");
		if (p[0] === "**") {
			if (p.length === 1) return true;
			for (let i = 0; i <= s.length; i++) if (this.matchSegs(p.slice(1), s.slice(i))) return true;
			return false;
		}
		if (!this.segMatch(p[0], s[0])) return false;
		return this.matchSegs(p.slice(1), s.slice(1));
	}

	/** 单段匹配：* 不跨段、? 单字符、[...] 字符类（组首 ] 字面量、!/^ 否定、范围） */
	private segMatch(pat: string, seg: string): boolean {
		let pi = 0, si = 0;
		while (pi < pat.length && si < seg.length) {
			const pc = pat[pi];
			if (pc === "*") {
				if (pat[pi + 1] === "*") {
					const rest = pat.slice(pi + 2);
					if (rest === "") return true;
					for (let k = si; k <= seg.length; k++) if (this.segMatch(rest, seg.slice(k))) return true;
					return false;
				}
				for (let k = seg.length; k >= si; k--) {
					if (this.segMatch(pat.slice(pi + 1), seg.slice(k))) return true;
				}
				return false;
			} else if (pc === "?") {
				pi++; si++;
			} else if (pc === "[") {
				let end = pi + 1;
				if (pat[end] === "!" || pat[end] === "^") end++;
				if (pat[end] === "]") end++;
				while (end < pat.length && pat[end] !== "]") end++;
				if (end >= pat.length) {
					if (pat[pi] !== seg[si]) return false;
					pi++; si++; continue;
				}
				let cls = pat.slice(pi + 1, end);
				const neg = cls.startsWith("^") || cls.startsWith("!");
				if (neg) cls = cls.slice(1);
				const ch = seg[si];
				const hit = this.classHit(cls, ch);
				if (neg ? !hit : hit) { pi = end + 1; si++; } else return false;
			} else if (pc === "\\") {
				if (pat[pi + 1] !== seg[si]) return false;
				pi += 2; si++;
			} else {
				if (pc !== seg[si]) return false;
				pi++; si++;
			}
		}
		while (pi < pat.length && pat[pi] === "*") pi++;
		return pi === pat.length && si === seg.length;
	}

	private classHit(body: string, ch: string): boolean {
		for (let i = 0; i < body.length; i++) {
			if (body[i] === "\\") {
				if (body[i + 1] === ch) return true;
				i++;
				continue;
			}
			if (body[i + 1] === "-" && i + 2 < body.length && body[i + 2] !== "]") {
				if (ch >= body[i] && ch <= body[i + 2]) return true;
				i += 2;
				continue;
			}
			if (body[i] === ch) return true;
		}
		return false;
	}
}
