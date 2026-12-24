/**
 * search.ts — PFetch 搜索层（多引擎网页检索适配器）。
 *
 * 实现依据：SearXNG 引擎源码研究（AGPL-3.0，仅研读其请求构造/解析逻辑，
 * 本文件为独立 TS 重写，不含任何复制代码）：
 *  - Bing：GET /search?q=&adlt=；响应 #b_results li.b_algo 的 h2/a 与 p；
 *    ck/a 跳转链接经 u 参数（a1+base64url）解码真实地址。无分页（其分页依赖 JS）。
 *  - DuckDuckGo：POST html.duckduckgo.com/html/（首屏 q+b=""，分页需 vqd，故本层只取首屏）；
 *    响应 #links div.web-result，链接为 uddg 参数编码的真实地址；检测到验证页即记引擎失败、不绕过。
 *  - Brave：GET /search?q=&source=web；结果在内嵌 JSON
 *    （kit.start 的 data[1].data.body.response.web.results）。
 *
 * 合并口径：按引擎顺序拼接、URL 规范化去重（同 URL 合并 sources），
 * 保持确定性顺序。全部引擎失败时抛错，绝不臆造结果。
 */

import { httpRequest, httpRequestForm, decodeBodyText } from "./network.ts";
import { loadJsdom } from "./deps.ts";
import { canonicalizeUrl } from "./filter.ts";
import {
	PFetchError,
	type SearchEngineError,
	type SearchOutcome,
	type SearchResultItem,
} from "../abc.ts";

/** 依赖注入钩子（测试用） */
export interface SearchHooks {
	loadUndiciImpl?: () => Promise<Record<string, unknown>>;
	loadJsdomImpl?: () => Promise<Record<string, unknown>>;
	dispatcherOverride?: unknown;
}

export interface SearchOptions {
	/** 引擎子集（默认三引擎按序） */
	engines?: string[];
	/** 每引擎结果上限，默认 10 */
	maxResultsPerEngine?: number;
	/** 区域语言（如 en-US / zh-TW），透传各引擎相应参数 */
	locale?: string;
	/** 测试注入：按引擎 key 覆盖端点根 URL */
	endpoints?: Record<string, string>;
	/** 网络策略子集 */
	allowPrivateHosts?: boolean;
	proxy?: string | false;
	timeoutMs?: number;
	maxBytes?: number;
	signal?: AbortSignal;
	userAgent?: string;
}

interface RawItem {
	title: string;
	url: string;
	snippet: string;
}

interface EngineDef {
	key: string;
	defaultBase: string;
	run: (query: string, opts: Required<Pick<SearchOptions, "maxResultsPerEngine">> & SearchOptions, hooks: SearchHooks) => Promise<RawItem[]>;
}

function cleanText(s: string): string {
	return s.replace(/\s+/g, " ").trim();
}

function localeParts(locale: string | undefined): { lang: string; cc: string } {
	if (!locale) return { lang: "", cc: "" };
	const [lang, cc] = locale.split(/[-_]/);
	return { lang: (lang ?? "").toLowerCase(), cc: (cc ?? "").toLowerCase() };
}

function absoluteHttp(href: string): string {
	if (href.startsWith("//")) return `https:${href}`;
	return href;
}

/** Bing ck/a 跳转解码：u=a1<base64url 无填充> */
function decodeBingCk(href: string): string {
	try {
		const u = new URL(href);
		if (!/(^|\.)bing\.com$/.test(u.hostname) || !u.pathname.startsWith("/ck/a")) return href;
		const val = u.searchParams.get("u") ?? "";
		if (val.startsWith("a1")) {
			const decoded = Buffer.from(val.slice(2), "base64url").toString("utf-8");
			if (decoded.startsWith("http")) return decoded;
		}
	} catch {
		/* 非 URL 原样返回 */
	}
	return href;
}

/** DDG 跳转解码：uddg 参数即真实地址（二次编码） */
function decodeDdgHref(href: string): string {
	const abs = absoluteHttp(href);
	try {
		const u = new URL(abs);
		const uddg = u.searchParams.get("uddg");
		if (uddg) return uddg;
	} catch {
		/* 原样 */
	}
	return abs;
}

async function parseDom(html: string, url: string, hooks: SearchHooks): Promise<unknown> {
	const jsdom = (hooks.loadJsdomImpl ? await hooks.loadJsdomImpl() : await loadJsdom()) as Record<string, any>;
	if (typeof jsdom.JSDOM !== "function") {
		throw new PFetchError("missing-dep", "jsdom 缺少 JSDOM 导出，无法解析搜索引擎响应");
	}
	const dom = new jsdom.JSDOM(html, { url });
	return dom.window.document;
}

