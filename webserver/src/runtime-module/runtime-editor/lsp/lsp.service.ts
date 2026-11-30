import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { appConfig } from "../../../config/app.config";
import type { CompletionItem, CompletionKind, CompleteRequest, CompleteResponse } from "./lsp.types";

/// 参与建索引的文本扩展名：只收代码与配置文件，二进制一律跳过
const INDEX_EXTENSIONS = new Set([
	"ts", "tsx", "js", "jsx", "mjs", "cjs", "vue", "svelte",
	"py", "java", "kt", "go", "rs", "c", "h", "cpp", "hpp", "cs", "php", "rb", "swift",
	"css", "scss", "less", "html", "htm", "json", "md", "yml", "yaml", "toml", "sh", "bash", "sql",
]);

/// 与资源管理器一致的不参与目录（外加常见巨型缓存/虚拟环境目录）
const IGNORED_DIRS = new Set([
	"node_modules", ".git", "dist", "build", "out", "coverage", ".cache", ".trae", ".screenshots",
	".mini-pi", ".pi-agent", ".vscode", ".attachments", ".DS_Store", "__pycache__", ".idea",
	"target", ".venv", "venv", "env", ".next", ".nuxt", ".turbo", ".pytest_cache",
]);

/// 单文件参与建索引的体积上限与行数上限：巨型产物文件直接跳过
const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILE_LINES = 12_000;

/// 单次 live 分析窗口上限：超过时只解析首部 + 光标附近窗口，保证补全 < 5ms
const MAX_LIVE_WINDOW = 160_000;

/// 工作区参与建索引的文件数上限与单目录遍历上限
const MAX_FILES = 1_500;
const MAX_DIR_ENTRIES = 2_000;

/// 目录递归深度上限
const MAX_DEPTH = 10;

/// 后台索引最小重建间隔（毫秒）
const RESCAN_INTERVAL = 60_000;

/// 每次事件循环让出前的并发文件批大小
const SCAN_BATCH_SIZE = 16;

/// 返回给前端的补全条数上限
const MAX_ITEMS = 60;

/// 语言关键字与常用内置标识符：按扩展名分组
const KEYWORDS: Record<string, string[]> = {
	ts: [
		"abstract", "as", "async", "await", "break", "case", "catch", "class", "const", "constructor",
		"continue", "declare", "default", "delete", "do", "else", "enum", "export", "extends", "false",
		"finally", "for", "from", "function", "get", "if", "implements", "import", "in", "instanceof",
		"interface", "keyof", "let", "namespace", "new", "null", "of", "private", "protected", "public",
		"readonly", "return", "set", "static", "super", "switch", "this", "throw", "true", "try", "type",
		"typeof", "undefined", "var", "void", "while", "yield",
		"Promise", "Array", "Record", "Partial", "Required", "Pick", "Omit", "Readonly", "Map", "Set",
		"Object", "String", "Number", "Boolean", "Date", "RegExp", "Error", "JSON", "Math",
		"console", "window", "document", "navigator", "localStorage", "fetch", "setTimeout", "setInterval",
		"clearTimeout", "clearInterval", "requestAnimationFrame", "process", "Buffer",
	],
	py: [
		"False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue",
		"def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in",
		"is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
		"print", "len", "range", "enumerate", "zip", "dict", "list", "set", "tuple", "str", "int", "float",
		"bool", "isinstance", "open", "json", "os", "sys", "math", "re", "pathlib",
	],
	java: [
		"abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const",
		"continue", "default", "do", "double", "else", "enum", "extends", "final", "finally", "float",
		"for", "if", "implements", "import", "instanceof", "int", "interface", "long", "native", "new",
		"package", "private", "protected", "public", "return", "short", "static", "super", "switch",
		"synchronized", "this", "throw", "throws", "try", "void", "volatile", "while",
		"String", "Integer", "Boolean", "List", "Map", "Set", "System", "Optional", "Override",
	],
	go: [
		"break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for",
		"func", "go", "goto", "if", "import", "interface", "map", "package", "range", "return", "select",
		"struct", "switch", "type", "var", "nil", "true", "false", "fmt", "len", "make", "append", "error", "string",
	],
	rs: [
		"as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern",
		"false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub",
		"ref", "return", "self", "static", "struct", "super", "trait", "true", "type", "unsafe", "use",
		"where", "while", "String", "Vec", "Option", "Result", "Some", "None", "Ok", "Err", "println",
	],
	c: [
		"break", "case", "char", "const", "continue", "default", "do", "double", "else", "enum", "extern",
		"float", "for", "goto", "if", "inline", "int", "long", "register", "return", "short", "signed",
		"sizeof", "static", "struct", "switch", "typedef", "union", "unsigned", "void", "volatile", "while",
		"printf", "malloc", "free", "size_t", "nullptr", "std", "vector", "string",
	],
	css: [
		"align-items", "background", "background-color", "border", "border-radius", "bottom", "box-shadow",
		"color", "content", "cursor", "display", "flex", "flex-direction", "flex-wrap", "font-family",
		"font-size", "font-weight", "gap", "grid", "grid-template-columns", "height", "justify-content",
		"left", "line-height", "margin", "max-width", "min-height", "min-width", "opacity", "overflow",
		"padding", "position", "right", "text-align", "top", "transform", "transition", "white-space",
		"width", "z-index",
	],
	html: [
		"div", "span", "section", "header", "footer", "main", "nav", "article", "button", "input",
		"textarea", "select", "option", "label", "form", "script", "style", "link", "meta", "img", "a", "ul", "li",
	],
	sql: [
		"SELECT", "FROM", "WHERE", "GROUP", "ORDER", "BY", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER",
		"INSERT", "INTO", "UPDATE", "DELETE", "CREATE", "TABLE", "INDEX", "ALTER", "DROP", "LIMIT", "OFFSET",
		"VALUES", "SET", "AS", "ON", "AND", "OR", "NOT", "NULL", "COUNT", "SUM", "AVG",
	],
	sh: ["if", "then", "else", "fi", "for", "in", "do", "done", "while", "case", "esac", "function", "echo", "export", "local", "return"],
};

