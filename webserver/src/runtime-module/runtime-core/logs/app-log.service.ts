import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import * as path from "node:path";
import { Injectable } from "@nestjs/common";
import { appConfig } from "../../../config/app.config";
import { AppException } from "../../../common/errors";
import { buildZipBuffer } from "./zip-builder";

export type LogCategory = "operation" | "runtime" | "ai";
export type LogLevel = "INFO" | "WARN" | "ERROR";

export interface LogCategoryMeta {
	key: LogCategory;
	label: string;
	suffix: string;
	description: string;
}

export interface LogFileEntry {
	category: LogCategory;
	name: string;
	date: string;
	size: number;
	updatedAt: string;
}

export const LOG_CATEGORIES: Record<LogCategory, LogCategoryMeta> = {
	operation: {
		key: "operation",
		label: "操作日志",
		suffix: "op",
		description: "记录用户文件编辑、导出、模型设置、Prompt 模板与日志维护等关键交互行为",
	},
	runtime: {
		key: "runtime",
		label: "服务运行日志",
		suffix: "run",
		description: "记录 Nest 服务启动、HTTP 请求、异常堆栈、LSP 与文件监听等运行时状态",
	},
	ai: {
		key: "ai",
		label: "AI 执行日志",
		suffix: "ai",
		description: "记录 AI 对话请求、重试、上下文压缩、Reasonix 循环守护与工具执行轨迹",
	},
};

