/**
 * 业务异常：带 HTTP 状态码与可直接展示给用户的提示
 * 由 AllExceptionsFilter 统一转成 { code, message, data, timestamp }
 */
export class AppException extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
		this.name = "AppException";
	}

	static badRequest(message: string): AppException {
		return new AppException(400, message);
	}

	static forbidden(message: string): AppException {
		return new AppException(403, message);
	}

	static notFound(message: string): AppException {
		return new AppException(404, message);
	}

	static conflict(message: string): AppException {
		return new AppException(409, message);
	}

	static unavailable(message: string): AppException {
		return new AppException(503, message);
	}
}
