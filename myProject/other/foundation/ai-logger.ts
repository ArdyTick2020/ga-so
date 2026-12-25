/**
 * AI 执行日志的具体实现（自 framework/foundation/ai-logger.ts 迁出，见 FRAMEWORK-RESPONSIBILITY-AUDIT.md §11.2）：
 * 日志文件写入、脱敏与执行日志记录器；级别契约 AiLogLevel 保留在 Framework 规范层。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { AiLogLevel } from "../../framework/foundation/ai-logger.ts";


const SENSITIVE_KEY_RE = /(api[-_]?key|token|authorization|secret|password|passwd|cookie|credential)/i;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi;
const SK_RE = /\b(sk-[A-Za-z0-9_-]{8,})/g;
const URL_CRED_RE = /(https?:\/\/[^:\s/]+:)([^@\s/]+)(@)/gi;
const KV_SECRET_RE = /((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)([^\s"',;}{]+)/gi;

export function redactText(raw: string): string {
	return raw
		.replace(BEARER_RE, "$1[REDACTED]")
		.replace(SK_RE, "sk-[REDACTED]")
		.replace(URL_CRED_RE, "$1[REDACTED]$3")
		.replace(KV_SECRET_RE, "$1[REDACTED]");
}

export function sanitizeLogValue(value: unknown, depth = 0): unknown {
	if (value === null || value === undefined) return value;
	if (depth > 6) return "[max-depth]";
	if (typeof value === "string") {
		const cleaned = redactText(value);
		return cleaned.length > 2000 ? `${cleaned.slice(0, 1200)}...[truncated ${cleaned.length} chars]` : cleaned;
	}
	if (typeof value === "number" || typeof value === "boolean") return value;
	if (Array.isArray(value)) {
		return value.slice(0, 40).map((item) => sanitizeLogValue(item, depth + 1));
	}
	if (typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			if (SENSITIVE_KEY_RE.test(k)) {
				out[k] = v ? "[REDACTED]" : "";
			} else {
				out[k] = sanitizeLogValue(v, depth + 1);
			}
		}
		return out;
	}
	return String(value);
}

function localDateStamp(now = new Date()): string {
	const y = now.getFullYear();
	const m = String(now.getMonth() + 1).padStart(2, "0");
	const d = String(now.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

/**
 * AI 执行日志记录器：
 * - 按日期落盘到 `<dataDir>/logs/ai/YYYY-MM-DD-ai.log`
 * - 自动对 API Key / Bearer Token / 敏感字段脱敏
 * - 当当日日志文件在设置页被用户删除时自动重建目录与文件继续写入，不中断运行
 */
export class AiExecutionLogger {
	private readonly aiDir: string;

	constructor(dataDir: string) {
		this.aiDir = path.join(dataDir, "logs", "ai");
		fs.mkdirSync(this.aiDir, { recursive: true });
	}

	log(level: AiLogLevel, event: string, detail?: Record<string, unknown>): void {
		try {
			const now = new Date();
			const date = localDateStamp(now);
			const file = path.join(this.aiDir, `${date}-ai.log`);
			fs.mkdirSync(this.aiDir, { recursive: true });
			const safeDetail = detail ? sanitizeLogValue(detail) : undefined;
			const payload = safeDetail !== undefined ? ` ${JSON.stringify(safeDetail)}` : "";
			const line = `[${now.toISOString()}] [${level}] [AI:${event}]${payload}\n`;
			fs.appendFileSync(file, line, "utf8");
		} catch {
			// 日志写入失败不影响主链路运行
		}
	}
}
