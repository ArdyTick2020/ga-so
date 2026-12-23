/**
 * filter.ts — PFetch 过滤层（确定性策略，无模型参与）。
 *
 * 职责：URL 规范化、域名允许/排除、关键词包含、重复 URL 与重复标题折叠、
 * 总预算截断。所有规则均为可审计的确定性逻辑：输入相同必输出相同；
 * 被丢弃的每条结果都计入统计（策略统计随结果一并呈现给 Agent）。
 *
 * 本层不做相关性判断（不打分排序、不做"智能筛选"）：保留上游顺序
 * （搜索引擎合并顺序或调用方顺序），仅按规则删留与截断。
 */

import type { SearchResultItem } from "../abc.ts";

/** 跟踪参数（规范化时剔除，精确集 + utm_ 前缀） */
const TRACKING_PARAMS = new Set([
	"fbclid", "gclid", "dclid", "msclkid", "mc_eid", "mc_cid",
	"igshid", "ref", "referrer", "_ga", "spm", "scm",
]);

function isTrackingParam(key: string): boolean {
	const k = key.toLowerCase();
	return k.startsWith("utm_") || TRACKING_PARAMS.has(k);
}

/**
 * URL 规范化（去重键）：小写 scheme/host、去默认端口、去 fragment、
 * 剔跟踪参数、query 按 key/value 稳定排序、路径尾斜杠归一。
 * 无法解析或非 http/https 返回 null。
 */
export function canonicalizeUrl(raw: string): string | null {
	let u: URL;
	try {
		u = new URL(raw);
	} catch {
		return null;
	}
	if (u.protocol !== "http:" && u.protocol !== "https:") return null;
	u.protocol = u.protocol.toLowerCase();
	u.hostname = u.hostname.toLowerCase();
	if ((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443")) {
		u.port = "";
	}
	u.hash = "";
	// 根路径斜杠保留，其余路径去尾斜杠（"/a/" 与 "/a" 视为同一）。
	if (u.pathname.length > 1 && u.pathname.endsWith("/")) {
		u.pathname = u.pathname.replace(/\/+$/, "");
	}
	const kept: Array<[string, string]> = [];
	for (const [k, v] of u.searchParams.entries()) {
		if (!isTrackingParam(k)) kept.push([k, v]);
	}
	kept.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
	u.search = "";
	for (const [k, v] of kept) u.searchParams.append(k, v);
	return u.href;
}

/** 标题规范化（去重键）：小写、空白折叠、去尾随标点缀 */
export function normalizeTitle(raw: string): string {
	return raw
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[.!?。！？…]+$/, "")
		.trim();
}

function domainMatches(hostname: string, pattern: string): boolean {
	const p = pattern.toLowerCase().trim();
	if (!p) return false;
	if (p.startsWith(".")) return hostname === p.slice(1) || hostname.endsWith(p);
	return hostname === p || hostname.endsWith(`.${p}`);
}

export interface ResultFilterOptions {
	/** 允许域名（精确或父域后缀）；非空时仅保留命中者 */
	allowDomains?: string[];
	/** 排除域名（优先于允许名单） */
	blockDomains?: string[];
	/** 标题或摘要须包含其一（不区分大小写）；空数组表示不设限 */
	requireInclude?: string[];
	/** URL+标题双去重（默认 true） */
	dedupe?: boolean;
	/** 标题去重（默认 true；同一 URL 的不同标题亦按标题折叠在后） */
	dedupeTitles?: boolean;
	/** 输出总量上限（截断保留前置，顺序不变） */
	maxResults?: number;
}

export interface FilterStats {
	input: number;
	output: number;
	droppedInvalidUrl: number;
	droppedByBlockDomain: number;
	droppedByAllowDomain: number;
	droppedByKeyword: number;
	droppedDuplicateUrl: number;
	droppedDuplicateTitle: number;
	droppedOverBudget: number;
}

export interface FilterOutcome {
	items: SearchResultItem[];
	stats: FilterStats;
}

/**
 * 对搜索结果/任意条目序列应用确定性过滤。
 *
 * 规则顺序（统计口径稳定）：无效 URL → 排除域名 → 允许名单 → 关键词
 * → URL 去重 → 标题去重 → 总量截断。顺序保持输入顺序。
 */
export function applyResultFilter(items: SearchResultItem[], options: ResultFilterOptions = {}): FilterOutcome {
	const dedupe = options.dedupe ?? true;
	const dedupeTitles = options.dedupeTitles ?? true;
	const keywords = (options.requireInclude ?? []).map((k) => k.toLowerCase()).filter(Boolean);
	const stats: FilterStats = {
		input: items.length,
		output: 0,
		droppedInvalidUrl: 0,
		droppedByBlockDomain: 0,
		droppedByAllowDomain: 0,
		droppedByKeyword: 0,
		droppedDuplicateUrl: 0,
		droppedDuplicateTitle: 0,
		droppedOverBudget: 0,
	};
	const seenUrls = new Set<string>();
	const seenTitles = new Set<string>();
	const out: SearchResultItem[] = [];

	for (const item of items) {
		const canon = canonicalizeUrl(item.url);
		if (!canon) {
			stats.droppedInvalidUrl++;
			continue;
		}
		let hostname = "";
		try {
			hostname = new URL(canon).hostname.toLowerCase();
		} catch {
			stats.droppedInvalidUrl++;
			continue;
		}
		if ((options.blockDomains ?? []).some((d) => domainMatches(hostname, d))) {
			stats.droppedByBlockDomain++;
			continue;
		}
		if (options.allowDomains && options.allowDomains.length > 0 && !options.allowDomains.some((d) => domainMatches(hostname, d))) {
			stats.droppedByAllowDomain++;
			continue;
		}
		if (keywords.length > 0) {
			const hay = `${item.title}\n${item.snippet}`.toLowerCase();
			if (!keywords.some((k) => hay.includes(k))) {
				stats.droppedByKeyword++;
				continue;
			}
		}
		if (dedupe && seenUrls.has(canon)) {
			stats.droppedDuplicateUrl++;
			continue;
		}
		seenUrls.add(canon);
		if (dedupeTitles) {
			const t = normalizeTitle(item.title);
			if (t && seenTitles.has(t)) {
				stats.droppedDuplicateTitle++;
				continue;
			}
			if (t) seenTitles.add(t);
		}
		out.push(item);
	}

	let finalItems = out;
	if (options.maxResults !== undefined && out.length > options.maxResults) {
		stats.droppedOverBudget = out.length - options.maxResults;
		finalItems = out.slice(0, options.maxResults);
	}
	stats.output = finalItems.length;
	return { items: finalItems, stats };
}