async function fetchHtml(
	url: string,
	opts: SearchOptions,
	hooks: SearchHooks,
	form?: Record<string, string>,
): Promise<string> {
	const policy = {
		allowPrivateHosts: opts.allowPrivateHosts ?? false,
		proxy: opts.proxy,
		timeoutMs: opts.timeoutMs ?? 20_000,
		maxBytes: opts.maxBytes ?? 2 * 1024 * 1024,
		signal: opts.signal,
		userAgent: opts.userAgent,
		loadUndiciImpl: hooks.loadUndiciImpl,
		dispatcherOverride: hooks.dispatcherOverride,
	};
	const r = form ? await httpRequestForm(url, form, policy) : await httpRequest(url, policy);
	return decodeBodyText(r.body, r.headers["content-type"]);
}

/* ---------------- Bing ---------------- */

const bingEngine: EngineDef = {
	key: "bing",
	defaultBase: "https://www.bing.com",
	async run(query, opts, hooks) {
		const base = opts.endpoints?.bing ?? this.defaultBase;
		const { lang, cc } = localeParts(opts.locale);
		const params = new URLSearchParams({ q: query, adlt: "moderate" });
		if (lang) params.set("setlang", lang);
		if (cc) params.set("cc", cc);
		const url = `${base}/search?${params.toString()}`;
		const html = await fetchHtml(url, opts, hooks);
		const doc = (await parseDom(html, url, hooks)) as {
			querySelectorAll: (sel: string) => Iterable<{
				querySelector: (sel: string) => { getAttribute: (n: string) => string | null; textContent?: string | null } | null;
				querySelectorAll: (sel: string) => Iterable<{ remove: () => void }>;
				textContent?: string | null;
			}>;
		};
		const items: RawItem[] = [];
		for (const li of doc.querySelectorAll("#b_results li.b_algo, #b_results li[class*='b_algo']")) {
			const a = li.querySelector("h2 a");
			if (!a) continue;
			const hrefRaw = a.getAttribute("href") ?? "";
			const title = cleanText(a.textContent ?? "");
			if (!hrefRaw || !title) continue;
			for (const icon of li.querySelectorAll("span.algoSlug_icon")) icon.remove();
			const p = li.querySelector("p");
			const snippet = cleanText(p?.textContent ?? "");
			items.push({ title, url: decodeBingCk(absoluteHttp(hrefRaw)), snippet });
			if (items.length >= opts.maxResultsPerEngine) break;
		}
		return items;
	},
};

/* ---------------- DuckDuckGo ---------------- */