const SENSITIVE_KEY_RE = /(api[-_]?key|token|authorization|secret|password|passwd|cookie|credential)/i;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi;
const SK_RE = /\b(sk-[A-Za-z0-9_-]{8,})/g;
const URL_CRED_RE = /(https?:\/\/[^:\s/]+:)([^@\s/]+)(@)/gi;
const KV_SECRET_RE = /((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)([^\s"',;}{]+)/gi;
const SAFE_LOG_FILENAME_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+\.log$/i;

export function redactLogText(raw: string): string {
	return raw
		.replace(BEARER_RE, "$1[REDACTED]")
		.replace(SK_RE, "sk-[REDACTED]")
		.replace(URL_CRED_RE, "$1[REDACTED]$3")
		.replace(KV_SECRET_RE, "$1[REDACTED]");
}

function sanitizeDetail(value: unknown, depth = 0): unknown {
	if (value === null || value === undefined) return value;
	if (depth > 5) return "[max-depth]";
	if (typeof value === "string") {
		const cleaned = redactLogText(value);
		return cleaned.length > 1500 ? `${cleaned.slice(0, 900)}...[truncated ${cleaned.length}]` : cleaned;
	}
	if (typeof value === "number" || typeof value === "boolean") return value;
	if (Array.isArray(value)) return value.slice(0, 30).map((item) => sanitizeDetail(item, depth + 1));
	if (typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			if (SENSITIVE_KEY_RE.test(k)) {
				out[k] = v ? "[REDACTED]" : "";
			} else {
				out[k] = sanitizeDetail(v, depth + 1);
			}
		}
		return out;
	}
	return String(value);
}

function formatLocalDate(now = new Date()): string {
	const y = now.getFullYear();
	const m = String(now.getMonth() + 1).padStart(2, "0");
	const d = String(now.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

@Injectable()
export class AppLogService {
	private readonly logsRoot: string;

	constructor() {
		const config = appConfig();
		this.logsRoot = path.join(config.dataDir, "logs");
		for (const cat of Object.keys(LOG_CATEGORIES) as LogCategory[]) {
			mkdirSync(path.join(this.logsRoot, cat), { recursive: true });
		}
	}

	assertCategory(raw?: string): LogCategory {
		if (raw === "operation" || raw === "runtime" || raw === "ai") return raw;
		throw AppException.badRequest("不支持的日志分类，仅支持 operation / runtime / ai");
	}

	private resolveLogFilePath(category: LogCategory, name: string): string {
		const clean = String(name ?? "").trim();
		if (!clean || clean.includes("/") || clean.includes("\\") || clean.includes("..") || !SAFE_LOG_FILENAME_RE.test(clean)) {
			throw AppException.badRequest("非法的日志文件名");
		}
		const dir = path.join(this.logsRoot, category);
		const abs = path.resolve(dir, clean);
		if (!abs.startsWith(dir + path.sep)) {
			throw AppException.badRequest("非法日志路径");
		}
		return abs;
	}

	write(category: LogCategory, level: LogLevel, tag: string, message: string, detail?: Record<string, unknown>): void {
		try {
			const now = new Date();
			const date = formatLocalDate(now);
			const meta = LOG_CATEGORIES[category];
			const dir = path.join(this.logsRoot, category);
			mkdirSync(dir, { recursive: true });
			const file = path.join(dir, `${date}-${meta.suffix}.log`);
			const cleanMsg = redactLogText(message).replace(/\r?\n/g, " | ");
			const extra = detail ? ` ${JSON.stringify(sanitizeDetail(detail))}` : "";
			const line = `[${now.toISOString()}] [${level}] [${tag}] ${cleanMsg}${extra}\n`;
			appendFileSync(file, line, "utf8");
		} catch {
			// 日志落盘异常不阻断业务链路
		}
	}

	logOperation(action: string, message: string, detail?: Record<string, unknown>): void {
		this.write("operation", "INFO", `OP:${action}`, message, detail);
	}

	logRuntime(level: LogLevel, source: string, message: string, detail?: Record<string, unknown>): void {
		this.write("runtime", level, `RUN:${source}`, message, detail);
	}

	listCategories() {
		return Object.values(LOG_CATEGORIES).map((meta) => ({
			...meta,
			files: this.listFiles(meta.key),
		}));
	}

	listFiles(category: LogCategory): LogFileEntry[] {
		const dir = path.join(this.logsRoot, category);
		mkdirSync(dir, { recursive: true });
		let entries: string[] = [];
		try {
			entries = readdirSync(dir);
		} catch {
			return [];
		}
		const files: LogFileEntry[] = [];
		for (const name of entries) {
			if (!SAFE_LOG_FILENAME_RE.test(name)) continue;
			const full = path.join(dir, name);
			try {
				const st = statSync(full);
				if (!st.isFile()) continue;
				const dateMatch = name.match(/^(\d{4}-\d{2}-\d{2})-/);
				files.push({
					category,
					name,
					date: dateMatch ? dateMatch[1] : "",
					size: st.size,
					updatedAt: st.mtime.toISOString(),
				});
			} catch {
				// 并发删除时忽略
			}
		}
		files.sort((a, b) => b.name.localeCompare(a.name));
		return files;
	}

	readFile(category: LogCategory, name: string): { abs: string; content: Buffer } {
		const abs = this.resolveLogFilePath(category, name);
		if (!existsSync(abs)) {
			throw AppException.notFound(`日志文件不存在: ${name}`);
		}
		return { abs, content: readFileSync(abs) };
	}

	previewFile(category: LogCategory, name: string, maxBytes = 64 * 1024): { name: string; content: string; truncated: boolean; totalSize: number } {
		const abs = this.resolveLogFilePath(category, name);
		if (!existsSync(abs)) {
			throw AppException.notFound(`日志文件不存在: ${name}`);
		}
		const buf = readFileSync(abs);
		if (buf.length <= maxBytes) {
			return { name, content: buf.toString("utf8"), truncated: false, totalSize: buf.length };
		}
		const tail = buf.subarray(buf.length - maxBytes).toString("utf8");
		const firstNl = tail.indexOf("\n");
		const cleanTail = firstNl >= 0 ? tail.slice(firstNl + 1) : tail;
		return {
			name,
			content: `…[仅显示最新 ${Math.round(maxBytes / 1024)}KB，下载可查看完整日志]…\n${cleanTail}`,
			truncated: true,
			totalSize: buf.length,
		};
	}

	deleteFiles(category: LogCategory, names: string[]): { deleted: string[]; missing: string[] } {
		if (!Array.isArray(names) || names.length === 0) {
			throw AppException.badRequest("请指定要删除的日志文件");
		}
		const unique = [...new Set(names.map((n) => String(n ?? "").trim()).filter(Boolean))];
		const deleted: string[] = [];
		const missing: string[] = [];
		for (const name of unique) {
			const abs = this.resolveLogFilePath(category, name);
			if (!existsSync(abs)) {
				missing.push(name);
				continue;
			}
			rmSync(abs, { force: true });
			deleted.push(name);
		}
		if (deleted.length === 0) {
			throw AppException.notFound("未找到可删除的日志文件");
		}
		this.logOperation("delete_logs", `删除 ${LOG_CATEGORIES[category].label} 文件 ${deleted.length} 个`, {
			category,
			deleted,
		});
		return { deleted, missing };
	}

	exportZip(category: LogCategory, names: string[]): { filename: string; buffer: Buffer } {
		if (!Array.isArray(names) || names.length === 0) {
			throw AppException.badRequest("请至少选择一个同分类日志文件进行打包下载");
		}
		const unique = [...new Set(names.map((n) => String(n ?? "").trim()).filter(Boolean))];
		const entries: { name: string; content: Buffer; mtime: Date }[] = [];
		for (const name of unique) {
			const abs = this.resolveLogFilePath(category, name);
			if (!existsSync(abs)) {
				throw AppException.notFound(`打包失败，日志文件不存在或已被删除: ${name}`);
			}
			const st = statSync(abs);
			entries.push({
				name,
				content: readFileSync(abs),
				mtime: st.mtime,
			});
		}
		const buffer = buildZipBuffer(entries);
		const stamp = formatLocalDate(new Date());
		const suffix = LOG_CATEGORIES[category].suffix;
		const filename = `logs-${suffix}-${stamp}.zip`;
		this.logOperation("export_logs_zip", `批量打包导出 ${LOG_CATEGORIES[category].label} ${entries.length} 个文件`, {
			category,
			files: unique,
			zipBytes: buffer.length,
		});
		return { filename, buffer };
	}
}
