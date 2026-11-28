import { Module } from "@nestjs/common";
import { WorkspaceController } from "./workspace.controller";
import { WorkspaceService } from "./workspace.service";

/** 工作区模块：目录树 + 文件增删改查 */
@Module({
	controllers: [WorkspaceController],
	providers: [WorkspaceService],
	exports: [WorkspaceService],
})
export class WorkspaceModule {}
