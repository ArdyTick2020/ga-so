/**
 * src/file-types.ts — ripgrep --type 风格的内置文件类型（子集）。
 *
 * 来源：ripgrep 15.1.0 crates/ignore/src/default_types.rs 的 DEFAULT_TYPES
 * （Unlicense/MIT）。此处仅收录 Agent 检索最常用的类型（完整表有数百项，
 * 全量移植超出工具职责；未知类型名明确报错而非静默无结果）。
 * 每项的 glob 列表为上游对应行的原样子集（以扩展名 glob 为主）。
 * 匹配复用 filter-glob 的子集匹配器（对路径或 basename 均可命中）。
 */

import { parseFilterPattern, matchFilterPattern } from "./filter-glob.ts";
import { GrepPatternError } from "../abc.ts";

const TYPE_DEFS: Record<string, string[]> = {
	ada: ["*.adb", "*.ads"],
	asm: ["*.asm", "*.s", "*.S"],
	bat: ["*.bat"],
	bazel: ["*.bazel", "*.bzl", "BUILD", "WORKSPACE"],
	c: ["*.[chH]", "*.[chH].in"],
	clojure: ["*.clj", "*.cljs", "*.cljc"],
	cmake: ["*.cmake", "CMakeLists.txt"],
	config: ["*.cfg", "*.conf", "*.config", "*.ini"],
	cpp: ["*.cpp", "*.cc", "*.cxx", "*.hpp", "*.hh", "*.hxx"],
	csharp: ["*.cs"],
	css: ["*.css", "*.scss"],
	d: ["*.d"],
	dart: ["*.dart"],
	diff: ["*.diff", "*.patch"],
	docker: ["Dockerfile*", "*.dockerfile"],
	elixir: ["*.ex", "*.exs"],
	elm: ["*.elm"],
	erlang: ["*.erl", "*.hrl"],
	fortran: ["*.f", "*.f90", "*.for"],
	go: ["*.go"],
	groovy: ["*.groovy", "*.gradle"],
	hs: ["*.hs", "*.lhs"],
	haskell: ["*.hs", "*.lhs"],
	html: ["*.htm", "*.html", "*.ejs"],
	java: ["*.java", "*.jsp", "*.jspx"],
	js: ["*.js", "*.jsx", "*.vue", "*.cjs", "*.mjs"],
	json: ["*.json"],
	kotlin: ["*.kt", "*.kts"],
	less: ["*.less"],
	lua: ["*.lua"],
	make: ["*.mk", "Makefile", "makefile", "GNUmakefile"],
	md: ["*.md", "*.markdown"],
	markdown: ["*.md", "*.markdown"],
	ocaml: ["*.ml", "*.mli"],
	pascal: ["*.pas", "*.pp"],
	perl: ["*.pl", "*.pm"],
	php: ["*.php"],
	proto: ["*.proto"],
	py: ["*.py", "*.pyi"],
	python: ["*.py", "*.pyi"],
	r: ["*.r", "*.R", "*.Rmd"],
	ruby: ["*.rb", "*.rake", "*.gemspec"],
	rust: ["*.rs"],
	scala: ["*.scala", "*.sbt"],
	sh: ["*.sh", "*.bash", "*.zsh"],
	sql: ["*.sql", "*.psql"],
	swift: ["*.swift"],
	tex: ["*.tex", "*.sty"],
	toml: ["*.toml"],
	ts: ["*.ts", "*.tsx", "*.cts", "*.mts"],
	typescript: ["*.ts", "*.tsx", "*.cts", "*.mts"],
	vim: ["*.vim"],
	xml: ["*.xml", "*.xsd", "*.xsl"],
	yaml: ["*.yaml", "*.yml"],
	zig: ["*.zig"],
};

const compiled = new Map<string, ReturnType<typeof parseFilterPattern>[]>();

export function supportedFileTypes(): string[] {
	return Object.keys(TYPE_DEFS).sort();
}

/** 按类型名返回过滤模式集；未知类型抛出明确错误（并列出支持集） */
export function patternsForFileType(type: string): ReturnType<typeof parseFilterPattern>[] {
	const key = type.trim().toLowerCase();
	const defs = TYPE_DEFS[key];
	if (!defs) {
		throw new GrepPatternError(
			`未知文件类型 \"${type}\"（支持: ${supportedFileTypes().join(", ")}；扩展名过滤请用 include）`,
		);
	}
	let hit = compiled.get(key);
	if (!hit) {
		hit = defs.map((g) => parseFilterPattern(g));
		compiled.set(key, hit);
	}
	return hit;
}

export function matchesFileType(type: string, relPosix: string, isDir = false): boolean {
	const pats = patternsForFileType(type);
	const base = relPosix.split("/").pop() ?? relPosix;
	return pats.some((fp) => matchFilterPattern(fp, relPosix, isDir) || matchFilterPattern(fp, base, isDir));
}
