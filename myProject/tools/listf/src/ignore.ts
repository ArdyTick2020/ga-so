/**
 * src/ignore.ts — Listf 忽略规则匹配器（gitignore 语义）。
 *
 * 移植自 Broot v1.63.0（MIT，© 2018 Canop）：src/git/ignore.rs 使用 ignore crate
 * 实现「逐目录链式」匹配（.gitignore / .ignore / .git/info/exclude / 全局 ~/.gitignore）。
 * 此处用 TypeScript 等价实现，逐条规则按其所在目录作用域匹配，保证与 git 一致：
 *
 *   - 规则按 .gitignore 文件出现顺序评估，最后一条命中的规则决定结果（否定 ! 可解忽略）。
 *   - 每条规则带 baseDir：仅当被评估路径位于 baseDir 之下时才参与匹配，
 *     锚定 (/foo) 模式相对于 baseDir 匹配。
 *   - 目录专用规则 (foo/) 命中该目录即忽略其全部内容。
 *   - `.ignore`（非 git 标准、用户态）优先级与 `.gitignore` 相同，均按 git 语义解析。
 *
 * 参考：https://git-scm.com/docs/gitignore 与 BurntSushi/ignore crate 行为。
 */

import * as fs from "fs";
import * as path from "path";
import type { IgnoreMatcher } from "../abc.ts";

interface Rule {
	/** .gitignore/.ignore 文件所在的目录（绝对）；规则仅对该目录子树生效 */
	baseDir: string;
	negated: boolean;
	dirOnly: boolean;
	anchored: boolean;
	/** 去修饰后的模式段（不含前导 / 与结尾 /，按 / 拆分） */
	parts: string[];
}

function splitPosix(p: string): string[] {
	return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
}

export class GitignoreMatcher implements IgnoreMatcher {
	private rules: Rule[] = [];

	constructor(root: string, gitRepoRoot: string | null) {
		// 全局 ~/.gitignore（作用域为 HOME）
		const home = process.env.HOME || process.env.USERPROFILE;
		if (home) this.loadFile(path.join(home, ".gitignore"), home);
		// 仓库级规则（baseDir = gitRepoRoot）
		if (gitRepoRoot) {
			this.loadFile(path.join(gitRepoRoot, ".gitignore"), gitRepoRoot);
			this.loadFile(path.join(gitRepoRoot, ".ignore"), gitRepoRoot);
			this.loadFile(path.join(gitRepoRoot, ".git", "info", "exclude"), gitRepoRoot);
		}
	}

	/** 进入目录时调用：加载该目录内的 .gitignore 与 .ignore（baseDir = dirAbs） */
	loadDirRules(dirAbs: string): void {
		this.loadFile(path.join(dirAbs, ".gitignore"), dirAbs);
		this.loadFile(path.join(dirAbs, ".ignore"), dirAbs);
	}

	private loadFile(fileAbs: string, baseDir: string): void {
		let content: string;
		try {
			content = fs.readFileSync(fileAbs, "utf8");
		} catch {
			return;
		}
		for (const raw of content.split(/\r?\n/)) {
			const line = raw.trim();
			if (!line || line.startsWith("#")) continue;
			if (line === "!") continue;
			this.addRule(line, baseDir);
		}
	}

	private addRule(line: string, baseDir: string): void {
		let pat = line;
		let negated = false;
		if (pat.startsWith("!")) {
			negated = true;
			pat = pat.slice(1).trim();
		}
		let dirOnly = false;
		if (pat.endsWith("/")) {
			dirOnly = true;
			pat = pat.slice(0, -1);
		}
		pat = pat.replace(/\/+/g, "/");
		while (pat.startsWith("./")) pat = pat.slice(2);
		const anchored = pat.startsWith("/");
		const p = anchored ? pat.slice(1) : pat;
		const parts = splitPosix(p);
		if (parts.length === 0) return;
		this.rules.push({ baseDir, negated, dirOnly, anchored, parts });
	}

	/** 判断绝对路径是否应被忽略；isDir 决定目录专用规则是否生效 */
	isIgnored(absPath: string, isDir: boolean): boolean {
		if (!absPath) return false;
		let ignored = false;
		for (const rule of this.rules) {
			const segs = this.relativeSegs(absPath, rule.baseDir);
			if (segs === null) continue; // 不在该规则作用域
			if (this.ruleMatches(rule, segs, isDir)) {
				ignored = !rule.negated;
			}
		}
		return ignored;
	}

