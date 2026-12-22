/**
 * office-read.ts — Read 的结构化文档解析（软依赖）与 AST 行渲染（工具私有）。
 *
 * 解析后端：officeParser（MIT，https://github.com/harshankur/officeParser，v8.9.1 实测），
 * 以动态 import 软依赖方式加载：officeparser 包体积与传递依赖（pdfjs-dist 等）
 * 不vendoring进本仓库；未安装时本模块抛出 OfficeParserMissingError（含安装指引），
 * 纯文本/图片读取路径不受影响。拒绝以自研半吊子解析器静默降级。
 *
 * AST 渲染（本模块职责）：把 officeParser 的 OfficeContentNode[] 渲染为
 * 保持结构的行序列（章节、表格、sheet/slide/page 分隔），供 streaming.ts
 * 的同一分页逻辑切分；不压平为单行巨串。
 */

export class OfficeParserMissingError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "OfficeParserMissingError";
	}
}

/** 渲染行数保险上限（节点规模已由 officeParser 的 maxTableCells 等限制，此为二次防护） */
export const MAX_RENDER_LINES = 2_000_000;
/** 警告收集上限（附加在结果 meta 中，总长再截断） */
const MAX_WARNINGS = 20;

export interface OfficeParseOutcome {
	/** 渲染行（结构行序列） */
	lines: string[];
	/** 实际解析类型（docx/xlsx/pptx/pdf/...） */
	officeType: string;
	title?: string;
	author?: string;
	warnings: string[];
}

interface ParserModuleLike {
	OfficeParser: {
		parseOffice: (input: unknown, config?: unknown) => Promise<unknown>;
	};
}

interface AstLike {
	type?: string;
	metadata?: { title?: string; author?: string; lastModifiedBy?: string };
	content?: unknown[];
}

async function loadParser(loader?: () => Promise<unknown>): Promise<ParserModuleLike> {
	let mod: unknown;
	try {
		mod = loader ? await loader() : await import("officeparser");
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		throw new OfficeParserMissingError(
			`无法加载可选依赖 officeparser（结构化文档解析器未安装或不可用）：${detail}。` +
				`纯文本与图片读取不受影响；如需读取 Office/PDF 文件，请在 myProject 根目录执行 npm install officeparser`,
		);
	}
	const parser = (mod as ParserModuleLike)?.OfficeParser?.parseOffice;
	if (typeof parser !== "function") {
		throw new OfficeParserMissingError(
			"officeparser 模块缺少 OfficeParser.parseOffice 导出，依赖版本不兼容；请确认已安装 officeparser ^8",
		);
	}
	return mod as ParserModuleLike;
}

/**
 * 解析结构化文档 buffer 为行序列。
 * @param buf 文件全量字节（officeParser 需要完整 buffer 定位部件）
 * @param opts.loader 测试/嵌入注入的解析器加载器
 * @param opts.fileLabel 错误讯息中的文件标识（副档名提示）
 */
export async function parseOfficeBuffer(
	buf: Buffer,
	opts: { loader?: () => Promise<unknown>; fileLabel?: string } = {},
): Promise<OfficeParseOutcome> {
	const mod = await loadParser(opts.loader);
	const warnings: string[] = [];
	const config = {
		// 本工具只要正文行：不提取附件（省内存）、不做 OCR、不抓远程资源（离线安全）
		extractAttachments: false,
		allowRemoteAssets: false,
		// 页眉页脚与母片非正文，排除以免污染行流
		ignoreHeadersAndFooters: true,
		ignoreSlideMasters: true,
		// 资源限制显式化（上游默认值，写明以便审计）：防 zip 炸弹与超大文档
		decompressionLimits: {
			maxUncompressedBytes: 256 * 1024 * 1024,
			maxZipEntries: 10000,
			maxXmlElements: 2000000,
			maxTableCells: 1000000,
		},
		onWarning: (issue: unknown) => {
			if (warnings.length >= MAX_WARNINGS) return;
			const code = (issue as { code?: string })?.code ?? "WARNING";
			const message = (issue as { message?: string })?.message ?? String(issue);
			warnings.push(`[${code}] ${message}`);
		},
	};

	let ast: AstLike;
	try {
		ast = (await mod.OfficeParser.parseOffice(buf, config)) as AstLike;
	} catch (error) {
		if (error instanceof OfficeParserMissingError) throw error;
		const raw = error instanceof Error ? error.message : String(error);
		const code = (error as { code?: string })?.code;
		const label = opts.fileLabel ? `${opts.fileLabel} ` : "";
		throw new Error(`Office 文件解析失败：${label}${code ? `[${code}] ` : ""}${raw}`);
	}

	const lines = renderOfficeLines(Array.isArray(ast.content) ? ast.content : []);
	return {
		lines,
		officeType: typeof ast.type === "string" && ast.type ? ast.type : "office",
		title: nonempty(ast.metadata?.title),
		author: nonempty(ast.metadata?.author),
		warnings,
	};
}

function nonempty(v: unknown): string | undefined {
	return typeof v === "string" && v.trim() ? v : undefined;
}

/** 节点文字：优先节点自身 text，否则子节点文字递归拼接（容器用空格分隔段） */
function nodeText(node: Record<string, unknown>): string {
	if (typeof node.text === "string" && node.text) return node.text;
	const children = Array.isArray(node.children) ? (node.children as Record<string, unknown>[]) : [];
	const parts: string[] = [];
	for (const child of children) {
		const t = nodeText(child);
		if (t) parts.push(t);
	}
	return parts.join(" ");
}

