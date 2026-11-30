import type { StreamFn } from "@earendil-works/pi-agent-core";

const RETRYABLE =
	/(429|500|502|503|504|520|524|rate.?limit|too many requests|overloaded|server_busy|busy|temporarily unavailable|internal.?error|ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|fetch failed|network|connection.?error|connection.?closed|connection reset by peer|other side closed|UND_ERR_SOCKET|socket hang up|socket connection was closed|timed? out)/i;
const NON_RETRYABLE = /(insufficient_quota|out of budget|quota exceeded|billing|authentication|401|403|invalid_request)/i;

export function isRetryableError(err: unknown): boolean {
	const text = err instanceof Error ? err.message : String(err);
	if (NON_RETRYABLE.test(text)) return false;
	return RETRYABLE.test(text);
}

export interface RetryOptions {
	maxAttempts?: number;
	baseDelayMs?: number;
	maxDelayMs?: number;
	/** 传给 provider 层的重试次数；连接被对端关闭（如 UND_ERR_SOCKET）由它在请求阶段重试 */
	providerMaxRetries?: number;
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
	const providerMaxRetries = opts.providerMaxRetries ?? 3;

	return async (model, context, options) => {
		// 把重试下推到 provider 请求：连接被对端关闭属于请求阶段错误，
		// provider 层会换新连接重试，不会以 stopReason=error 直接结束本轮。
		const mergedOptions = { ...options, maxRetries: options?.maxRetries ?? providerMaxRetries };
		let lastError: unknown;
		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			try {
				return await streamFn(model, context, mergedOptions);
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
