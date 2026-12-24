/**
 * extract.ts — PFetch 提取层（正文提取 + HTML→Markdown）。
 *
 * 路径：优先 @mozilla/readability（克隆文档上运行，原页面不被改动）；
 * 结果为空/过短时回退 DOM 文本抽取（块级元素文本行）；选定内容经
 * turndown 转 Markdown（保留标题层级、链接、图片 alt）。
 *
 * 诚实性：每次结果附 source/confidence/reason，Agent 可据此知道正文
 * 是算法提取还是粗糙回退、是否低置信。依赖不可用不抛错：readability 不可用
 * 走回退并标注原因；turndown 不可用时 markdown 退化为纯文本（markdownAvailable=false）。
 */

import { loadJsdom, loadReadability, loadTurndown } from "./deps.ts";
import { PFetchError, type ExtractConfidence, type ExtractResult } from "../abc.ts";

/** 依赖注入钩子（测试用） */
export interface ExtractHooks {
	loadJsdomImpl?: () => Promise<Record<string, unknown>>;
	loadReadabilityImpl?: () => Promise<Record<string, any>>;
	loadTurndownImpl?: () => Promise<unknown>;
}

export interface ExtractOptions {
	/** Markdown/文本最大字符数，默认 20000 */
	maxChars?: number;
	/** Readability 结果视为无正文的长度下限（字符），默认 300 */
	minTextLength?: number;
	/** 是否优先 Readability，默认 true */
	preferReadability?: boolean;
}

type ElementLike = {
	nodeType: number;
	tagName?: string;
	textContent?: string | null;
	ownerDocument?: { defaultView?: unknown } | null;
	childNodes?: ArrayLike<ElementLike>;
	outerHTML?: string;
	children?: ArrayLike<ElementLike>;
};
type DocumentLike = {
	title?: string;
	body?: ElementLike | null;
	documentElement?: ElementLike;
	cloneNode?: (deep: boolean) => unknown;
};

const BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "TD", "BLOCKQUOTE", "PRE", "FIGCAPTION"]);
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);