/** 单元格文字：自身 text 优先，否则子段落以空格合并为一行内文字 */
function cellText(cell: Record<string, unknown>): string {
	if (typeof cell.text === "string" && cell.text.trim()) return cell.text.replace(/\r\n|\r|\n/g, " ");
	return nodeText(cell).replace(/\r\n|\r|\n/g, " ");
}

function splitTextLines(text: string): string[] {
	return text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

/**
 * 把 officeParser AST 渲染成保持结构的行序列。
 * 规则（见 COMPLIANCE.md 的映射表）：heading 加 # 前缀；table 逐行 \t 连接 cell；
 * sheet/slide/page 出结构分隔行；纯装饰节点（drawing/image/chart/embed/break/
 * slideMaster/header/footer）不占行；未知类型有文字则成行、无文字则递归子节点，
 * 保证静默丢字不发生。
 */
export function renderOfficeLines(content: readonly unknown[]): string[] {
	const lines: string[] = [];
	const push = (line: string): void => {
		if (lines.length >= MAX_RENDER_LINES) {
			throw new Error(`文档渲染行数超过上限（${MAX_RENDER_LINES} 行），请缩小文件后重试`);
		}
		lines.push(line);
	};
	const pushText = (text: string, firstLinePrefix = ""): void => {
		const parts = splitTextLines(text);
		for (let i = 0; i < parts.length; i++) {
			push(i === 0 && firstLinePrefix ? firstLinePrefix + parts[i] : parts[i]);
		}
	};
	const pushRow = (row: Record<string, unknown>): void => {
		const children = Array.isArray(row.children) ? (row.children as Record<string, unknown>[]) : [];
		const cells = children.filter((c) => c.type === "cell");
		if (cells.length === 0) {
			const t = nodeText(row);
			if (t) pushText(t);
			else push("");
			return;
		}
		push(cells.map((c) => cellText(c)).join("\t"));
	};
	const pushNotes = (node: Record<string, unknown>): void => {
		for (const key of ["notes", "comments"] as const) {
			const arr = Array.isArray(node[key]) ? (node[key] as Record<string, unknown>[]) : [];
			for (const item of arr) {
				const t = nodeText(item);
				if (t) pushText(t, key === "notes" ? "註：" : "批註：");
			}
		}
	};

	const SKIP = new Set(["drawing", "image", "chart", "embed", "break", "slideMaster", "header", "footer"]);
	const walk = (nodes: readonly Record<string, unknown>[]): void => {
		for (const node of nodes) {
			const type = typeof node.type === "string" ? node.type : "";
			const meta = (node.metadata ?? {}) as Record<string, unknown>;
			switch (type) {
				case "heading": {
					const level = typeof meta.level === "number" && meta.level >= 1 ? Math.min(meta.level, 6) : 1;
					pushText(nodeText(node), "#".repeat(level) + " ");
					pushNotes(node);
					break;
				}
				case "paragraph":
				case "text":
				case "code":
				case "note":
				case "comment":
				case "definitionTerm":
				case "definitionDescription":
				case "admonition":
				case "summary":
				case "disclosure": {
					pushText(nodeText(node));
					pushNotes(node);
					break;
				}
				case "list": {
					// officeParser 的一个 list 节点即一个列表项（textRuns 在 node.text 中已串接）
					const text = nodeText(node);
					if (text) {
						const ordered = meta.listType === "ordered";
						const idx = typeof meta.itemIndex === "number" ? meta.itemIndex + 1 : undefined;
						const indentLevel = typeof meta.indentation === "number" && meta.indentation > 0 ? Math.min(meta.indentation, 4) : 0;
						const prefix = "  ".repeat(indentLevel) + (ordered ? `${idx ?? ""}. ` : "- ");
						pushText(text, prefix);
						pushNotes(node);
					}
					// 嵌套子列表项递归
					const children = Array.isArray(node.children) ? (node.children as Record<string, unknown>[]) : [];
					for (const child of children) {
						if (child.type === "list") walk([child]);
					}
					break;
				}
				case "table": {
					const children = Array.isArray(node.children) ? (node.children as Record<string, unknown>[]) : [];
					for (const child of children) {
						if (child.type === "row") pushRow(child);
						else walk([child]);
					}
					break;
				}
				case "row":
					pushRow(node);
					break;
				case "sheet": {
					const name = typeof meta.sheetName === "string" && meta.sheetName ? meta.sheetName : "未命名工作表";
					push(`## 工作表「${name}」`);
					walk(Array.isArray(node.children) ? (node.children as Record<string, unknown>[]) : []);
					break;
				}
				case "slide": {
					const num = typeof meta.slideNumber === "number" ? meta.slideNumber : lines.filter((l) => l.startsWith("## 投影片")).length + 1;
					push(`## 投影片 ${num}${meta.hidden === true ? "（隱藏）" : ""}`);
					walk(Array.isArray(node.children) ? (node.children as Record<string, unknown>[]) : []);
					break;
				}
				case "page": {
					const num = typeof meta.pageNumber === "number" ? meta.pageNumber : 0;
					push(num > 0 ? `## 第 ${num} 頁` : "## 第 — 頁");
					walk(Array.isArray(node.children) ? (node.children as Record<string, unknown>[]) : []);
					break;
				}
				default: {
					if (SKIP.has(type)) break;
					const t = nodeText(node);
					if (t) {
						pushText(t);
					} else if (Array.isArray(node.children)) {
						walk(node.children as Record<string, unknown>[]);
					}
					break;
				}
			}
		}
	};

	walk(content as Record<string, unknown>[]);
	return lines;
}
