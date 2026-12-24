/**
 * network.ts — PFetch 网络请求领域（阶段二/三：HTTP/HTTPS、重定向、超时、
 * 取消、流式限长、编码、选择性重试、并发限制、代理、SSRF 防护）。
 *
 * 实现依据（源码研究见 ../RESEARCH.md）：
 *   - Node 内置 fetch（undici 6.24.1）无法注入逐请求 dispatcher，
 *     故软加载独立 undici 8.14.1（零依赖纯 JS）：fetch 的 dispatcher 选项
 *     承载 Agent 连接池 / ProxyAgent(CONNECT+SOCKS5) / EnvHttpProxyAgent，
 *     均为 undici 同一实现（lib/dispatcher/*）。
 *   - 选择性重试策略：仅 GET/HEAD；仅网络故障码与 429/502/503/504；
 *     4xx、超时、阻断、取消不重试（与 foundation/retry.ts 的
 *     「不可重试直接抛」分类纪律对齐，最终尝试数由总截止约束）。
 *   - SSRF：协议白名单 + 每次跳转前重新解析校验（无客户端 IP 透传，
 *     DNS 重绑定 TOCTOU 残余风险见 RESEARCH.md 差距分析）。
 *
 * 代理凭据绝不出现在错误信息中：凡涉代理只输出协议与主机（已脱敏）。
 */

import * as dns from "node:dns/promises";
import * as net from "node:net";
import { createHash } from "node:crypto";
import { PFetchError, type NetworkPolicy, type NetworkResult } from "../abc.ts";
import { loadUndici } from "./deps.ts";

/** 单请求总超时默认（毫秒）：小于工具外层 60s 预算，留出收尾时间报错 */
export const DEFAULT_TIMEOUT_MS = 30_000;
/** 响应体默认上限（解压缩后字节）：覆盖典型页面 HTML 且有界 */
export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
/** 最大重定向跳数（防循环预算） */
export const DEFAULT_MAX_REDIRECTS = 5;
/** 默认重试次数（不含首次；与 foundation/retry.ts 的 3 次尝试纪律对齐） */
export const DEFAULT_RETRIES = 2;
/** 默认全局并发上限（本机实测 20 并发请求在上限 4 下全部完成，见 tests） */
export const DEFAULT_MAX_CONCURRENT = 4;
export const DEFAULT_USER_AGENT = "PFetch/1.0 (+https://github.com/ArdyTick2020/ga-so; micro-browser)";

/* ---------------- 并发限制器 ---------------- */

/** FIFO 并发限制器：abort 时退出等待队列并抛 aborted */
export class ConcurrencyLimiter {
	private limit: number;
	private active = 0;
	private waiters: Array<{ resolve: () => void; reject: (e: unknown) => void; signal?: AbortSignal; onAbort?: () => void }> = [];

	constructor(limit: number) {
		this.limit = Math.max(1, Math.floor(limit) || 1);
	}

	get activeCount(): number {
		return this.active;
	}

	async acquire(signal?: AbortSignal): Promise<() => void> {
		if (signal?.aborted) throw new PFetchError("aborted", "Operation aborted");
		if (this.active < this.limit) {
			this.active++;
			return () => this.release();
		}
		return new Promise<() => void>((resolve, reject) => {
			const entry: { resolve: () => void; reject: (e: unknown) => void; signal?: AbortSignal; onAbort?: () => void } = {
				resolve: () => resolve(() => this.release()),
				reject,
				signal,
			};
			if (signal) {
				entry.onAbort = () => {
					const i = this.waiters.indexOf(entry);
					if (i >= 0) this.waiters.splice(i, 1);
					reject(new PFetchError("aborted", "Operation aborted"));
				};
				signal.addEventListener("abort", entry.onAbort, { once: true });
			}
			this.waiters.push(entry);
		});
	}

	private release(): void {
		const next = this.waiters.shift();
		if (next) {
			if (next.signal && next.onAbort) next.signal.removeEventListener("abort", next.onAbort);
			next.resolve();
			return;
		}
		this.active = Math.max(0, this.active - 1);
	}
}

const defaultLimiter = new ConcurrencyLimiter(DEFAULT_MAX_CONCURRENT);

/* ---------------- SSRF 地址判定 ---------------- */

