import { ConsoleLogger, Injectable } from "@nestjs/common";
import { AppLogService } from "./app-log.service";

/**
 * 将 Nest 全局框架日志（Bootstrap / HTTP / Exception / pi-agent / Watch / LSP）统一写入运行日志 YYYY-MM-DD-run.log。
 */
@Injectable()
export class RuntimeFileLogger extends ConsoleLogger {
	constructor(private readonly appLogs: AppLogService) {
		super();
	}

	override log(message: unknown, context?: string): void {
		super.log(message, context);
		this.appLogs.logRuntime("INFO", context || "Nest", String(message));
	}

	override warn(message: unknown, context?: string): void {
		super.warn(message, context);
		this.appLogs.logRuntime("WARN", context || "Nest", String(message));
	}

	override error(message: unknown, stackOrContext?: string, context?: string): void {
		super.error(message, stackOrContext, context);
		const ctx = context || (stackOrContext && !stackOrContext.includes("\n") ? stackOrContext : "Nest");
		const stack = stackOrContext && stackOrContext.includes("\n") ? stackOrContext : undefined;
		this.appLogs.logRuntime("ERROR", ctx, String(message), stack ? { stack } : undefined);
	}
}
