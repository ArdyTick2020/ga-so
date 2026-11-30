import {
	ArgumentsHost,
	Catch,
	ExceptionFilter,
	HttpException,
	HttpStatus,
	Logger,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { AppException } from "../errors";
import { Result } from "./result";

/** 从各类异常里提取状态码与文案 */
function normalize(exception: unknown): { status: number; message: string } {
	if (exception instanceof AppException) {
		return { status: exception.status, message: exception.message };
	}
	if (exception instanceof HttpException) {
		const response = exception.getResponse();
		const message =
			typeof response === "string"
				? response
				: (() => {
						const body = response as { message?: string | string[] };
						if (Array.isArray(body.message)) return body.message.join("；");
						return body.message ?? exception.message;
					})();
		return { status: exception.getStatus(), message };
	}
	if (exception instanceof Error) {
		return { status: HttpStatus.INTERNAL_SERVER_ERROR, message: exception.message };
	}
	return { status: HttpStatus.INTERNAL_SERVER_ERROR, message: "服务器内部错误" };
}

/** 全局异常出口：任何异常都落成统一信封，HTTP 状态码与 code 一致 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
	private readonly logger = new Logger("Exception");

	catch(exception: unknown, host: ArgumentsHost): void {
		const ctx = host.switchToHttp();
		const response = ctx.getResponse<Response>();
		const request = ctx.getRequest<Request>();
		const { status, message } = normalize(exception);

		if (status >= 500) {
			this.logger.error(`${request.method} ${request.url} → ${status}: ${message}`);
			if (exception instanceof Error && exception.stack) this.logger.error(exception.stack);
		}

		if (response.headersSent) return;
		response.status(status).json(Result.fail(status, message));
	}
}