function ipv4ToInt(ip: string): number | null {
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
	if (!m) return null;
	const parts = m.slice(1).map(Number);
	if (parts.some((p) => p > 255)) return null;
	return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

const V4_BLOCKED: Array<[number, number]> = [
	[0x00000000, 8], // "this network" 0.0.0.0/8
	[0x0a000000, 8], // 10/8 私有
	[0x64400000, 10], // 100.64/10 CGNAT
	[0x7f000000, 8], // 127/8 回环
	[0xa9fe0000, 16], // 169.254/16 link-local
	[0xac100000, 12], // 172.16/12 私有
	[0xc0000000, 24], // 192.0.0.0/24 IETF 特殊
	[0xc0000200, 24], // 192.0.2/24 TEST-NET-1
	[0xc0a80000, 16], // 192.168/16 私有
	[0xc6120000, 15], // 198.18/15 基准测试
	[0xc6336400, 24], // 198.51.100/24 TEST-NET-2
	[0xcb007100, 24], // 203.0.113/24 TEST-NET-3
	[0xe0000000, 4], // 224/4 多播
	[0xf0000000, 4], // 240/4 保留（含广播）
];

function isBlockedIpv4(ip: string): boolean {
	const v = ipv4ToInt(ip);
	if (v === null) return true;
	for (const [network, bits] of V4_BLOCKED) {
		const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
		if ((v & mask) === (network & mask)) return true;
	}
	return false;
}

/** 展开 IPv6 为 8 组 16 位整数；失败返回 null */
function expandIpv6(ip: string): number[] | null {
	let s = ip.toLowerCase();
	// 内嵌 IPv4 尾： ::ffff:1.2.3.4
	const v4tail = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(s);
	if (v4tail) {
		const v = ipv4ToInt(v4tail[1]);
		if (v === null) return null;
		const hi = ((v >>> 16) & 0xffff).toString(16);
		const lo = (v & 0xffff).toString(16);
		s = s.slice(0, s.length - v4tail[1].length) + hi + ":" + lo;
	}
	const halves = s.split("::");
	if (halves.length > 2) return null;
	const parsePart = (part: string): number[] | null => {
		if (part === "") return [];
		const groups = part.split(":");
		const out: number[] = [];
		for (const g of groups) {
			if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
			out.push(parseInt(g, 16));
		}
		return out;
	};
	const left = parsePart(halves[0]);
	if (left === null) return null;
	if (halves.length === 1) return left.length === 8 ? left : null;
	const right = parsePart(halves[1]);
	if (right === null) return null;
	const missing = 8 - left.length - right.length;
	if (missing < 0) return null;
	return [...left, ...Array(missing).fill(0), ...right];
}

function isBlockedIpv6(ip: string): boolean {
	const g = expandIpv6(ip);
	if (!g) return true;
	// ::ffff:a.b.c.d 映射 → 按 IPv4 判定
	if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
		return isBlockedIpv4(`${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`);
	}
	if (g.every((x) => x === 0)) return true; // :: 未指定
	if (g[7] === 1 && g.slice(0, 7).every((x) => x === 0)) return true; // ::1
	if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
	if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
	if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 多播
	if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 文档段
	return false;
}

function isBlockedIp(ip: string): boolean {
	const fam = net.isIP(ip);
	if (fam === 4) return isBlockedIpv4(ip);
	if (fam === 6) return isBlockedIpv6(ip);
	return true;
}

/**
 * URL 允许性校验：协议白名单 +（默认）全部解析地址必须为公网。
 * allowPrivateHosts=true 时跳过地址校验（仅限本地测试与受控嵌入）。
 */
