import {
	CallHandler,
	ExecutionContext,
	Injectable,
	Logger,
	NestInterceptor,
} from "@nestjs/common";
import type { Request } from "express";
import { Observable, tap } from "rxjs";

/** 请求日志：方法 + 路径 + 耗时，便于排查前端 404/500 */
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
	private readonly logger = new Logger("HTTP");

	intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
		const request = context.switchToHttp().getRequest<Request>();
		const { method, url } = request;
		const startedAt = Date.now();
		return next.handle().pipe(
			tap({
				next: () => this.logger.log(`${method} ${url} ${Date.now() - startedAt}ms`),
				error: (err: unknown) =>
					this.logger.warn(
						`${method} ${url} ${Date.now() - startedAt}ms → ${err instanceof Error ? err.message : String(err)}`,
					),
			}),
		);
	}
}
