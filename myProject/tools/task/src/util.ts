/**
 * util.ts — Task 工具群内部共用助手（参数读取/校验、脱敏、分页）。
 * 仅供工具内部模块使用，不经 bin.ts 对 Agent 暴露。
 */

import { TaskError } from "../abc.ts";

/* ---------------- 参数读取（统一错误口径） ---------------- */

export function reqString(p: Record<string, unknown>, key: string, where: string): string {
	const v = p[key];
	if (typeof v !== "string" || !v.trim()) {
		throw new TaskError("invalid-params", `${where}: 参数 ${key} 必须为非空字符串`);
	}
	return v;
}

export function optString(p: Record<string, unknown>, key: string): string | undefined {
	const v = p[key];
	return typeof v === "string" && v ? v : undefined;
}

export function reqId(p: Record<string, unknown>, key: string, where: string): string {
	const v = reqString(p, key, where);
	if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v)) {
		throw new TaskError("invalid-params", `${where}: 参数 ${key} 不是合法标识: ${v.slice(0, 40)}`);
	}
	return v;
}

export function optInt(p: Record<string, unknown>, key: string, def: number, min: number, max: number, where: string): number {
	const v = p[key];
	if (v === undefined) return def;
	if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
		throw new TaskError("invalid-params", `${where}: 参数 ${key} 必须为 ${min}..${max} 的整数`);
	}
	return v;
}

export function optNumber(p: Record<string, unknown>, key: string, def: number, min: number, max: number, where: string): number {
	const v = p[key];
	if (v === undefined) return def;
	if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
		throw new TaskError("invalid-params", `${where}: 参数 ${key} 必须为 ${min}..${max} 的数`);
	}
	return v;
}

export function optBool(p: Record<string, unknown>, key: string, def: boolean): boolean {
	const v = p[key];
	return typeof v === "boolean" ? v : def;
}

export function optStringArray(p: Record<string, unknown>, key: string, where: string): string[] {
	const v = p[key];
	if (v === undefined) return [];
	if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
		throw new TaskError("invalid-params", `${where}: 参数 ${key} 必须为字符串数组`);
	}
	return v as string[];
}

export function reqRecord(p: Record<string, unknown>, key: string, where: string): Record<string, unknown> {
	const v = p[key];
	if (!v || typeof v !== "object" || Array.isArray(v)) {
		throw new TaskError("invalid-params", `${where}: 参数 ${key} 必须为对象`);
	}
	return v as Record<string, unknown>;
}

export function optRecord(p: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
	const v = p[key];
	if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
	return v as Record<string, unknown>;
}

/* ---------------- 敏感信息脱敏 ---------------- */

const SENSITIVE_KEY = /token|secret|password|passwd|api[_-]?key|authorization|cookie|credential/i;

/** 深拷贝并替换敏感键值；返回净化副本与脱敏计数（写入类数据落库前必过） */
export function redactSecrets<T>(value: T): { value: T; redactions: number } {
	let count = 0;
	const walk = (v: unknown): unknown => {
		if (Array.isArray(v)) return v.map(walk);
		if (v && typeof v === "object") {
			const out: Record<string, unknown> = {};
			for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
				if (SENSITIVE_KEY.test(k)) {
					count++;
					out[k] = "[REDACTED]";
				} else {
					out[k] = walk(val);
				}
			}
			return out;
		}
		return v;
	};
	return { value: walk(value) as T, redactions: count };
}

export function redactText(text: string): string {
	return text
		.replace(/(token|secret|password|api[_-]?key)\s*[:=]\s*\S+/gi, "$1=[REDACTED]")
		.replace(/Bearer\s+[A-Za-z0-9._-]+/g, "Bearer [REDACTED]");
}

/* ---------------- 分页 ---------------- */

export interface PageSlice<T> {
	items: T[];
	total: number;
	offset: number;
	limit: number;
	hasMore: boolean;
	nextOffset?: number;
}

export function paginate<T>(all: T[], offset: number, limit: number): PageSlice<T> {
	const items = all.slice(offset, offset + limit);
	const next = offset + items.length;
	return {
		items,
		total: all.length,
		offset,
		limit,
		hasMore: next < all.length,
		nextOffset: next < all.length ? next : undefined,
	};
}

/* ---------------- 文本/JSON ---------------- */

export function stableStringify(v: unknown): string {
	return JSON.stringify(v);
}

export function byteLength(s: string): number {
	return Buffer.byteLength(s, "utf8");
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === "object" && !Array.isArray(v);
}