/// 关键字派生的扩展名归属：同族语言共用一份表
const KEYWORD_ALIAS: Record<string, string> = {
	tsx: "ts", jsx: "ts", js: "ts", mjs: "ts", cjs: "ts", vue: "ts", svelte: "ts",
	kt: "java", cs: "java", php: "java", rb: "py", swift: "java",
	h: "c", cpp: "c", hpp: "c",
	scss: "css", less: "css", htm: "html", md: "html", json: "ts", yml: "py", yaml: "py", toml: "py", bash: "sh",
};

/// 常见对象/模块成员补全表：输入 `console.` / `Math.` / `JSON.` 等即精准下发
const BUILTIN_MEMBERS: Record<string, Array<{ label: string; kind: CompletionKind; detail: string }>> = {
	console: [
		{ label: "log", kind: "method", detail: "console.log(...data)" },
		{ label: "warn", kind: "method", detail: "console.warn(...data)" },
		{ label: "error", kind: "method", detail: "console.error(...data)" },
		{ label: "info", kind: "method", detail: "console.info(...data)" },
		{ label: "debug", kind: "method", detail: "console.debug(...data)" },
		{ label: "table", kind: "method", detail: "console.table(data)" },
		{ label: "dir", kind: "method", detail: "console.dir(item)" },
		{ label: "time", kind: "method", detail: "console.time(label)" },
		{ label: "timeEnd", kind: "method", detail: "console.timeEnd(label)" },
		{ label: "trace", kind: "method", detail: "console.trace(...data)" },
		{ label: "assert", kind: "method", detail: "console.assert(cond, ...data)" },
		{ label: "clear", kind: "method", detail: "console.clear()" },
	],
	Math: [
		{ label: "abs", kind: "method", detail: "Math.abs(x)" },
		{ label: "ceil", kind: "method", detail: "Math.ceil(x)" },
		{ label: "floor", kind: "method", detail: "Math.floor(x)" },
		{ label: "round", kind: "method", detail: "Math.round(x)" },
		{ label: "max", kind: "method", detail: "Math.max(...values)" },
		{ label: "min", kind: "method", detail: "Math.min(...values)" },
		{ label: "random", kind: "method", detail: "Math.random()" },
		{ label: "pow", kind: "method", detail: "Math.pow(x, y)" },
		{ label: "sqrt", kind: "method", detail: "Math.sqrt(x)" },
		{ label: "trunc", kind: "method", detail: "Math.trunc(x)" },
		{ label: "sign", kind: "method", detail: "Math.sign(x)" },
		{ label: "PI", kind: "constant", detail: "number" },
	],
	JSON: [
		{ label: "parse", kind: "method", detail: "JSON.parse(text)" },
		{ label: "stringify", kind: "method", detail: "JSON.stringify(value, replacer?, space?)" },
	],
	Object: [
		{ label: "keys", kind: "method", detail: "Object.keys(o)" },
		{ label: "values", kind: "method", detail: "Object.values(o)" },
		{ label: "entries", kind: "method", detail: "Object.entries(o)" },
		{ label: "fromEntries", kind: "method", detail: "Object.fromEntries(entries)" },
		{ label: "assign", kind: "method", detail: "Object.assign(target, ...sources)" },
		{ label: "freeze", kind: "method", detail: "Object.freeze(o)" },
		{ label: "hasOwn", kind: "method", detail: "Object.hasOwn(o, key)" },
	],
	Array: [
		{ label: "isArray", kind: "method", detail: "Array.isArray(arg)" },
		{ label: "from", kind: "method", detail: "Array.from(iterable)" },
		{ label: "of", kind: "method", detail: "Array.of(...items)" },
	],
	Promise: [
		{ label: "all", kind: "method", detail: "Promise.all(values)" },
		{ label: "allSettled", kind: "method", detail: "Promise.allSettled(values)" },
		{ label: "race", kind: "method", detail: "Promise.race(values)" },
		{ label: "any", kind: "method", detail: "Promise.any(values)" },
		{ label: "resolve", kind: "method", detail: "Promise.resolve(value)" },
		{ label: "reject", kind: "method", detail: "Promise.reject(reason)" },
	],
	Number: [
		{ label: "isFinite", kind: "method", detail: "Number.isFinite(v)" },
		{ label: "isInteger", kind: "method", detail: "Number.isInteger(v)" },
		{ label: "isNaN", kind: "method", detail: "Number.isNaN(v)" },
		{ label: "parseInt", kind: "method", detail: "Number.parseInt(s, radix?)" },
		{ label: "parseFloat", kind: "method", detail: "Number.parseFloat(s)" },
	],
	Date: [
		{ label: "now", kind: "method", detail: "Date.now()" },
		{ label: "parse", kind: "method", detail: "Date.parse(s)" },
	],
	document: [
		{ label: "querySelector", kind: "method", detail: "document.querySelector(selectors)" },
		{ label: "querySelectorAll", kind: "method", detail: "document.querySelectorAll(selectors)" },
		{ label: "getElementById", kind: "method", detail: "document.getElementById(id)" },
		{ label: "createElement", kind: "method", detail: "document.createElement(tagName)" },
		{ label: "addEventListener", kind: "method", detail: "document.addEventListener(type, listener)" },
		{ label: "body", kind: "property", detail: "HTMLElement" },
		{ label: "documentElement", kind: "property", detail: "HTMLElement" },
	],
	window: [
		{ label: "addEventListener", kind: "method", detail: "window.addEventListener(type, listener)" },
		{ label: "removeEventListener", kind: "method", detail: "window.removeEventListener(type, listener)" },
		{ label: "localStorage", kind: "property", detail: "Storage" },
		{ label: "location", kind: "property", detail: "Location" },
		{ label: "innerWidth", kind: "property", detail: "number" },
		{ label: "innerHeight", kind: "property", detail: "number" },
	],
	localStorage: [
		{ label: "getItem", kind: "method", detail: "localStorage.getItem(key)" },
		{ label: "setItem", kind: "method", detail: "localStorage.setItem(key, value)" },
		{ label: "removeItem", kind: "method", detail: "localStorage.removeItem(key)" },
		{ label: "clear", kind: "method", detail: "localStorage.clear()" },
	],
	process: [
		{ label: "env", kind: "property", detail: "NodeJS.ProcessEnv" },
		{ label: "cwd", kind: "method", detail: "process.cwd()" },
		{ label: "argv", kind: "property", detail: "string[]" },
		{ label: "exit", kind: "method", detail: "process.exit(code?)" },
	],
	path: [
		{ label: "join", kind: "method", detail: "path.join(...paths)" },
		{ label: "resolve", kind: "method", detail: "path.resolve(...paths)" },
		{ label: "dirname", kind: "method", detail: "path.dirname(p)" },
		{ label: "basename", kind: "method", detail: "path.basename(p)" },
		{ label: "extname", kind: "method", detail: "path.extname(p)" },
	],
	fs: [
		{ label: "readFile", kind: "method", detail: "fs.readFile(path, encoding)" },
		{ label: "writeFile", kind: "method", detail: "fs.writeFile(path, data)" },
		{ label: "readdir", kind: "method", detail: "fs.readdir(path)" },
		{ label: "mkdir", kind: "method", detail: "fs.mkdir(path, options)" },
		{ label: "stat", kind: "method", detail: "fs.stat(path)" },
		{ label: "rm", kind: "method", detail: "fs.rm(path, options)" },
	],
};

