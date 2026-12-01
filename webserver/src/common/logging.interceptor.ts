import {
	CallHandler,
	ExecutionContext,
	Injectable,
	Logger,
	NestInterceptor,
	Optional,
} from "@nestjs/common";
import type { Request } from "express";
import { Observable, tap } from "rxjs";
import { AppLogService } from "../runtime-module/runtime-core/logs/app-log.service";

const OP_LABEL_MAP: Array<[RegExp, string]> = [
	[/^\/api\/file(\?|$)/, "file_io"],
	[/^\/api\/workspace\/upload/, "workspace_upload"],
	[/^\/api\/agent\/prompt$/, "ai_prompt"],
	[/^\/api\/agent\/continue$/, "ai_continue"],
	[/^\/api\/agent\/abort$/, "ai_abort"],
	[/^\/api\/agent\/rewind$/, "ai_rewind"],
	[/^\/api\/agent\/delete$/, "ai_delete_message"],
	[/^\/api\/agent\/clear$/, "ai_clear_history"],
	[/^\/api\/agent\/mode$/, "ai_mode_change"],
	[/^\/api\/agent\/model$/, "model_switch"],
	[/^\/api\/agent\/models\/custom/, "custom_model_manage"],
	[/^\/api\/agent\/prompt-template/, "prompt_template_manage"],
];

function classifyOperation(method: string, url: string): string | null {
	if (method === "GET") {
		if (url.startsWith("/api/agent/export")) return "export_markdown";
		return null;
	}
	if (url.startsWith("/api/logs/")) return null;
	for (const [re, action] of OP_LABEL_MAP) {
		if (re.test(url)) return action;
	}
	return `${method.toLowerCase()}_request`;
}

/** 请求日志：记录 HTTP 运行时日志，并自动归档关键用户操作到操作日志 */
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
	private readonly logger = new Logger("HTTP");

	constructor(@Optional() private readonly appLogs?: AppLogService) {}

	intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
		const request = context.switchToHttp().getRequest<Request>();
		const { method, url } = request;
		const startedAt = Date.now();
		return next.handle().pipe(
			tap({
				next: () => {
					const cost = Date.now() - startedAt;
					this.logger.log(`${method} ${url} ${cost}ms`);
					const opAction = classifyOperation(method, url);
					if (opAction) {
						this.appLogs?.logOperation(opAction, `${method} ${url} (${cost}ms)`, {
							target: (request.query?.path as string) || (request.body as any)?.path || (request.body as any)?.id,
						});
					}
				},
				error: (err: unknown) => {
					const cost = Date.now() - startedAt;
					const msg = err instanceof Error ? err.message : String(err);
					this.logger.warn(`${method} ${url} ${cost}ms → ${msg}`);
					const opAction = classifyOperation(method, url);
					if (opAction) {
						this.appLogs?.write("operation", "WARN", `OP:${opAction}`, `${method} ${url} 失败: ${msg}`);
					}
				},
			}),
		);
	}
}
