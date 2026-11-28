import { Module } from "@nestjs/common";
import { LspModule } from "../../runtime-editor/lsp/lsp.module";
import { WorkspaceController } from "./workspace.controller";
import { WorkspaceService } from "./workspace.service";

/** 工作区模块：目录树 + 文件增删改查 */
@Module({
	imports: [LspModule],
	controllers: [WorkspaceController],
	providers: [WorkspaceService],
	exports: [WorkspaceService],
})
export class WorkspaceModule {}