/// 常见实例方法（点号后兜底补全，覆盖数组 / 字符串 / Map / Set / Promise）
const COMMON_MEMBER_METHODS: Array<{ label: string; kind: CompletionKind; detail: string }> = [
	{ label: "length", kind: "property", detail: "number" },
	{ label: "map", kind: "method", detail: "array.map(fn)" },
	{ label: "filter", kind: "method", detail: "array.filter(fn)" },
	{ label: "reduce", kind: "method", detail: "array.reduce(fn, init)" },
	{ label: "forEach", kind: "method", detail: "array.forEach(fn)" },
	{ label: "find", kind: "method", detail: "array.find(fn)" },
	{ label: "some", kind: "method", detail: "array.some(fn)" },
	{ label: "every", kind: "method", detail: "array.every(fn)" },
	{ label: "includes", kind: "method", detail: "includes(search)" },
	{ label: "indexOf", kind: "method", detail: "indexOf(search)" },
	{ label: "push", kind: "method", detail: "array.push(...items)" },
	{ label: "pop", kind: "method", detail: "array.pop()" },
	{ label: "slice", kind: "method", detail: "slice(start?, end?)" },
	{ label: "splice", kind: "method", detail: "array.splice(start, count)" },
	{ label: "join", kind: "method", detail: "array.join(sep?)" },
	{ label: "sort", kind: "method", detail: "array.sort(compareFn?)" },
	{ label: "trim", kind: "method", detail: "string.trim()" },
	{ label: "split", kind: "method", detail: "string.split(sep)" },
	{ label: "replace", kind: "method", detail: "string.replace(pattern, repl)" },
	{ label: "startsWith", kind: "method", detail: "string.startsWith(prefix)" },
	{ label: "endsWith", kind: "method", detail: "string.endsWith(suffix)" },
	{ label: "toLowerCase", kind: "method", detail: "string.toLowerCase()" },
	{ label: "toUpperCase", kind: "method", detail: "string.toUpperCase()" },
	{ label: "toString", kind: "method", detail: "toString()" },
	{ label: "then", kind: "method", detail: "promise.then(onFulfilled)" },
	{ label: "catch", kind: "method", detail: "promise.catch(onRejected)" },
	{ label: "finally", kind: "method", detail: "promise.finally(onFinally)" },
	{ label: "get", kind: "method", detail: "map.get(key)" },
	{ label: "set", kind: "method", detail: "map.set(key, value)" },
	{ label: "has", kind: "method", detail: "has(key)" },
	{ label: "delete", kind: "method", detail: "delete(key)" },
	{ label: "add", kind: "method", detail: "set.add(value)" },
	{ label: "clear", kind: "method", detail: "clear()" },
	{ label: "keys", kind: "method", detail: "keys()" },
	{ label: "values", kind: "method", detail: "values()" },
	{ label: "entries", kind: "method", detail: "entries()" },
];