export async function assertUrlAllowed(urlStr: string, allowPrivateHosts: boolean): Promise<URL> {
	let url: URL;
	try {
		url = new URL(urlStr);
	} catch {
		throw new PFetchError("invalid-url", `无效的 URL: ${urlStr.slice(0, 200)}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new PFetchError("blocked-url", `不支持的协议（仅允许 http/https）: ${url.protocol}`);
	}
	// URL.hostname 对 IPv6 字面量保留方括号（"[::1]"），归一化后再判定，
	// 否则 isIP 无法识别时会误走 DNS 路径。
	const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
	if (!host) throw new PFetchError("invalid-url", `URL 缺少主机名: ${urlStr.slice(0, 200)}`);
	if (allowPrivateHosts) return url;

	if (net.isIP(host)) {
		if (isBlockedIp(host)) {
			throw new PFetchError("blocked-url", `目标地址为非公网地址，已阻断（SSRF 防护）: ${host}`);
		}
		return url;
	}
	let records: Array<{ address: string }>;
	try {
		records = await dns.lookup(host, { all: true, verbatim: true });
	} catch (error) {
		const code = (error as { code?: string })?.code ?? "DNS lookup failed";
		throw new PFetchError("dns", `DNS 解析失败: ${host}（${code}）`);
	}
	for (const r of records) {
		if (isBlockedIp(r.address)) {
			throw new PFetchError("blocked-url", `目标主机解析到非公网地址，已阻断（SSRF 防护）: ${host}`);
		}
	}
	return url;
}

/* ---------------- 代理凭据脱敏 ---------------- */

/** 仅保留协议与主机，剥离用户名/密码（供错误信息与日志使用） */
export function sanitizeProxyForMessage(proxyUrl: string): string {
	try {
		const u = new URL(proxyUrl);
		return `${u.protocol}//${u.host}`;
	} catch {
		return "(invalid-proxy-url)";
	}
}

function validateProxy(proxy: string): string {
	let u: URL;
	try {
		u = new URL(proxy);
	} catch {
		throw new PFetchError("proxy", `代理地址无效: ${sanitizeProxyForMessage(proxy)}`);
	}
	if (!["http:", "https:", "socks:", "socks5:"].includes(u.protocol)) {
		throw new PFetchError("proxy", `不支持的代理协议（http/https/socks5）: ${sanitizeProxyForMessage(proxy)}`);
	}
	return proxy;
}

/* ---------------- dispatcher 缓存与释放 ---------------- */

type UndiciModule = Record<string, any>;
const dispatchers = new Map<string, unknown>();

function dispatcherFor(undici: UndiciModule, proxy: string | false | undefined): unknown {
	let key: string;
	let create: () => unknown;
	if (proxy === false) {
		key = "direct";
		create = () => new undici.Agent();
	} else if (typeof proxy === "string") {
		const valid = validateProxy(proxy);
		key = "proxy:" + createHash("sha256").update(valid).digest("hex").slice(0, 16);
		create = () => new undici.ProxyAgent(valid);
	} else {
		key = "env";
		create = () => new undici.EnvHttpProxyAgent();
	}
	let existing = dispatchers.get(key);
	if (!existing) {
		existing = create();
		dispatchers.set(key, existing);
	}
	return existing;
}

/** 关闭并清除全部缓存 dispatcher（连接池释放；供测试与工具销毁调用） */
export async function closeNetwork(): Promise<void> {
	const all = [...dispatchers.values()];
	dispatchers.clear();
	await Promise.all(all.map(async (d) => {
		try {
			await (d as { close: () => Promise<void> }).close();
		} catch {
			/* 已关闭等情形忽略 */
		}
	}));
}

/* ---------------- 重试分类 ---------------- */

const RETRYABLE_CAUSE_CODES = new Set([
	"ECONNRESET", "ECONNREFUSED", "EPIPE", "EAI_AGAIN", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT",
]);
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

function causeCode(error: unknown): string | undefined {
	const e = error as { code?: string; cause?: { code?: string; message?: string }; message?: string };
	return e?.cause?.code ?? e?.code;
}

/** 判断一次失败是否可重试（仅 GET/HEAD 由调用方保证） */
function isRetryableFailure(error: unknown): boolean {
	if (error instanceof PFetchError) {
		if (error.kind === "dns") return /EAI_AGAIN/.test(error.message);
		return false;
	}
	const code = causeCode(error);
	if (code && RETRYABLE_CAUSE_CODES.has(code)) return code !== "UND_ERR_CONNECT_TIMEOUT";
	const msg = error instanceof Error ? `cause: ${(error as { cause?: Error }).cause?.message ?? ""} ${error.message}` : String(error);
	return /fetch failed|socket hang up|network|ECONNRESET|EAI_AGAIN|other side closed/i.test(msg);
}

function retryAfterMs(headers: Record<string, string>): number | null {
	const raw = headers["retry-after"];
	if (!raw) return null;
	const secs = Number(raw);
	if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 10_000);
	const when = Date.parse(raw);
	if (!Number.isNaN(when)) return Math.min(Math.max(0, when - Date.now()), 10_000);
	return null;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		if (signal?.aborted) {
			reject(new PFetchError("aborted", "Operation aborted"));
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(new PFetchError("aborted", "Operation aborted"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

/* ---------------- 响应体流式限长读取 ---------------- */

async function readBodyCapped(body: unknown, maxBytes: number): Promise<{ buf: Buffer; truncated: boolean }> {
	if (!body || typeof (body as { getReader?: unknown }).getReader !== "function") {
		return { buf: Buffer.alloc(0), truncated: false };
	}
	const reader = (body as { getReader: () => { read: () => Promise<{ done: boolean; value?: Uint8Array }>; cancel: () => Promise<void> } }).getReader();
	const chunks: Buffer[] = [];
	let total = 0;
	let truncated = false;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value || value.length === 0) continue;
		const chunk = Buffer.from(value);
		if (total + chunk.length > maxBytes) {
			truncated = true;
			const keep = maxBytes - total;
			if (keep > 0) chunks.push(chunk.subarray(0, keep));
			total = maxBytes;
			await reader.cancel().catch(() => {});
			break;
		}
		chunks.push(chunk);
		total += chunk.length;
	}
	return { buf: Buffer.concat(chunks, Math.min(total, maxBytes)), truncated };
}

function headersToRecord(headers: { forEach: (cb: (value: string, key: string) => void) => void }): Record<string, string> {
	const out: Record<string, string> = {};
	headers.forEach((value, key) => {
		out[key.toLowerCase()] = value;
	});
	return out;
}

/* ---------------- 主请求 ---------------- */

export interface HttpRequestOptions extends NetworkPolicy {
	/** GET（默认）或 HEAD；其他方法明确拒绝（PFetch 为只读获取） */
	method?: string;
	/** 调用方取消信号 */
	signal?: AbortSignal;
	/** 并发限制器（默认模块单例，测试可注入独立实例） */
	limiter?: ConcurrencyLimiter;
	/** 嵌入/测试注入的 undici 模块加载器（默认软加载全局缓存） */
	loadUndiciImpl?: () => Promise<UndiciModule>;
	/** 测试专用：覆盖 dispatcher（如自签证书 Agent）。工具参数面不暴露此项 */
	dispatcherOverride?: unknown;
}

interface AttemptOutcome {
	status: number;
	statusText: string;
	headers: Record<string, string>;
	finalUrl: string;
	redirects: string[];
	/** 未读的响应体句柄（由外层决定读或取消） */
	body: unknown;
}

/**
 * 执行一次获取（协议/SSRF 校验 → 重定向链 → 返回未读响应体）。
 * HTTP 错误状态不抛错；网络层失败抛 PFetchError（kind 已分类）。
 */
async function attemptFetch(
	undici: UndiciModule,
	startUrl: string,
	policy: Required<Pick<NetworkPolicy, "maxRedirects" | "allowPrivateHosts">> & NetworkPolicy,
	method: string,
	dispatcher: unknown,
	signal: AbortSignal,
	formBody?: string,
): Promise<AttemptOutcome> {
	let current = startUrl;
	let curMethod = method;
	let curBody = formBody;
	const redirects: string[] = [];
	for (let hop = 0; ; hop++) {
		const url = policy.allowPrivateHosts
			? await assertUrlAllowed(current, true)
			: await assertUrlAllowed(current, false);
		const headers: Record<string, string> = { ...(policy.headers ?? {}) };
		if (!Object.keys(headers).some((k) => k.toLowerCase() === "user-agent")) {
			headers["user-agent"] = policy.userAgent ?? DEFAULT_USER_AGENT;
		}
		if (curMethod === "POST") {
			if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
				headers["content-type"] = "application/x-www-form-urlencoded";
			}
		} else {
			delete headers["content-type"];
			delete headers["Content-Type"];
		}
		let res: any;
		try {
			const init: Record<string, unknown> = { method: curMethod, redirect: "manual", dispatcher, signal, headers };
			if (curMethod === "POST" && curBody !== undefined) init.body = curBody;
			res = await undici.fetch(url.href, init);
		} catch (error) {
			if (signal.aborted) throw error;
			const code = causeCode(error);
			const msg = error instanceof Error ? error.message : String(error);
			if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ENODATA") {
				throw new PFetchError("dns", `DNS 解析失败: ${url.hostname}（${code}）`);
			}
			if (code && /TIMEOUT/i.test(code)) {
				throw new PFetchError("timeout", `连接/响应超时: ${url.hostname}（${code}）`);
			}
			throw new PFetchError("connect", `网络连接失败: ${url.hostname}（${code ?? msg.slice(0, 120)}）`);
		}
		const status = res.status as number;
		const location = typeof res.headers?.get === "function" ? (res.headers.get("location") as string | null) : null;
		if ([301, 302, 303, 307, 308].includes(status) && location) {
			// 消费/取消重定向响应体，避免连接挂起
			try {
				await res.body?.cancel();
			} catch {
				/* 忽略 */
			}
			if (hop >= policy.maxRedirects) {
				throw new PFetchError("redirect-limit", `重定向次数超过上限（${policy.maxRedirects}）: ${startUrl.slice(0, 200)}`);
			}
			const next = new URL(location, url).href;
			redirects.push(next);
			current = next;
			// HTTP 语义：301/302/303 时 POST 转 GET 并丢弃请求体；307/308 保持原方法与体。
			if (curMethod === "POST" && (status === 301 || status === 302 || status === 303)) {
				curMethod = "GET";
				curBody = undefined;
			}
			continue;
		}
		return {
			status,
			statusText: String(res.statusText ?? ""),
			headers: headersToRecord(res.headers),
			finalUrl: url.href,
			redirects,
			body: res.body,
		};
	}
}

