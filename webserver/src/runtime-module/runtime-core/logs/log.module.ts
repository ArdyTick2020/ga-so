import { Global, Module } from "@nestjs/common";
import { AppLogService } from "./app-log.service";
import { LogController } from "./log.controller";
import { RuntimeFileLogger } from "./runtime-file.logger";

@Global()
@Module({
	controllers: [LogController],
	providers: [AppLogService, RuntimeFileLogger],
	exports: [AppLogService, RuntimeFileLogger],
})
export class LogModule {}