/// 声明行识别规则：名称捕获组固定为 m[1]
const SYMBOL_RULES: Array<{ re: RegExp; kind: CompletionKind }> = [
	{ re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)/, kind: "function" },
	{ re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: "class" },
	{ re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: "interface" },
	{ re: /^\s*(?:export\s+)?(?:type|enum)\s+([A-Za-z_$][\w$]*)/, kind: "interface" },
	{ re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Z][A-Z0-9_]{1,})\s*=/, kind: "constant" },
	{ re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, kind: "function" },
	{ re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/, kind: "variable" },
	{ re: /^\s*(?:public\s+|private\s+|protected\s+|static\s+|async\s+|readonly\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::[^{;]+)?\{/, kind: "method" },
	{ re: /^\s*(?:async\s+)?def\s+([A-Za-z_][\w]*)/, kind: "function" },
	{ re: /^\s*class\s+([A-Za-z_][\w]*)/, kind: "class" },
	{ re: /^\s*(?:public|private|protected)?\s*(?:static\s+)?(?:final\s+)?[\w<>[\]]+\s+([A-Za-z_][\w]*)\s*\([^)]*\)\s*\{/, kind: "method" },
	{ re: /^\s*(?:func|fn)\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)/, kind: "function" },
	{ re: /^\s*(?:struct|trait|enum|impl|type)\s+([A-Za-z_][\w]*)/, kind: "class" },
	{ re: /^\s*#define\s+([A-Za-z_][\w]*)/, kind: "constant" },
	{ re: /^\s*(--[A-Za-z0-9_-]+)\s*:/, kind: "property" },
];

/// 通用标识符：长度 ≥ 2 才进词表
const WORD_RE = /[A-Za-z_$][A-Za-z0-9_$]{1,}/g;

/// 光标前缀：允许 $ _ @ 起始
const PREFIX_RE = /([A-Za-z_$@][A-Za-z0-9_$]*)$/;

/// 单文件索引结构
interface FileIndex {
	mtimeMs: number;
	size: number;
	key: string;
	symbols: Array<{ name: string; kind: CompletionKind; line: number; text: string }>;
	words: Set<string>;
}

/// 一条待下发候选
interface Candidate extends CompletionItem {
	source: "member" | "doc" | "word" | "workspace" | "keyword";
	name: string;
}

const RESERVED_WORDS = new Set([
	"const", "let", "var", "function", "return", "true", "false",
	"null", "undefined", "import", "export", "class", "this",
]);

/**
 * 轻量 LSP 服务：
 * - 补全热路径全内存计算（< 5ms），绝不阻塞等待全盘扫描或全文件 stat
 * - 工作区索引在后台分批并发并让出事件循环，文件变动由增量通知与写入直接同步
 */
@Injectable()
export class LspService implements OnModuleDestroy {
	private readonly logger = new Logger("LSP");
	private readonly root = path.resolve(appConfig().workspaceRoot);
	private files = new Map<string, FileIndex>();
	private scanning: Promise<void> | null = null;
	private lastScanAt = 0;
	private rescanTimer: NodeJS.Timeout | null = null;
	private periodicTimer: NodeJS.Timeout | null = null;
	private initTimer: NodeJS.Timeout | null = null;
	private destroyed = false;

	constructor() {
		this.initTimer = setTimeout(() => {
			this.scheduleBackgroundScan();
		}, 120);
		this.initTimer.unref();

		this.periodicTimer = setInterval(() => {
			this.scheduleBackgroundScan(true);
		}, RESCAN_INTERVAL);
		this.periodicTimer.unref();
	}

	onModuleDestroy(): void {
		this.destroyed = true;
		if (this.initTimer) clearTimeout(this.initTimer);
		if (this.rescanTimer) clearTimeout(this.rescanTimer);
		if (this.periodicTimer) clearInterval(this.periodicTimer);
		this.initTimer = null;
		this.rescanTimer = null;
		this.periodicTimer = null;
	}

	/** 标记索引需要刷新：仅安排后台异步扫描，不阻塞任何正在到来的补全请求 */
	invalidate(): void {
		this.lastScanAt = 0;
		this.debouncedBackgroundScan();
	}

	/** 增量更新单文件索引（由 WorkspaceService.writeFile 调用，微秒级） */
	upsertFile(absOrKey: string, content: string): void {
		const key = this.toKey(absOrKey);
		if (!key) return;
		const ext = this.extOf(key);
		if (!INDEX_EXTENSIONS.has(ext) || content.length > MAX_FILE_BYTES) return;
		const entry = buildFileIndex(key, Date.now(), Buffer.byteLength(content, "utf8"), content);
		if (entry) this.files.set(key, entry);
	}

	/** 增量删除文件或目录前缀索引 */
	removePath(absOrKey: string): void {
		const key = this.toKey(absOrKey);
		if (!key) return;
		this.files.delete(key);
		const prefix = `${key}/`;
		for (const k of this.files.keys()) {
			if (k.startsWith(prefix)) this.files.delete(k);
		}
	}

	/** 磁盘文件变动回调（由 WorkspaceWatchService 推送） */
	handleDiskEvents(fileKeys: string[], dirKeys: string[], fullRefresh: boolean): void {
		if (fullRefresh || dirKeys.length > 0) {
			this.debouncedBackgroundScan();
			return;
		}
		if (!fileKeys.length) return;
		void this.refreshChangedFiles(fileKeys.slice(0, 40));
	}

	/** 索引规模：健康检查与冒烟测试读 */
	stats(): { files: number; symbols: number } {
		let symbols = 0;
		for (const file of this.files.values()) symbols += file.symbols.length;
		return { files: this.files.size, symbols };
	}

	/**
	 * 计算补全：纯内存 + 仅必要时读单文件磁盘，绝不等待全工作区扫描
	 */
	async complete(req: CompleteRequest): Promise<CompleteResponse> {
		const startedAt = performance.now();
		if (!this.scanning && (this.lastScanAt === 0 || Date.now() - this.lastScanAt > RESCAN_INTERVAL)) {
			this.scheduleBackgroundScan();
		}

		const key = this.toKey(req.path);
		const ext = this.extOf(key);

		const rawContent = typeof req.content === "string" ? req.content : await this.readDisk(key);
		// 先统一换行符再算偏移与切片，避免 CRLF 文件行末计算偏 1 位
		const content = rawContent.replace(/\r\n?/g, "\n");
		const caret = resolveCaret(content, req.line, req.column);
		const lineStart = content.lastIndexOf("\n", Math.max(0, caret - 1)) + 1;
		const before = content.slice(lineStart, caret);

		const memberMatch = /([A-Za-z_$][\w$]*)\.\s*([A-Za-z_$][\w$]*)?$/.exec(before);
		const rawPrefix = memberMatch
			? (memberMatch[2] ?? "")
			: (PREFIX_RE.exec(before)?.[1] ?? "").replace(/^@/, "");
		const prefix = rawPrefix;
		const memberAccess =
			Boolean(memberMatch) || /[.)\]]\s*$/.test(before.slice(0, before.length - prefix.length));
		const receiver = memberMatch?.[1] ?? "";

		// 大文件时聚焦首部与光标窗口提取符号，避免毫秒级瓶颈
		const sample = sliceFocusWindow(content, caret);
		const lines = sample.split("\n");
		const liveSymbols = extractSymbols(sample, lines);
		const liveWords = extractWords(sample);
		if (key) {
			const prev = this.files.get(key);
			this.files.set(key, {
				mtimeMs: prev?.mtimeMs ?? 0,
				size: content.length,
				key,
				symbols: liveSymbols,
				words: liveWords,
			});
		}

		const candidates: Candidate[] = [];
		const seen = new Set<string>();

		if (memberAccess) {
			// A) 点号成员访问：优先匹配已知内建对象与局部对象/类成员
			if (receiver && BUILTIN_MEMBERS[receiver]) {
				for (const member of BUILTIN_MEMBERS[receiver]) {
					if (!accept(member.label, prefix)) continue;
					push(candidates, seen, {
						label: member.label,
						kind: member.kind,
						detail: member.detail,
						source: "member",
						name: member.label,
						boost: 68,
					});
				}
			}

			// 从当前窗口提取对象字面量字段 / class 方法 / interface 属性
			if (receiver) {
				for (const prop of extractObjectMembers(sample, receiver)) {
					if (!accept(prop.name, prefix)) continue;
					push(candidates, seen, {
						label: prop.name,
						kind: prop.kind,
						detail: `${receiver}.${prop.name}`,
						source: "doc",
						name: prop.name,
						boost: 56,
					});
				}
			}

			// 当前文件里的 method/property 符号
			for (const symbol of liveSymbols) {
				if (symbol.kind !== "method" && symbol.kind !== "property") continue;
				if (!accept(symbol.name, prefix)) continue;
				push(candidates, seen, {
					label: symbol.name,
					kind: symbol.kind,
					detail: `当前文件:${symbol.line}`,
					documentation: symbol.text.slice(0, 160),
					source: "doc",
					name: symbol.name,
					boost: 44,
				});
			}

			// 通用原型方法（map/filter/trim/then...）作为兜底
			for (const method of COMMON_MEMBER_METHODS) {
				if (!accept(method.label, prefix)) continue;
				push(candidates, seen, {
					label: method.label,
					kind: method.kind,
					detail: method.detail,
					source: "member",
					name: method.label,
					boost: 26,
				});
			}
		} else {
			// B) 常规标识符补全：当前文件符号 → 跨文件工作区符号 → 当前文件词表 → 语言关键字
			for (const symbol of liveSymbols) {
				if (!accept(symbol.name, prefix)) continue;
				push(candidates, seen, {
					label: symbol.name,
					kind: symbol.kind,
					detail: `当前文件:${symbol.line}`,
					documentation: symbol.text.slice(0, 160),
					source: "doc",
					name: symbol.name,
					boost: 52,
				});
			}

			// 跨文件工作区符号（直读内存缓存）
			if (prefix.length >= 1) {
				for (const file of this.files.values()) {
					if (file.key === key) continue;
					for (const symbol of file.symbols) {
						if (!accept(symbol.name, prefix)) continue;
						push(candidates, seen, {
							label: symbol.name,
							kind: symbol.kind,
							detail: `${shortPath(file.key)}:${symbol.line}`,
							documentation: symbol.text.slice(0, 160),
							source: "workspace",
							name: symbol.name,
							boost: 32,
						});
						if (candidates.length >= MAX_ITEMS * 3) break;
					}
					if (candidates.length >= MAX_ITEMS * 3) break;
				}
			}

			// 文档词表：兜住「先写参数 / 局部变量」的补全
			if (prefix.length >= 1) {
				for (const word of liveWords) {
					if (!accept(word, prefix) || isReserved(word)) continue;
					push(candidates, seen, {
						label: word,
						kind: "variable",
						detail: "当前文件",
						source: "word",
						name: word,
						boost: 20,
					});
				}
			}

			// 语言关键字与内建全局标识符
			const group = KEYWORD_ALIAS[ext] ?? ext;
			for (const keyword of KEYWORDS[group] ?? []) {
				if (!accept(keyword, prefix)) continue;
				const isGlobal = /^[A-Z]/.test(keyword) || keyword in BUILTIN_MEMBERS || keyword === "fetch";
				push(candidates, seen, {
					label: keyword,
					kind: isGlobal ? "constant" : "keyword",
					detail: isGlobal ? "全局对象" : "关键字",
					source: "keyword",
					name: keyword,
					boost: isGlobal ? 12 : 6,
				});
			}
		}

		const items = candidates
			.sort((a, b) => score(b, prefix) - score(a, prefix) || a.label.length - b.label.length || a.label.localeCompare(b.label))
			.slice(0, MAX_ITEMS)
			.map(toItem);

		return {
			items,
			prefix,
			stats: this.stats(),
			elapsedMs: Math.round((performance.now() - startedAt) * 100) / 100,
		};
	}

	/** 节流安排后台全量扫描 */
	private debouncedBackgroundScan(): void {
		if (this.destroyed || this.rescanTimer) return;
		this.rescanTimer = setTimeout(() => {
			this.rescanTimer = null;
			this.scheduleBackgroundScan(true);
		}, 1_500);
		this.rescanTimer.unref();
	}

	/** 启动后台异步扫描（fire-and-forget，不阻塞请求） */
	private scheduleBackgroundScan(force = false): void {
		if (this.destroyed || this.scanning) return;
		if (!force && this.files.size > 0 && Date.now() - this.lastScanAt < RESCAN_INTERVAL) return;
		this.scanning = this.scan().finally(() => {
			this.scanning = null;
		});
	}

	/** 增量刷新少数变动的文件 */
	private async refreshChangedFiles(fileKeys: string[]): Promise<void> {
		for (const raw of fileKeys) {
			if (this.destroyed) return;
			const key = this.toKey(raw);
			if (!key) continue;
			const ext = this.extOf(key);
			if (!INDEX_EXTENSIONS.has(ext)) continue;
			const abs = this.toAbs(key);
			const indexed = await this.indexFile(abs);
			if (indexed) this.files.set(indexed.key, indexed);
			else this.files.delete(key);
		}
	}

	/** 后台并发分批扫描工作区：每批让出事件循环，大目录按上限截断 */
	private async scan(): Promise<void> {
		const next = new Map<string, FileIndex>();
		let count = 0;

		const walk = async (dir: string, depth: number): Promise<void> => {
			if (this.destroyed || depth > MAX_DEPTH || count >= MAX_FILES) return;
			let entries: Dirent[];
			try {
				entries = await fs.readdir(dir, { withFileTypes: true });
			} catch {
				return;
			}

			const subdirs: string[] = [];
			const fileBatch: string[] = [];
			const limit = Math.min(entries.length, MAX_DIR_ENTRIES);

			for (let idx = 0; idx < limit; idx += 1) {
				const entry = entries[idx];
				if (entry.name.startsWith(".") && entry.name !== ".env") continue;
				if (IGNORED_DIRS.has(entry.name)) continue;
				if (entry.isSymbolicLink()) continue;
				const abs = path.join(dir, entry.name);
				if (entry.isDirectory()) {
					subdirs.push(abs);
				} else if (entry.isFile() && INDEX_EXTENSIONS.has(this.extOf(entry.name))) {
					fileBatch.push(abs);
				}
			}

			for (let i = 0; i < fileBatch.length && count < MAX_FILES; i += SCAN_BATCH_SIZE) {
				if (this.destroyed) return;
				const slice = fileBatch.slice(i, i + SCAN_BATCH_SIZE);
				const results = await Promise.all(slice.map((abs) => this.indexFile(abs)));
				for (const indexed of results) {
					if (!indexed) continue;
					next.set(indexed.key, indexed);
					count += 1;
					if (count >= MAX_FILES) break;
				}
				await yieldEventLoop();
			}

			for (const sub of subdirs) {
				if (this.destroyed || count >= MAX_FILES) break;
				await walk(sub, depth + 1);
			}
		};

		try {
			await fs.access(this.root);
		} catch {
			this.files.clear();
			this.lastScanAt = Date.now();
			return;
		}

		await walk(this.root, 0);
		if (this.destroyed) return;
		for (const [key, file] of this.files) {
			if (!next.has(key) && count < MAX_FILES * 2) next.set(key, file);
		}
		this.files = next;
		this.lastScanAt = Date.now();
		this.logger.log(`符号索引就绪：${next.size} 个文件 · ${this.stats().symbols} 个符号`);
	}

	/** 单文件建索引：体积 / 行数超限直接放弃 */
	private async indexFile(abs: string): Promise<FileIndex | null> {
		try {
			const stat = await fs.stat(abs);
			if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
			const key = this.toKey(abs);
			const cached = this.files.get(key);
			if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
				return cached;
			}
			const text = await fs.readFile(abs, "utf8");
			if (text.includes("\u0000")) return null;
			return buildFileIndex(key, stat.mtimeMs, stat.size, text);
		} catch {
			return null;
		}
	}

	/** 读磁盘内容：读不到返回空串，保证补全接口不因单个文件失败 */
	private async readDisk(key: string): Promise<string> {
		if (!key) return "";
		try {
			const abs = this.toAbs(key);
			const stat = await fs.stat(abs);
			if (stat.size > MAX_FILE_BYTES) return "";
			return await fs.readFile(abs, "utf8");
		} catch {
			return "";
		}
	}

	/** 节点 key 归一：允许前端传绝对路径 / 相对路径 / 带根 key 的路径 */
	private toKey(raw?: string): string {
		if (!raw) return "";
		const normalized = raw.replace(/\\/g, "/");
		const rootKey = `/${path.basename(this.root)}`;
		if (normalized === rootKey) return "";
		if (normalized.startsWith(`${rootKey}/`)) return normalized.slice(rootKey.length + 1);
		if (path.isAbsolute(normalized)) return path.relative(this.root, normalized).split(path.sep).join("/");
		return normalized.replace(/^\/+/, "").replace(/^\.\//, "");
	}

	/** key → 绝对路径 */
	private toAbs(key: string): string {
		return path.resolve(this.root, key);
	}

	/** 扩展名：小写，无扩展名为空串 */
	private extOf(key: string): string {
		const index = key.lastIndexOf(".");
		return index > 0 ? key.slice(index + 1).toLowerCase() : "";
	}
}