const ddgEngine: EngineDef = {
	key: "duckduckgo",
	defaultBase: "https://html.duckduckgo.com",
	async run(query, opts, hooks) {
		const base = opts.endpoints?.duckduckgo ?? this.defaultBase;
		const { cc } = localeParts(opts.locale);
		const form: Record<string, string> = { q: query, b: "" };
		if (cc) form.kl = cc;
		const url = `${base}/html/`;
		const html = await fetchHtml(url, opts, hooks, form);
		if (/id=["']anomaly-modal["']|anomaly\.js|captcha/i.test(html.slice(0, 20000)) && !html.includes("web-result")) {
			throw new PFetchError("search", "DuckDuckGo 返回验证页（captcha），按策略不绕过，本引擎无结果");
		}
		const doc = (await parseDom(html, url, hooks)) as {
			querySelectorAll: (sel: string) => Iterable<{
				className?: string;
				querySelector: (sel: string) => { getAttribute: (n: string) => string | null; textContent?: string | null } | null;
				textContent?: string | null;
			}>;
		};
		const items: RawItem[] = [];
		for (const div of doc.querySelectorAll('#links div[class*="web-result"]')) {
			if (String(div.className ?? "").includes("result--ad")) continue;
			const a = div.querySelector("h2 a");
			if (!a) continue;
			const href = a.getAttribute("href") ?? "";
			const title = cleanText(a.textContent ?? "");
			if (!href || !title) continue;
			const snipEl = div.querySelector("a.result__snippet");
			items.push({ title, url: decodeDdgHref(href), snippet: cleanText(snipEl?.textContent ?? "") });
			if (items.length >= opts.maxResultsPerEngine) break;
		}
		return items;
	},
};

/* ---------------- Brave ---------------- */

/** 从内嵌 script（kit.start(app, el, {...})）中括号配平提取首个 JSON 对象 */
function extractKitJson(html: string): unknown {
	const marker = html.indexOf("kit.start(");
	if (marker < 0) return null;
	const start = html.indexOf("{", marker);
	if (start < 0) return null;
	let depth = 0;
	let inStr = false;
	let escaped = false;
	for (let i = start; i < html.length; i++) {
		const ch = html[i] as string;
		if (inStr) {
			if (escaped) escaped = false;
			else if (ch === "\\") escaped = true;
			else if (ch === '"') inStr = false;
		} else if (ch === '"') {
			inStr = true;
		} else if (ch === "{") {
			depth++;
		} else if (ch === "}") {
			depth--;
			if (depth === 0) {
				try {
					return JSON.parse(html.slice(start, i + 1));
				} catch {
					return null;
				}
			}
		}
	}
	return null;
}

interface BraveKitRoot {
	data?: Array<{ data?: { body?: { response?: { web?: { results?: Array<Record<string, unknown>> } } } } }>;
}

const braveEngine: EngineDef = {
	key: "brave",
	defaultBase: "https://search.brave.com",
	async run(query, opts, hooks) {
		const base = opts.endpoints?.brave ?? this.defaultBase;
		const params = new URLSearchParams({ q: query, source: "web" });
		const url = `${base}/search?${params.toString()}`;
		const html = await fetchHtml(url, opts, hooks);
		const data = extractKitJson(html) as BraveKitRoot | null;
		const results = data?.data?.[1]?.data?.body?.response?.web?.results ?? [];
		const items: RawItem[] = [];
		for (const r of results) {
			const title = cleanText(String(r.title ?? ""));
			const link = String(r.url ?? "");
			if (!title || !link) continue;
			items.push({ title, url: link, snippet: cleanText(String(r.description ?? "").replace(/<[^>]*>/g, " ")) });
			if (items.length >= opts.maxResultsPerEngine) break;
		}
		return items;
	},
};

const ENGINES: Record<string, EngineDef> = {
	bing: bingEngine,
	duckduckgo: ddgEngine,
	brave: braveEngine,
};

export const SUPPORTED_ENGINES = Object.keys(ENGINES);

/**
 * 多引擎检索并合并去重。
 *
 * 语义：各引擎并行执行，失败引擎记入 errors（不中断其余引擎）；
 * 全部失败抛 PFetchError("search")；结果按引擎声明顺序拼接，
 * URL 规范化去重后同源条目合并 sources（位置取首次出现）。
 */
export async function searchWeb(
	query: string,
	options: SearchOptions = {},
	hooks: SearchHooks = {},
): Promise<SearchOutcome> {
	const q = query.trim();
	if (!q) throw new PFetchError("invalid-params", "检索词为空");
	const engineKeys = options.engines && options.engines.length > 0 ? options.engines : [...SUPPORTED_ENGINES];
	const unknown = engineKeys.filter((k) => !(k in ENGINES));
	if (unknown.length) {
		throw new PFetchError("invalid-params", `不支持的引擎: ${unknown.join(", ")}（支持: ${SUPPORTED_ENGINES.join(", ")}）`);
	}
	const mergedOpts: Required<Pick<SearchOptions, "maxResultsPerEngine">> & SearchOptions = {
		...options,
		maxResultsPerEngine: Math.max(1, options.maxResultsPerEngine ?? 10),
	};

	const errors: SearchEngineError[] = [];
	const perEngine = new Map<string, RawItem[]>();
	const enginesUsed: string[] = [];

	await Promise.all(
		engineKeys.map(async (key) => {
			const def = ENGINES[key] as EngineDef;
			try {
				const items = await def.run(q, mergedOpts, hooks);
				perEngine.set(key, items);
				enginesUsed.push(key);
			} catch (error) {
				errors.push({
					engine: key,
					kind: error instanceof PFetchError ? error.kind : "unknown",
					message: error instanceof Error ? error.message.slice(0, 200) : String(error),
				});
			}
		}),
	);

	if (enginesUsed.length === 0) {
		const detail = errors.map((e) => `${e.engine}: ${e.message}`).join("；");
		throw new PFetchError("search", `全部搜索引擎均不可用：${detail}`);
	}

	// 确定性合并：引擎声明顺序 → 引擎内顺序；规范化 URL 去重并合并来源。
	const seen = new Map<string, SearchResultItem>();
	const ordered: SearchResultItem[] = [];
	for (const key of engineKeys) {
		for (const item of perEngine.get(key) ?? []) {
			const canon = canonicalizeUrl(item.url);
			if (!canon) continue;
			const existing = seen.get(canon);
			if (existing) {
				if (!existing.sources.includes(key)) existing.sources.push(key);
				continue;
			}
			const created: SearchResultItem = { title: item.title, url: canon, snippet: item.snippet, sources: [key] };
			seen.set(canon, created);
			ordered.push(created);
		}
	}

	return { query: q, results: ordered, enginesUsed, errors };
}
