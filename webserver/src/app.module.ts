import { Module } from "@nestjs/common";
import { APP_FILTER, APP_INTERCEPTOR } from "@nestjs/core";
import { LoggingInterceptor } from "./common/logging.interceptor";
import { AllExceptionsFilter } from "./common/result/exceptions.filter";
import { TransformInterceptor } from "./common/result/transform.interceptor";
import { AgentModule } from "./runtime-module/runtime-core/agent/agent.module";
import { LogModule } from "./runtime-module/runtime-core/logs/log.module";
import { WorkspaceModule } from "./runtime-module/runtime-core/workspace/workspace.module";
import { LspModule } from "./runtime-module/runtime-editor/lsp/lsp.module";
import { UploadModule } from "./runtime-module/runtime-editor/upload/upload.module";

/**
 * 根模块：工作区 / 日志管理 / LSP 补全 / 图片附件 / pi-agent 转发
 * 全局统一信封（成功包装 + 异常出口）与请求日志在此注册
 */
@Module({
	imports: [LogModule, WorkspaceModule, LspModule, UploadModule, AgentModule],
	providers: [
		{ provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
		{ provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
		{ provide: APP_FILTER, useClass: AllExceptionsFilter },
	],
})
export class AppModule {}
