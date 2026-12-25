/**
 * 重试机制的具体实现（自 framework/foundation/retry.ts 迁出，见 FRAMEWORK-RESPONSIBILITY-AUDIT.md §11.2）：
 * 可重试错误判定与 streamFn 指数退避包装；策略配置规范 RetryOptions 保留在 Framework 规范层。
 */
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { RetryOptions } from "../../framework/foundation/retry.ts";

const RETRYABLE = /(429|500|502|503|504|520|524|rate.?limit|too many requests|overloaded|server_busy|busy|temporarily unavailable|internal.?error|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network)/i;
const NON_RETRYABLE = /(insufficient_quota|out of budget|quota exceeded|billing|authentication|401|403|invalid_request)/i;

export function isRetryableError(err: unknown): boolean {
	const text = err instanceof Error ? err.message : String(err);
	if (NON_RETRYABLE.test(text)) return false;
	return RETRYABLE.test(text);
}


/**
 * 给模型 streamFn 包一层指数退避重试。
 * 覆盖：建立连接 / 首次请求阶段抛出的网络错误与可重试的 429/5xx。
 * 不可重试（401/403/配额/参数错误）直接抛出，不重试。
 */
export function withRetry(streamFn: StreamFn, opts: RetryOptions = {}): StreamFn {
	const maxAttempts = opts.maxAttempts ?? 3;
	const baseDelay = opts.baseDelayMs ?? 500;
	const maxDelay = opts.maxDelayMs ?? 8000;

	return async (model, context, options) => {
		let lastError: unknown;
		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			try {
				return await streamFn(model, context, options);
			} catch (err) {
				lastError = err;
				if (!isRetryableError(err) || attempt === maxAttempts) throw err;
				const delay = Math.min(baseDelay * 2 ** (attempt - 1) + Math.random() * 200, maxDelay);
				await new Promise((r) => setTimeout(r, delay));
			}
		}
		throw lastError;
	};
}
