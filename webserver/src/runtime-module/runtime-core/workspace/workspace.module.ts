import { Module } from "@nestjs/common";
import { LspModule } from "../../runtime-editor/lsp/lsp.module";
import { WorkspaceArchiveService } from "./workspace-archive.service";
import { WorkspaceController } from "./workspace.controller";
import { WorkspaceService } from "./workspace.service";
import { WorkspaceWatchService } from "./workspace-watch.service";

/** 工作区模块：目录树 + 懒加载 + 磁盘实时监听 WebSocket + 上传解压 + 文件增删改查 */
@Module({
	imports: [LspModule],
	controllers: [WorkspaceController],
	providers: [WorkspaceWatchService, WorkspaceService, WorkspaceArchiveService],
	exports: [WorkspaceService, WorkspaceWatchService, WorkspaceArchiveService],
})
export class WorkspaceModule {}
