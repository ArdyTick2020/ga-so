import "reflect-metadata";
import { mkdirSync } from "node:fs";
import type * as http from "node:http";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { mountWebUi } from "./common/static";
import { appConfig } from "./config/app.config";
import { RuntimeFileLogger } from "./runtime-module/runtime-core/logs/runtime-file.logger";
import { WorkspaceWatchService } from "./runtime-module/runtime-core/workspace/workspace-watch.service";

/**
 * 服务入口：创建全局工作区与数据目录，挂载前端产物与 WebSocket 监听，启动 HTTP 服务
 * pi-agent 子进程由 AgentService 在应用启动 / 关闭时自动拉起与结束
 */
async function bootstrap(): Promise<void> {
	const config = appConfig();

	mkdirSync(config.workspaceRoot, { recursive: true });
	mkdirSync(config.dataDir, { recursive: true });

	const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
	app.useLogger(app.get(RuntimeFileLogger));
	const logger = new Logger("Bootstrap");
	app.useBodyParser("json", { limit: "50mb" });
	app.useBodyParser("urlencoded", { limit: "50mb", extended: true });
	app.setGlobalPrefix(config.globalPrefix);
	app.enableShutdownHooks();
	mountWebUi(app, config.publicDir);

	const watch = app.get(WorkspaceWatchService, { strict: false });
	watch?.attach(app.getHttpServer() as http.Server);

	await app.listen(config.port, "0.0.0.0");
	logger.log(`工作区: ${config.workspaceRoot}`);
	logger.log(`接口: http://localhost:${config.port}/${config.globalPrefix}`);
	logger.log(`页面: http://localhost:${config.port}`);
}

void bootstrap();