function cleanText(s: string): string {
	return s.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function truncate(s: string, n: number): { text: string; truncated: boolean } {
	return s.length > n ? { text: s.slice(0, n), truncated: true } : { text: s, truncated: false };
}

function confidenceFor(source: ExtractResult["source"], length: number, minTextLength: number): { level: ExtractConfidence; reason: string } {
	if (source === "readability" && length >= 1000) return { level: "high", reason: `Readability 命中，正文 ${length} 字符` };
	if (source === "readability") return { level: "medium", reason: `Readability 命中但正文偏短（${length} 字符）` };
	if (length >= 300) return { level: "medium", reason: `DOM 文本回退（未经正文算法确认），文本 ${length} 字符` };
	void minTextLength;
	return { level: "low", reason: `未提取到可信正文，文本仅 ${length} 字符` };
}

function isVisuallyHidden(el: ElementLike): boolean {
	const view = (el.ownerDocument?.defaultView ?? null) as {
		getComputedStyle?: (e: unknown) => { display?: string; visibility?: string };
	} | null;
	if (!view?.getComputedStyle) return false;
	try {
		const cs = view.getComputedStyle(el);
		return cs.display === "none" || cs.visibility === "hidden";
	} catch {
		return false;
	}
}

/** DOM 文本回退：抽取可见块级元素的纯文本（保标题层级标记）与对应 HTML 拼接 */
function domFallback(doc: DocumentLike): { title: string; text: string; html: string } {
	const blocks: { tag: string; text: string; html: string }[] = [];
	const walk = (el: ElementLike): void => {
		if (el.nodeType !== 1) return;
		const tag = (el.tagName ?? "").toUpperCase();
		if (SKIP_TAGS.has(tag) || isVisuallyHidden(el)) return;
		if (BLOCK_TAGS.has(tag)) {
			const text = cleanText(el.textContent ?? "");
			if (text) blocks.push({ tag, text, html: el.outerHTML ?? "" });
			return;
		}
		for (const child of Array.from(el.childNodes ?? [])) walk(child);
	};
	if (doc.body) walk(doc.body);
	const title = doc.title?.trim() || blocks.find((b) => b.tag === "H1")?.text || "";
	const text = blocks
		.map((b) => (/^H[1-6]$/.test(b.tag) ? `${"#".repeat(Number(b.tag[1]))} ${b.text}` : b.text))
		.join("\n\n");
	const html = blocks.map((b) => b.html).join("\n");
	return { title, text, html };
}

async function toMarkdown(input: string, hooks: ExtractHooks): Promise<{ md: string; available: boolean }> {
	try {
		const TurndownCtor = (hooks.loadTurndownImpl ? await hooks.loadTurndownImpl() : await loadTurndown()) as new (
			opts?: Record<string, unknown>,
		) => { turndown: (html: string) => string };
		const td = new TurndownCtor({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
		return { md: td.turndown(input), available: true };
	} catch {
		return { md: "", available: false };
	}
}

/**
 * 从已渲染页面文档中提取正文（不发起网络请求）。
 * Readability 在克隆文档上运行，故本调用不改变传入 document。
 */
export async function extractFromDocument(
	doc: DocumentLike,
	url: string,
	options: ExtractOptions = {},
	hooks: ExtractHooks = {},
): Promise<ExtractResult> {
	const maxChars = options.maxChars ?? 20_000;
	const minTextLength = options.minTextLength ?? 300;
	const preferReadability = options.preferReadability ?? true;

	let source: ExtractResult["source"] = "dom-fallback";
	let title = doc.title?.trim() ?? "";
	let html = "";
	let text = "";
	let fallbackReason = "";

	if (preferReadability) {
		try {
			const mod = (hooks.loadReadabilityImpl ? await hooks.loadReadabilityImpl() : (await loadReadability())) as Record<string, any>;
			const ReadabilityCtor = mod.Readability ?? mod.default?.Readability;
			if (typeof ReadabilityCtor !== "function") throw new Error("@mozilla/readability 缺少 Readability 导出");
			const cloned = (doc.cloneNode ? doc.cloneNode(true) : doc) as DocumentLike;
			const result = new ReadabilityCtor(cloned, { charThreshold: minTextLength }).parse();
			if (result && typeof result.textContent === "string" && cleanText(result.textContent).length >= minTextLength) {
				source = "readability";
				title = (result.title ?? title).trim();
				html = result.content ?? "";
				text = cleanText(result.textContent);
			} else {
				fallbackReason = "Readability 未产出达标正文";
			}
		} catch (error) {
			fallbackReason = `Readability 不可用（${error instanceof Error ? error.message.slice(0, 80) : String(error)}）`;
		}
	}

	if (source === "dom-fallback") {
		const fb = domFallback(doc);
		if (!text) {
			text = fb.text;
			html = fb.html;
		}
		if (!title) title = fb.title;
		if (fallbackReason) {
			// 原因并入最终审计 reason（由 confidenceFor 之后覆盖拼接）。
		}
	}

	const conf = confidenceFor(source, text.length, minTextLength);
	const mdSource = html;
	const { md, available } = mdSource ? await toMarkdown(mdSource, hooks) : { md: "", available: true };
	let markdownRaw = available && md ? md : text;
	// Readability 将标题摘至 title 字段、content 不含标题元素；呈现层前置一级标题，
	// 使 Agent 输出自带文章标题（与回退路径保留 H1 标记的行为一致）。
	if (source === "readability" && available && title && !/^\s*#\s/.test(markdownRaw)) {
		markdownRaw = `# ${title}\n\n${markdownRaw}`;
	}
	const { text: markdown, truncated } = truncate(markdownRaw, maxChars);

	return {
		url,
		title,
		source,
		confidence: conf.level,
		reason: fallbackReason && source === "dom-fallback" ? `${fallbackReason}；${conf.reason}` : conf.reason,
		markdown,
		text,
		html,
		chars: markdown.length,
		truncated,
		markdownAvailable: available,
	};
}

/**
 * 从 HTML 字符串直接提取（不经网络层，jsdom 无脚本解析）。
 * 供离线样本与"已获取字节"的场景：调用方负责字节来源的合法性与大小。
 */
export async function extractFromHtml(
	html: string,
	url: string,
	options: ExtractOptions = {},
	hooks: ExtractHooks = {},
): Promise<ExtractResult> {
	const jsdom = (hooks.loadJsdomImpl ? await hooks.loadJsdomImpl() : await loadJsdom()) as Record<string, any>;
	if (typeof jsdom.JSDOM !== "function") {
		throw new PFetchError("missing-dep", "jsdom 缺少 JSDOM 导出，无法离线解析 HTML");
	}
	const dom = new jsdom.JSDOM(html, { url });
	try {
		return await extractFromDocument(dom.window.document, url, options, hooks);
	} finally {
		try {
			dom.window.close();
		} catch {
			/* 忽略 */
		}
	}
}
