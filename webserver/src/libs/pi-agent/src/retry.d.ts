import type { StreamFn } from "@earendil-works/pi-agent-core";
export declare function isRetryableError(err: unknown): boolean;
export interface RetryOptions {
    maxAttempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
}
/**
 * 给模型 streamFn 包一层指数退避重试。
 * 覆盖：建立连接 / 首次请求阶段抛出的网络错误与可重试的 429/5xx。
 * 不可重试（401/403/配额/参数错误）直接抛出，不重试。
 */
export declare function withRetry(streamFn: StreamFn, opts?: RetryOptions): StreamFn;
