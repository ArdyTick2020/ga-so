/**
 * browser.ts — PFetch 浏览器层（jsdom DOM 渲染核心）。
 *
 * 能力边界（经探针实测，见 RESEARCH.md 阶段四）：
 *  - 主文档先经网络层（含 SSRF/重定向/大小上限）取字节，再以最终 URL 构建 jsdom；
 *  - 子资源（script/style/img/iframe 文档）经 jsdom 31 的 requestInterceptor
 *    统一回网络层，受单资源/总数量上限约束，协议与私网目标在每次加载时复检；
 *  - 页面脚本真实执行（内联+外链、定时器），但页内 fetch 不可用、
 *    location 跳转未实现、srcdoc iframe 内容为空——均为已记录缺口；
 *  - 本层产出的是 DOM 与结构统计，不是真实浏览器渲染/布局/Accessibility Tree。
 *
 * 生命周期：loadPage 返回 BrowserPage，调用方必须在完成后 close()（停止定时器、
 * 释放资源）；根工具在 finally 中保证关闭。重复 close 幂等。
 */

import {
	assertUrlAllowed,
	decodeBodyText,
	httpRequest,
} from "./network.ts";
import { loadJsdom } from "./deps.ts";
import {
	PFetchError,
	type BrowserPolicy,
	type NetworkResult,
	type PageStats,
} from "../abc.ts";

/** 依赖注入钩子（测试定位本地安装包；产品路径默认软加载） */
export interface BrowserHooks {
	loadUndiciImpl?: () => Promise<Record<string, unknown>>;
	loadJsdomImpl?: () => Promise<Record<string, unknown>>;
	dispatcherOverride?: unknown;
}

type DomWindow = {
	document: DomDocument;
	close: () => void;
	addEventListener: (type: string, cb: () => void) => void;
};
type DomDocument = {
	title: string;
	cookie: string;
	documentElement: { outerHTML: string };
	querySelectorAll: (sel: string) => { length: number };
};
type JsdomModule = Record<string, any>;

const DEFAULTS = {
	maxSubresourceBytes: 2 * 1024 * 1024,
	maxSubresources: 50,
	settleMs: 250,
} as const;

/** 已加载页面句柄：持有窗口资源，必须 close() */
export class BrowserPage {
	readonly finalUrl: string;
	readonly status: number;
	readonly title: string;
	readonly stats: PageStats;
	readonly cookies: string;
	readonly network: NetworkResult;
	readonly #window: DomWindow;
	#closed = false;

	constructor(args: {
		window: DomWindow;
		finalUrl: string;
		network: NetworkResult;
		stats: PageStats;
	}) {
		this.#window = args.window;
		this.finalUrl = args.finalUrl;
		this.network = args.network;
		this.status = args.network.status;
		this.stats = args.stats;
		this.title = args.window.document.title ?? "";
		this.cookies = args.window.document.cookie ?? "";
	}

	get document(): DomDocument {
		return this.#window.document;
	}

	/** 序列化当前 DOM（含脚本执行后的状态） */
	serialize(): string {
		const doc = this.#window.document as DomDocument & { doctype?: { name: string } | null };
		const doctype = doc.doctype ? `<!DOCTYPE html>\n` : "";
		return doctype + doc.documentElement.outerHTML;
	}

	/** 关闭窗口（停定时器、释放资源）；幂等 */
	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		try {
			this.#window.close();
		} catch {
			/* 已关闭等情形忽略 */
		}
	}
}

/** Content-Type 粗判：文本类放行渲染（提取层另行处理非 HTML） */
export function isProbablyHtml(contentType: string | undefined): boolean {
	if (!contentType) return true;
	const ct = contentType.toLowerCase();
	return (
		ct.includes("text/html") ||
		ct.includes("application/xhtml+xml") ||
		ct.includes("text/plain") ||
		ct.startsWith("text/")
	);
}

function countElements(doc: DomDocument, sel: string): number {
	try {
		return doc.querySelectorAll(sel).length;
	} catch {
		return 0;
	}
}

/** 响应头透传给 jsdom 合成响应（剔除逐跳/长度类头，避免与合成体冲突） */
function synthHeaders(headers: Record<string, string>): Record<string, string> {
	const drop = new Set(["content-length", "transfer-encoding", "connection", "content-encoding"]);
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(headers)) {
		if (!drop.has(k.toLowerCase())) out[k] = v;
	}
	return out;
}

