import { Module } from "@nestjs/common";
import { AgentController } from "./agent.controller";
import { AgentService } from "./agent.service";

/** pi-agent 子进程管理 + 接口转发 */
@Module({
	controllers: [AgentController],
	providers: [AgentService],
	exports: [AgentService],
})
export class AgentModule {}
