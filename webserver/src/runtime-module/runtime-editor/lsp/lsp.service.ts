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

/// 与资源管理器一致的不参与目录
const IGNORED_DIRS = new Set([
	"node_modules", ".git", "dist", "build", "coverage", ".cache", ".trae", ".screenshots",
	".mini-pi", ".pi-agent", ".vscode", ".attachments", ".DS_Store", "__pycache__", ".idea", "target",
]);

/// 单文件参与建索引的体积上限与行数上限：巨型产物文件直接跳过
const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILE_LINES = 12_000;

/// 工作区参与建索引的文件数上限：超出后按目录顺序截断，保证首屏响应
const MAX_FILES = 2_000;

/// 目录递归深度上限
const MAX_DEPTH = 12;

/// 索引全量重建的最小间隔（毫秒）：避免每次按键都扫盘
const RESCAN_INTERVAL = 10_000;

/// 单个文件 mtime 校验间隔（毫秒）
const VALIDATE_INTERVAL = 1_000;

/// 返回给前端的补全条数上限
const MAX_ITEMS = 60;

/// 语言关键字表：按扩展名分组，未知扩展名不下发关键字，避免污染
const KEYWORDS: Record<string, string[]> = {
	ts: [
		"abstract", "as", "async", "await", "break", "case", "catch", "class", "const", "constructor",
		"continue", "declare", "default", "delete", "do", "else", "enum", "export", "extends", "false",
		"finally", "for", "from", "function", "get", "if", "implements", "import", "in", "instanceof",
		"interface", "keyof", "let", "namespace", "new", "null", "of", "private", "protected", "public",
		"readonly", "return", "set", "static", "super", "switch", "this", "throw", "true", "try", "type",
		"typeof", "undefined", "var", "void", "while", "yield", "Promise", "Array", "Record", "Map", "Set",
	],
	py: [
		"False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue",
		"def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in",
		"is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
	],
	java: [
		"abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const",
		"continue", "default", "do", "double", "else", "enum", "extends", "final", "finally", "float",
		"for", "if", "implements", "import", "instanceof", "int", "interface", "long", "native", "new",
		"package", "private", "protected", "public", "return", "short", "static", "super", "switch",
		"synchronized", "this", "throw", "throws", "try", "void", "volatile", "while",
	],
	go: [
		"break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for",
		"func", "go", "goto", "if", "import", "interface", "map", "package", "range", "return", "select",
		"struct", "switch", "type", "var", "nil", "true", "false",
	],
	rs: [
		"as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern",
		"false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub",
		"ref", "return", "self", "static", "struct", "super", "trait", "true", "type", "unsafe", "use",
		"where", "while",
	],
	c: [
		"break", "case", "char", "const", "continue", "default", "do", "double", "else", "enum", "extern",
		"float", "for", "goto", "if", "inline", "int", "long", "register", "return", "short", "signed",
		"sizeof", "static", "struct", "switch", "typedef", "union", "unsigned", "void", "volatile", "while",
	],
	css: [
		"align-items", "background", "border", "border-radius", "bottom", "box-shadow", "color", "content",
		"display", "flex", "flex-direction", "font-size", "font-weight", "gap", "grid", "height", "justify-content",
		"left", "line-height", "margin", "opacity", "overflow", "padding", "position", "right", "top",
		"transform", "transition", "width", "z-index",
	],
	html: ["div", "span", "section", "header", "footer", "main", "button", "input", "textarea", "script", "style", "link", "meta"],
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

/// 声明行识别规则：名称捕获组固定为 m[1]
const SYMBOL_RULES: Array<{ re: RegExp; kind: CompletionKind }> = [
	{ re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/, kind: "function" },
	{ re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: "class" },
	{ re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: "interface" },
	{ re: /^\s*(?:export\s+)?(?:type|enum)\s+([A-Za-z_$][\w$]*)/, kind: "interface" },
	{ re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/, kind: "variable" },
	{ re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Z][A-Z0-9_]*)\s*=/, kind: "constant" },
	{ re: /^\s*(?:public\s+|private\s+|protected\s+|static\s+|async\s+|readonly\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::|\{)/, kind: "method" },
	{ re: /^\s*def\s+([A-Za-z_][\w]*)/, kind: "function" },
	{ re: /^\s*class\s+([A-Za-z_][\w]*)/, kind: "class" },
	{ re: /^\s*(?:public|private|protected)?\s*(?:static\s+)?(?:final\s+)?[\w<>[\]]+\s+([A-Za-z_][\w]*)\s*\([^)]*\)\s*\{/, kind: "method" },
	{ re: /^\s*(?:func|fn)\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)/, kind: "function" },
	{ re: /^\s*(?:struct|trait|enum|impl|type)\s+([A-Za-z_][\w]*)/, kind: "class" },
	{ re: /^\s*#define\s+([A-Za-z_][\w]*)/, kind: "constant" },
	{ re: /^\s*(?:export\s+)?(?:const\s+)?([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s*)?\(?[^=]*=>/, kind: "function" },
];

/// 通用标识符：长度 ≥ 3 才进词表，避免 i/cb 这类噪音
const WORD_RE = /[A-Za-z_$][A-Za-z0-9_$]{2,}/g;

/// 光标前缀：允许 $ _ @ 起始，中文标识符不参与补全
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
	/** 命中来源：文档 > 词表 > 工作区 > 关键字 */
	source: "doc" | "word" | "workspace" | "keyword";
	/** 原始名称，用于打分 */
	name: string;
}

/**
 * 轻量 LSP 服务：
 * - 扫描工作区建立「符号 + 词表」索引，按 mtime 增量刷新
 * - 补全时融合「当前文档符号 → 工作区声明符号 → 文档词表 → 语言关键字」
 * - 纯内存 + 文件系统读取，不依赖任何语言服务器进程，启动零成本、不会挂死
 */
@Injectable()
export class LspService implements OnModuleDestroy {
	private readonly logger = new Logger("LSP");
	private readonly root = path.resolve(appConfig().workspaceRoot);
	private files = new Map<string, FileIndex>();
	private scanning: Promise<void> | null = null;
	private lastScanAt = 0;
	private lastValidateAt = 0;
	private timer: NodeJS.Timeout | null = null;

	constructor() {
		void this.ensureIndex();
		// 后台低频刷新：AI 改文件与外部编辑都能在 15s 内被索引到
		this.timer = setInterval(() => {
			void this.ensureIndex(true);
		}, 15_000);
		this.timer.unref();
	}

	onModuleDestroy(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	/** 索引规模：健康检查与冒烟测试读 */
	stats(): { files: number; symbols: number } {
		let symbols = 0;
		for (const file of this.files.values()) symbols += file.symbols.length;
		return { files: this.files.size, symbols };
	}

	/**
	 * 计算补全：解析光标前缀后融合多来源候选并排序
	 * @param req 当前缓冲与光标位置
	 * @returns 补全项与前缀
	 */
	async complete(req: CompleteRequest): Promise<CompleteResponse> {
		await this.ensureIndex();
		const key = this.toKey(req.path);
		const ext = this.extOf(key);

		const content = typeof req.content === "string" ? req.content : await this.readDisk(key);
		const caret = resolveCaret(content, req.line, req.column);
		const lineStart = content.lastIndexOf("\n", Math.max(0, caret - 1)) + 1;
		const before = content.slice(lineStart, caret);
		const prefix = (PREFIX_RE.exec(before)?.[1] ?? "").replace(/^@/, "");
		const memberAccess = /[.)\]]\s*$/.test(before.slice(0, before.length - prefix.length));

		const candidates: Candidate[] = [];
		const seen = new Set<string>();

		// 1) 当前文档符号：正在写的文件命中率最高
		const current = this.files.get(key);
		const liveSymbols = current ? current.symbols : extractSymbols(content);
		for (const symbol of liveSymbols) {
			if (!accept(symbol.name, prefix)) continue;
			push(candidates, seen, {
				label: symbol.name,
				kind: symbol.kind,
				detail: `当前文件:${symbol.line}`,
				documentation: symbol.text.slice(0, 160),
				source: "doc",
				name: symbol.name,
				boost: 45,
			});
		}

		// 2) 文档词表：兜住「先写变量后写名字」的局部补全
		if (prefix.length >= 2) {
			for (const word of current?.words ?? extractWords(content)) {
				if (!accept(word, prefix) || isReserved(word)) continue;
				push(candidates, seen, {
					label: word,
					kind: "variable",
					detail: "当前文件",
					source: "word",
					name: word,
					boost: 15,
				});
			}
		}

		// 3) 工作区符号：跨文件函数 / 类 / 常量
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
						boost: 28,
					});
				}
			}
		}

		// 4) 语言关键字：成员访问（foo.）下不发关键字，避免噪音
		if (!memberAccess) {
			const group = KEYWORD_ALIAS[ext] ?? ext;
			for (const keyword of KEYWORDS[group] ?? []) {
				if (!accept(keyword, prefix)) continue;
				push(candidates, seen, {
					label: keyword,
					kind: "keyword",
					detail: "关键字",
					source: "keyword",
					name: keyword,
					boost: 0,
				});
			}
		}

		const items = candidates
			.sort((a, b) => score(b, prefix) - score(a, prefix) || a.label.length - b.label.length || a.label.localeCompare(b.label))
			.slice(0, MAX_ITEMS)
			.map(toItem);

		return { items, prefix, stats: this.stats() };
	}

	/** 确保索引可用：并发请求只扫一次 */
	private async ensureIndex(force = false): Promise<void> {
		if (this.scanning) return this.scanning;
		if (!force && this.files.size && Date.now() - this.lastScanAt < RESCAN_INTERVAL) {
			await this.validate();
			return;
		}
		this.scanning = this.scan().finally(() => {
			this.scanning = null;
		});
		return this.scanning;
	}

	/** 全量扫描工作区：按体积 / 数量 / 深度三重上限截断 */
	private async scan(): Promise<void> {
		const next = new Map<string, FileIndex>();
		let count = 0;
		const walk = async (dir: string, depth: number): Promise<void> => {
			if (depth > MAX_DEPTH) return;
			let entries: Dirent[];
			try {
				entries = await fs.readdir(dir, { withFileTypes: true });
			} catch {
				return;
			}
			for (const entry of entries) {
				if (count >= MAX_FILES) return;
				if (entry.name.startsWith(".") && entry.name !== ".env") continue;
				if (IGNORED_DIRS.has(entry.name)) continue;
				const abs = path.join(dir, entry.name);
				if (entry.isSymbolicLink()) continue;
				if (entry.isDirectory()) {
					await walk(abs, depth + 1);
					continue;
				}
				if (!entry.isFile()) continue;
				const ext = this.extOf(entry.name);
				if (!INDEX_EXTENSIONS.has(ext)) continue;
				const indexed = await this.indexFile(abs);
				if (!indexed) continue;
				next.set(indexed.key, indexed);
				count += 1;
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
		// 保留已打开但被数量上限截断的文件：保证当前文档永远有符号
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
			const text = await fs.readFile(abs, "utf8");
			if (text.includes("\u0000")) return null;
			const entry = buildFileIndex(this.toKey(abs), stat.mtimeMs, stat.size, text);
			if (!entry) return null;
			return entry;
		} catch {
			return null;
		}
	}

	/** 轻量校验：重新 stat 当前文件，变化则重建该条索引 */
	private async validate(): Promise<void> {
		if (Date.now() - this.lastValidateAt < VALIDATE_INTERVAL) return;
		this.lastValidateAt = Date.now();
		for (const [key, file] of this.files) {
			const abs = this.toAbs(key);
			try {
				const stat = await fs.stat(abs);
				if (stat.mtimeMs === file.mtimeMs && stat.size === file.size) continue;
				const fresh = await this.indexFile(abs);
				if (fresh) this.files.set(key, fresh);
				else this.files.delete(key);
			} catch {
				this.files.delete(key);
			}
		}
	}

	/** 读磁盘内容：读不到返回空串，保证补全接口不因单个文件失败 */
	private async readDisk(key: string): Promise<string> {
		if (!key) return "";
		try {
			const stat = await fs.stat(this.toAbs(key));
			if (stat.size > MAX_FILE_BYTES) return "";
			return await fs.readFile(this.toAbs(key), "utf8");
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

/** 建单文件索引：声明符号 + 词表 */
function buildFileIndex(key: string, mtimeMs: number, size: number, text: string): FileIndex | null {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	if (lines.length > MAX_FILE_LINES) return null;
	return { key, mtimeMs, size, symbols: extractSymbols(text, lines), words: extractWords(text) };
}

/** 从文本提取声明符号：先按规则取声明，再补一条「对象方法」兜底 */
function extractSymbols(text: string, lines?: string[]): FileIndex["symbols"] {
	const source = lines ?? text.replace(/\r\n?/g, "\n").split("\n");
	const symbols: FileIndex["symbols"] = [];
	const seen = new Set<string>();
	for (let i = 0; i < source.length; i += 1) {
		const line = source[i] ?? "";
		if (line.length > 300) continue;
		for (const rule of SYMBOL_RULES) {
			const match = rule.re.exec(line);
			const name = match?.[1];
			if (!name || seen.has(name)) continue;
			seen.add(name);
			symbols.push({ name, kind: rule.kind, line: i + 1, text: line.trim() });
			break;
		}
	}
	return symbols;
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
	const lower = word.toLowerCase();
	return ["const", "let", "var", "function", "return", "true", "false", "null", "undefined", "import", "export", "class", "this"].includes(lower);
}

/** 前缀匹配：不区分大小写的前缀优先，短前缀下不做中缀扩散 */
function accept(name: string, prefix: string): boolean {
	if (!prefix) return name.length > 0;
	if (name.length < prefix.length) return false;
	return name.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase();
}

/** 打分：大小写一致、前缀命中、来源权重、短名优先 */
function score(item: Candidate, prefix: string): number {
	const exactCase = item.name.startsWith(prefix) ? 6 : 0;
	const base = item.boost ?? 0;
	return base + exactCase + (item.name.length <= prefix.length + 6 ? 4 : 0);
}

/** 去重后入候选池：同一名称只留最先出现（即来源权重最高）的一条 */
function push(list: Candidate[], seen: Set<string>, item: Candidate): void {
	if (seen.has(item.label)) return;
	seen.add(item.label);
	list.push(item);
}

/** 解析光标：行列均为 1 起，越界自动夹到文本范围 */
function resolveCaret(text: string, line?: number, column?: number): number {
	const normalized = text.replace(/\r\n?/g, "\n");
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
	// CodeMirror 的 line/column 是 0 起；Nest 侧统一按 1 起换算，前端负责加一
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
