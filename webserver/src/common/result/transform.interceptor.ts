import {
	CallHandler,
	ExecutionContext,
	Injectable,
	NestInterceptor,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Observable, map } from "rxjs";
import { Result } from "../result/result";
import { SKIP_TRANSFORM } from "../skip-transform.decorator";

/**
 * 统一响应包装：控制器返回的普通对象/数组包进 Result.ok；
 * 已经返回 Result 的保持不变；SSE 等标记了 @SkipTransform() 的接口直接透传
 */
@Injectable()
export class TransformInterceptor<T> implements NestInterceptor<T, Result<T> | T> {
	constructor(private readonly reflector: Reflector) {}

	intercept(context: ExecutionContext, next: CallHandler<T>): Observable<Result<T> | T> {
		const skip = this.reflector.getAllAndOverride<boolean>(SKIP_TRANSFORM, [
			context.getHandler(),
			context.getClass(),
		]);
		if (skip) return next.handle();
		return next.handle().pipe(
			map((value) => {
				if (value instanceof Result) return value;
				return Result.ok((value ?? null) as T);
			}),
		);
	}
}