function yieldEventLoop(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
}

function sliceFocusWindow(content: string, caret: number): string {
	if (content.length <= MAX_LIVE_WINDOW) return content;
	const head = content.slice(0, 32_000);
	const start = Math.max(32_000, caret - 60_000);
	const end = Math.min(content.length, caret + 40_000);
	return `${head}\n${content.slice(start, end)}`;
}

/** 建单文件索引：声明符号 + 词表 */
function buildFileIndex(key: string, mtimeMs: number, size: number, text: string): FileIndex | null {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	if (lines.length > MAX_FILE_LINES) return null;
	return { key, mtimeMs, size, symbols: extractSymbols(text, lines), words: extractWords(text) };
}

/** 从文本提取声明符号（含导入符号与函数参数） */
function extractSymbols(text: string, lines?: string[]): FileIndex["symbols"] {
	const source = lines ?? text.replace(/\r\n?/g, "\n").split("\n");
	const symbols: FileIndex["symbols"] = [];
	const seen = new Set<string>();
	const add = (name: string, kind: CompletionKind, lineNo: number, lineText: string) => {
		if (!name || seen.has(name) || isReserved(name)) return;
		seen.add(name);
		symbols.push({ name, kind, line: lineNo, text: lineText.trim() });
	};

	for (let i = 0; i < source.length; i += 1) {
		const line = source[i] ?? "";
		if (line.length > 300) continue;

		for (const rule of SYMBOL_RULES) {
			const match = rule.re.exec(line);
			const name = match?.[1];
			if (name) {
				add(name, rule.kind, i + 1, line);
				break;
			}
		}

		const namedImport = /^\s*import\s+(?:type\s+)?\{([^}]+)\}/.exec(line);
		if (namedImport?.[1]) {
			for (const part of namedImport[1].split(",")) {
				const aliasMatch = /\bas\s+([A-Za-z_$][\w$]*)$/.exec(part.trim());
				const ident = aliasMatch?.[1] ?? /^(?:type\s+)?([A-Za-z_$][\w$]*)$/.exec(part.trim())?.[1];
				if (ident) add(ident, "variable", i + 1, line);
			}
		}
		const defaultImport = /^\s*import\s+([A-Za-z_$][\w$]*)\s+from\b/.exec(line);
		if (defaultImport?.[1]) add(defaultImport[1], "variable", i + 1, line);

		const paramMatch = /(?:function\s+[A-Za-z_$][\w$]*|\([^)]*\)\s*(?::[^{=]+)?(?:=>|\{))\s*/.exec(line);
		if (paramMatch) {
			const paren = /\(([^()]{1,160})\)/.exec(line);
			if (paren?.[1]) {
				for (const rawParam of paren[1].split(",")) {
					const paramName = /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(rawParam)?.[1];
					if (paramName) add(paramName, "variable", i + 1, line);
				}
			}
		}
	}
	return symbols;
}

