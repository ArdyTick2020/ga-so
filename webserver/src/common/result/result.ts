/**
 * 统一响应体：所有接口（SSE 除外）都返回该结构
 * code 与 HTTP 状态码保持一致，前端按 code !== 200 判定失败
 */
export interface ResultBody<T> {
	code: number;
	message: string;
	data: T;
	timestamp: string;
}

/** 成功 / 失败响应构造器，由 TransformInterceptor 与异常过滤器统一调用 */
export class Result<T = unknown> {
	readonly code: number;
	readonly message: string;
	readonly data: T;
	readonly timestamp: string;

	private constructor(code: number, message: string, data: T) {
		this.code = code;
		this.message = message;
		this.data = data;
		this.timestamp = new Date().toISOString();
	}

	static ok<T>(data: T, message = "ok"): Result<T> {
		return new Result<T>(200, message, data);
	}

	static fail(code: number, message: string): Result<null> {
		return new Result<null>(code, message, null);
	}
}