/**
 * 加载页面并完成 DOM 初始化。
 *
 * 流程：URL 策略预检 → 主文档网络请求（重定向/截断/重试全程走网络层）
 * → jsdom 构建（子资源经请求拦截器回网络层）→ 等待 load 事件 → settle 沉降 → 统计。
 */
export async function loadPage(
	urlStr: string,
	policy: BrowserPolicy = {},
	hooks: BrowserHooks = {},
): Promise<BrowserPage> {
	const allowPrivate = policy.allowPrivateHosts ?? false;
	await assertUrlAllowed(urlStr, allowPrivate);

	const runScripts = policy.runScripts ?? true;
	const loadSubresources = policy.loadSubresources ?? true;
	const maxSubresourceBytes = policy.maxSubresourceBytes ?? DEFAULTS.maxSubresourceBytes;
	const maxSubresources = policy.maxSubresources ?? DEFAULTS.maxSubresources;
	const settleMs = Math.min(Math.max(policy.settleMs ?? DEFAULTS.settleMs, 0), 5000);
	const pageTimeoutMs = policy.pageTimeoutMs ?? policy.timeoutMs ?? 30_000;

	const jsdom = (hooks.loadJsdomImpl ? await hooks.loadJsdomImpl() : await loadJsdom()) as JsdomModule;
	if (typeof jsdom.JSDOM !== "function" || typeof jsdom.requestInterceptor !== "function") {
		throw new PFetchError("missing-dep", "jsdom 缺少 JSDOM/requestInterceptor 导出（需要 jsdom >= 31 的请求拦截 API）");
	}

	const counters = { loaded: 0, failed: 0, bytes: 0, scriptErrors: 0 };

	// 主文档经网络层获取（重定向链与最终 URL 可追踪）。
	const main = await httpRequest(urlStr, {
		...policy,
		loadUndiciImpl: hooks.loadUndiciImpl,
		dispatcherOverride: hooks.dispatcherOverride,
		retries: policy.retries ?? 0,
	});
	if (!isProbablyHtml(main.headers["content-type"])) {
		throw new PFetchError(
			"render",
			`非 HTML 内容不可渲染（Content-Type: ${main.headers["content-type"]}），请用 fetch 的 bytes 模式处理`,
		);
	}
	const htmlText = decodeBodyText(main.body, main.headers["content-type"]);

	const deadline = new AbortController();
	const overallTimer = setTimeout(() => deadline.abort(), pageTimeoutMs);
	// 调用方取消与页面截止联合：来源不同、分类不同（aborted vs timeout），以标志区分。
	let externalAborted = false;
	const onExternalAbort = () => {
		externalAborted = true;
		deadline.abort();
	};
	if (policy.signal) {
		if (policy.signal.aborted) {
			externalAborted = true;
			deadline.abort();
		} else {
			policy.signal.addEventListener("abort", onExternalAbort, { once: true });
		}
	}

	/**
	 * 子资源请求拦截器：始终经网络层取回并合成 Response，
	 * 使每个子请求都受 SSRF/协议/大小/超时策略约束（不走 jsdom 全局穿透）。
	 */
	const interceptor = jsdom.requestInterceptor(
		async (request: { url: string; signal?: AbortSignal }) => {
			const total = counters.loaded + counters.failed;
			if (total >= maxSubresources) {
				counters.failed++;
				return new Response(Buffer.alloc(0), { status: 200, headers: { "content-type": "text/plain" } });
			}
			let parsed: URL;
			try {
				parsed = new URL(request.url);
			} catch {
				counters.failed++;
				return new Response("", { status: 404 });
			}
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
				counters.failed++;
				return new Response("", { status: 404 });
			}
			const signal = request.signal && deadline.signal
				? AbortSignal.any([request.signal, deadline.signal])
				: (request.signal ?? deadline.signal);
			try {
				const r = await httpRequest(request.url, {
					allowPrivateHosts: allowPrivate,
					proxy: policy.proxy,
					timeoutMs: pageTimeoutMs,
					maxBytes: maxSubresourceBytes,
					retries: 0,
					userAgent: policy.userAgent,
					signal,
					loadUndiciImpl: hooks.loadUndiciImpl,
					dispatcherOverride: hooks.dispatcherOverride,
				});
				counters.loaded++;
				counters.bytes += r.body.length;
				return new Response(r.body, { status: r.status, headers: synthHeaders(r.headers) });
			} catch {
				counters.failed++;
				if (deadline.signal.aborted) {
					// 页级截止已到：给一个 504 让 load 事件收尾，外层据此判定超时。
					return new Response("", { status: 504 });
				}
				return new Response("", { status: 502 });
			}
		},
	);

	const virtualConsole = typeof jsdom.VirtualConsole === "function" ? new jsdom.VirtualConsole() : null;
	if (virtualConsole && typeof virtualConsole.on === "function") {
		virtualConsole.on("jsdomError", (err: { type?: string }) => {
			// jsdom 31 事件 type 为 kebab 形式：unhandled-exception（脚本未捕获异常）、
			// resource-loading-error、not-implemented 等（经探针实测）。
			if (err?.type === "unhandled-exception") counters.scriptErrors++;
		});
		virtualConsole.on("log", () => {});
		virtualConsole.on("warn", () => {});
		virtualConsole.on("error", () => {});
	}

	let win: DomWindow | undefined;
	try {
		const dom = new jsdom.JSDOM(htmlText, {
			url: main.finalUrl,
			contentType: "text/html",
			runScripts: runScripts ? "dangerously" : undefined,
			resources: loadSubresources ? { interceptors: [interceptor] } : undefined,
			pretendToBeVisual: true,
			virtualConsole: virtualConsole ?? undefined,
		});
		win = dom.window as DomWindow;
		const initialElements = countElements(win.document, "*");

		await new Promise<void>((resolve, reject) => {
			let settled = false;
			const done = () => {
				if (settled || deadline.signal.aborted) return;
				settled = true;
				resolve();
			};
			win!.addEventListener("load", done);
			if ((win!.document as unknown as { readyState?: string }).readyState === "complete") done();
			deadline.signal.addEventListener("abort", () => {
				if (!settled) {
					settled = true;
					reject(
						externalAborted
							? new PFetchError("aborted", "页面加载被调用方取消")
							: new PFetchError("timeout", `页面加载在 ${pageTimeoutMs}ms 内未完成: ${main.finalUrl}`),
					);
				}
			});
			// 保险兜底（极端情况下 load 与 abort 均未触发）。
			setTimeout(() => {
				if (!settled && !deadline.signal.aborted) {
					settled = true;
					reject(new PFetchError("timeout", `页面加载在 ${pageTimeoutMs}ms 内未完成（兜底）: ${main.finalUrl}`));
				}
			}, pageTimeoutMs + 2000).unref?.();
		});
		if (deadline.signal.aborted) {
			throw externalAborted
				? new PFetchError("aborted", "页面加载被调用方取消")
				: new PFetchError("timeout", `页面加载在 ${pageTimeoutMs}ms 内未完成: ${main.finalUrl}`);
		}

		if (settleMs > 0) {
			await new Promise((r) => setTimeout(r, settleMs));
		}
		const finalElements = countElements(win.document, "*");

		const stats: PageStats = {
			elements: finalElements,
			scripts: countElements(win.document, "script"),
			images: countElements(win.document, "img"),
			links: countElements(win.document, "a[href]"),
			forms: countElements(win.document, "form"),
			iframes: countElements(win.document, "iframe"),
			subresourcesLoaded: counters.loaded,
			subresourcesFailed: counters.failed,
			subresourceBytes: counters.bytes,
			scriptErrors: counters.scriptErrors,
			mainStatus: main.status,
			dynamicDom: finalElements !== initialElements,
		};
		return new BrowserPage({ window: win, finalUrl: main.finalUrl, network: main, stats });
	} catch (error) {
		try {
			win?.close();
		} catch {
			/* 忽略 */
		}
		if (error instanceof PFetchError) throw error;
		throw new PFetchError(
			"render",
			`页面渲染失败: ${main.finalUrl}（${error instanceof Error ? error.message.slice(0, 200) : String(error)}）`,
		);
	} finally {
		clearTimeout(overallTimer);
		policy.signal?.removeEventListener("abort", onExternalAbort);
	}
}