/** 从当前文本提取指定对象字面量或 this 所在类的属性/方法 */
function extractObjectMembers(content: string, receiver: string): Array<{ name: string; kind: CompletionKind }> {
	const result: Array<{ name: string; kind: CompletionKind }> = [];
	const seen = new Set<string>();
	if (receiver === "this") {
		const lines = content.split("\n");
		for (const line of lines) {
			const m = /^\s*(?:public\s+|private\s+|protected\s+|readonly\s+|async\s+)*([A-Za-z_$][\w$]*)\s*(?:\([^)]*\)\s*(?::|\{)|[:=])/.exec(line);
			const name = m?.[1];
			if (name && !seen.has(name) && !isReserved(name)) {
				seen.add(name);
				result.push({ name, kind: line.includes("(") ? "method" : "property" });
			}
		}
		return result;
	}

	const escaped = receiver.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const objPattern = new RegExp(`(?:const|let|var)\\s+${escaped}(?:\\s*:[^=]+)?\\s*=\\s*\\{([\\s\\S]{0,1200})\\}`, "m");
	const block = objPattern.exec(content)?.[1];
	if (block) {
		const lines = block.split(/[,;\n]/);
		for (const part of lines) {
			const m = /^\s*([A-Za-z_$][\w$]*)\s*(?::|\(|$)/.exec(part);
			const name = m?.[1];
			if (name && !seen.has(name) && !isReserved(name)) {
				seen.add(name);
				result.push({ name, kind: part.includes("(") ? "method" : "property" });
			}
		}
	}
	return result;
}

/** 提取词表：过滤语言关键字与极短词 */
function extractWords(text: string): Set<string> {
	const words = new Set<string>();
	const matches = text.match(WORD_RE) ?? [];
	for (const word of matches) {
		if (word.length > 40 || isReserved(word)) continue;
		words.add(word);
	}
	return words;
}

/** 是否语言保留字：词表里不收录，避免与关键字重复 */
function isReserved(word: string): boolean {
	return RESERVED_WORDS.has(word.toLowerCase());
}

/** 匹配判定：前缀优先；长度 >= 2 时放开驼峰/子串命中以便快速检索 */
function accept(name: string, prefix: string): boolean {
	if (!prefix) return name.length > 0;
	if (name.length < prefix.length) return false;
	const lowerName = name.toLowerCase();
	const lowerPrefix = prefix.toLowerCase();
	if (lowerName.startsWith(lowerPrefix)) return true;
	return prefix.length >= 2 && lowerName.includes(lowerPrefix);
}

/** 打分：精确前缀 > 不区分大小写前缀 > 子串，兼顾来源权重与短名 */
function score(item: Candidate, prefix: string): number {
	if (!prefix) return (item.boost ?? 0) + (item.label.length <= 16 ? 2 : 0);
	const exactPrefix = item.name.startsWith(prefix) ? 24 : 0;
	const ciPrefix = item.name.toLowerCase().startsWith(prefix.toLowerCase()) ? 14 : 0;
	const exactMatch = item.name === prefix ? 12 : 0;
	const base = item.boost ?? 0;
	return base + exactPrefix + ciPrefix + exactMatch + (item.name.length <= prefix.length + 6 ? 4 : 0);
}

/** 去重后入候选池：同一名称只留最先出现（即来源权重最高）的一条 */
function push(list: Candidate[], seen: Set<string>, item: Candidate): void {
	if (seen.has(item.label)) return;
	seen.add(item.label);
	list.push(item);
}

/** 解析光标：行列均为 1 起，越界自动夹到文本范围 */
function resolveCaret(normalized: string, line?: number, column?: number): number {
	const targetLine = Math.max(1, Math.floor(line ?? 1));
	const targetColumn = Math.max(1, Math.floor(column ?? 1));
	let start = 0;
	let current = 1;
	while (current < targetLine && start < normalized.length) {
		const next = normalized.indexOf("\n", start);
		if (next < 0) break;
		start = next + 1;
		current += 1;
	}
	const offset = start + Math.min(targetColumn - 1, 4096);
	return Math.min(offset, normalized.length);
}

/** 候选转对外契约：去掉内部打分字段 */
function toItem(item: Candidate): CompletionItem {
	return {
		label: item.label,
		insertText: item.insertText,
		kind: item.kind,
		detail: item.detail,
		documentation: item.documentation,
	};
}

/** 路径缩短：只显示末两级，避免详情过长挤坏弹出层 */
function shortPath(key: string): string {
	const parts = key.split("/");
	return parts.length <= 2 ? key : parts.slice(-2).join("/");
}