/**
 * 发起 HTTP/HTTPS 只读请求：并发限流 → SSRF 校验 → 重定向链 → 选择性重试 →
 * 流式限长读取。返回值含 HTTP 错误状态（4xx/5xx 最终态不抛错）。
 */
/** 对外只读请求：仅 GET/HEAD（Agent 面的方法策略在此收口） */
export async function httpRequest(urlStr: string, opts: HttpRequestOptions = {}): Promise<NetworkResult> {
	const method = (opts.method ?? "GET").toUpperCase();
	if (method !== "GET" && method !== "HEAD") {
		throw new PFetchError("invalid-params", `PFetch 仅支持 GET/HEAD 只读请求，不支持方法: ${method}`);
	}
	return executeRequest(urlStr, method, undefined, opts);
}

/**
 * 受控表单 POST（内部适配层，不经 Agent 参数面）：
 * 供搜索引擎适配器等"对第三方端点提交查询"的合法场景使用；
 * 与 GET 共用 SSRF/重定向/限长/超时/代理策略，永不重试（非幂等）。
 * Agent 工具层不暴露此能力。
 */
export async function httpRequestForm(
	urlStr: string,
	form: Record<string, string>,
	opts: HttpRequestOptions = {},
): Promise<NetworkResult> {
	const body = new URLSearchParams(form).toString();
	return executeRequest(urlStr, "POST", body, { ...opts, retries: 0 });
}

