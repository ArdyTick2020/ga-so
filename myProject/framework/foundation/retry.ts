/**
 * Foundation 层规范：重试策略与配置规范（propmt-6 职责审计后保留，spec §4.2）。
 * 具体的重试执行、等待与退避实现位于 other/foundation/retry.ts。
 */
export interface RetryOptions {
	maxAttempts?: number;
	baseDelayMs?: number;
	maxDelayMs?: number;
}