	private relativeSegs(absPath: string, baseDir: string): string[] | null {
		const norm = absPath.replace(/\\/g, "/").replace(/\/+$/g, "");
		const base = baseDir.replace(/\\/g, "/").replace(/\/+$/g, "");
		if (norm === base) return [];
		if (norm.startsWith(base + "/")) {
			return splitPosix(norm.slice(base.length + 1));
		}
		return null;
	}

	private ruleMatches(rule: Rule, segs: string[], isDir: boolean): boolean {
		if (rule.dirOnly) {
			if (rule.anchored) {
				if (rule.parts.length === 1) {
					return isDir && segs.length === 1 && segs[0] === rule.parts[0];
				}
				return this.matchSegs(rule.parts, segs);
			}
			if (rule.parts.length === 1) {
				return segs.includes(rule.parts[0]);
			}
			return this.suffixMatch(rule.parts, segs);
		}
		if (rule.anchored) {
			return this.matchSegs(rule.parts, segs);
		}
		if (rule.parts.length === 1) {
			return segs.some((s) => this.segMatch(rule.parts[0], s));
		}
		return this.suffixMatch(rule.parts, segs);
	}

	private suffixMatch(parts: string[], segs: string[]): boolean {
		const max = segs.length - parts.length;
		for (let i = 0; i <= max; i++) {
			if (this.matchSegs(parts, segs.slice(i))) return true;
		}
		return false;
	}

	/** 递归匹配（支持 ** 跨多级） */
	private matchSegs(p: string[], s: string[]): boolean {
		if (p.length === 0) return s.length === 0;
		if (s.length === 0) return p.every((x) => x === "**");
		if (p[0] === "**") {
			if (p.length === 1) return true;
			for (let i = 0; i <= s.length; i++) {
				if (this.matchSegs(p.slice(1), s.slice(i))) return true;
			}
			return false;
		}
		if (!this.segMatch(p[0], s[0])) return false;
		return this.matchSegs(p.slice(1), s.slice(1));
	}

	/** 单段匹配：* 不含 /，? 单字符，[...] 字符类 */
	private segMatch(pat: string, seg: string): boolean {
		let pi = 0;
		let si = 0;
		while (pi < pat.length && si < seg.length) {
			const pc = pat[pi];
			if (pc === "*") {
				if (pat[pi + 1] === "*") {
					const rest = pat.slice(pi + 2);
					if (rest === "") return true;
					for (let k = si; k <= seg.length; k++) {
						if (this.segMatch(rest, seg.slice(k))) return true;
					}
					return false;
				}
				let j = si;
				while (j < seg.length && seg[j] !== "/") j++;
				for (let k = j; k >= si; k--) {
					if (this.segMatch(pat.slice(pi + 1), seg.slice(k))) return true;
				}
				return false;
			} else if (pc === "?") {
				pi++;
				si++;
			} else if (pc === "[") {
				const end = pat.indexOf("]", pi);
				if (end < 0) {
					if (pat[pi] !== seg[si]) return false;
					pi++;
					si++;
					continue;
				}
				const cls = pat.slice(pi + 1, end);
				const neg = cls.startsWith("^") || cls.startsWith("!");
				const body = neg ? cls.slice(1) : cls;
				const ch = seg[si];
				const hit = body.includes(ch) || this.rangeHit(body, ch);
				if (neg ? !hit : hit) {
					pi = end + 1;
					si++;
				} else return false;
			} else {
				if (pat[pi] !== seg[si]) return false;
				pi++;
				si++;
			}
		}
		while (pi < pat.length && pat[pi] === "*" && pat[pi + 1] === "*") pi += 2;
		return pi === pat.length && si === seg.length;
	}

	private rangeHit(body: string, ch: string): boolean {
		for (let i = 0; i < body.length - 1; i++) {
			if (body[i + 1] === "-" && i + 2 < body.length) {
				const lo = body[i];
				const hi = body[i + 2];
				if (ch >= lo && ch <= hi) return true;
				i += 2;
			}
		}
		return false;
	}
}