async function executeRequest(
	urlStr: string,
	method: string,
	formBody: string | undefined,
	opts: HttpRequestOptions = {},
): Promise<NetworkResult> {
	const policy: Required<Pick<NetworkPolicy, "timeoutMs" | "maxBytes" | "maxRedirects" | "retries" | "allowPrivateHosts">> & NetworkPolicy = {
		...opts,
		timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
		maxBytes: opts.maxBytes ?? DEFAULT_MAX_BYTES,
		maxRedirects: opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS,
		retries: opts.retries ?? DEFAULT_RETRIES,
		allowPrivateHosts: opts.allowPrivateHosts ?? false,
	};
	if (!Number.isFinite(policy.timeoutMs) || policy.timeoutMs <= 0) throw new PFetchError("invalid-params", "timeoutMs 必须为正数");
	if (!Number.isInteger(policy.maxBytes) || policy.maxBytes <= 0) throw new PFetchError("invalid-params", "maxBytes 必须为正整数");
	if (!Number.isInteger(policy.retries) || policy.retries < 0) throw new PFetchError("invalid-params", "retries 必须为非负整数");

	// 首次校验（快速失败，不占用并发额度）
	await assertUrlAllowed(urlStr, policy.allowPrivateHosts);

	const undici = (opts.loadUndiciImpl ? await opts.loadUndiciImpl() : await loadUndici()) as UndiciModule;
	const dispatcher = opts.dispatcherOverride ?? dispatcherFor(undici, policy.proxy);
	const limiter = opts.limiter ?? defaultLimiter;
	const release = await limiter.acquire(opts.signal);

	const controller = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort(new Error("pfetch timeout"));
	}, policy.timeoutMs);
	const onCallerAbort = () => controller.abort(opts.signal?.reason);
	opts.signal?.addEventListener("abort", onCallerAbort, { once: true });
	const signal = controller.signal;

	try {
		let attempts = 0;
		for (;;) {
			attempts++;
			if (opts.signal?.aborted) throw new PFetchError("aborted", "Operation aborted");
			let outcome: AttemptOutcome;
			try {
				outcome = await attemptFetch(undici, urlStr, policy, method, dispatcher, signal, formBody);
			} catch (error) {
				if (opts.signal?.aborted) throw new PFetchError("aborted", "Operation aborted");
				if (timedOut) {
					const e = error instanceof PFetchError && error.kind === "timeout" ? error : new PFetchError("timeout", `请求超时（${policy.timeoutMs}ms）`);
					throw e;
				}
				// POST 非幂等：绝不重试（httpRequestForm 已强制 retries=0，此处双保险）。
				const retryable = method !== "POST" && isRetryableFailure(error);
				if (!retryable || attempts > policy.retries) throw error;
				await sleep(Math.min(250 * 2 ** (attempts - 1) + Math.random() * 200, 4000), opts.signal);
				continue;
			}

			// 可重试状态：未耗尽次数时取消响应体并重试（POST 除外：非幂等不重试）
			if (method !== "POST" && RETRYABLE_STATUSES.has(outcome.status) && attempts <= policy.retries) {
				try {
					await (outcome.body as { cancel?: () => Promise<void> })?.cancel?.();
				} catch {
					/* 忽略 */
				}
				const wait = retryAfterMs(outcome.headers) ?? Math.min(250 * 2 ** (attempts - 1) + Math.random() * 200, 4000);
				await sleep(wait, opts.signal);
				continue;
			}

			let body: Buffer;
			let truncated = false;
			if (method === "HEAD") {
				try {
					await (outcome.body as { cancel?: () => Promise<void> })?.cancel?.();
				} catch {
					/* 忽略 */
				}
				body = Buffer.alloc(0);
			} else {
				try {
					const read = await readBodyCapped(outcome.body, policy.maxBytes);
					body = read.buf;
					truncated = read.truncated;
				} catch (error) {
					if (opts.signal?.aborted) throw new PFetchError("aborted", "Operation aborted");
					if (timedOut) throw new PFetchError("timeout", `响应体读取超时（${policy.timeoutMs}ms）`);
					throw new PFetchError("connect", `响应体读取失败: ${new URL(outcome.finalUrl).hostname}（${causeCode(error) ?? (error instanceof Error ? error.message.slice(0, 120) : String(error))}）`);
				}
			}
			return {
				status: outcome.status,
				statusText: outcome.statusText,
				headers: outcome.headers,
				body,
				truncated,
				finalUrl: outcome.finalUrl,
				redirects: outcome.redirects,
				attempts,
			};
		}
	} finally {
		clearTimeout(timer);
		opts.signal?.removeEventListener("abort", onCallerAbort);
		release();
	}
}

/* ---------------- 编码解码 ---------------- */

/** 按 Content-Type 的 charset 标注解码响应体（标注缺失/非法回退 UTF-8） */
export function decodeBodyText(body: Buffer, contentType: string | null | undefined): string {
	let label = "utf-8";
	if (contentType) {
		const m = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType);
		if (m) label = m[1];
	}
	try {
		return new TextDecoder(label).decode(body);
	} catch {
		return new TextDecoder("utf-8").decode(body);
	}
}
