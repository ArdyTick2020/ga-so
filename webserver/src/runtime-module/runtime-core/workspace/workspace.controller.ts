import { Body, Controller, Delete, Get, Patch, Post, Put, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { WorkspaceService } from "./workspace.service";
import type {
	CreateEntryBody,
	ExtractBody,
	ExtractResult,
	FileContent,
	RenameBody,
	UploadResult,
	WorkspaceChildrenResponse,
	WorkspaceNode,
	WorkspaceTree,
	WriteFileBody,
} from "./workspace.types";

/**
 * 工作区与文件接口：路径统一使用 "根 key + 相对路径"
 * 所有接口都限制在全局工作区根内，向上越界直接 400
 */
@Controller()
export class WorkspaceController {
	constructor(private readonly workspace: WorkspaceService) {}

	/** 健康检查：确认后端已启动并返回根 key */
	@Get("health")
	health(): { ok: true; rootKey: string } {
		return { ok: true, rootKey: this.workspace.rootKeyValue };
	}

	/** 工作区根信息 + 浅层目录树（支持 ?depth= 控制初始深度） */
	@Get("workspace")
	getWorkspace(@Query("depth") depth?: string): Promise<WorkspaceTree> {
		const parsed = depth ? Number(depth) : undefined;
		return this.workspace.readTree(Number.isFinite(parsed) ? parsed : undefined);
	}

	/** 按需懒加载单个目录的直接子项 */
	@Get("workspace/children")
	getWorkspaceChildren(@Query("path") path?: string): Promise<WorkspaceChildrenResponse> {
		return this.workspace.readChildren(path);
	}

	/** 读取文件内容 */
	@Get("file")
	getFile(@Query("path") path?: string): Promise<FileContent> {
		return this.workspace.readFile(path);
	}

	/** 保存文件内容 */
	@Put("file")
	putFile(@Body() body: WriteFileBody): Promise<{ ok: true }> {
		return this.workspace.writeFile(body);
	}

	/** 新建文件或目录 */
	@Post("file")
	postFile(@Body() body: CreateEntryBody): Promise<WorkspaceNode> {
		return this.workspace.createEntry(body);
	}

	/** 删除文件或目录 */
	@Delete("file")
	deleteFile(@Query("path") path?: string): Promise<{ ok: true }> {
		return this.workspace.deleteEntry(path);
	}

	/** 重命名文件或目录 */
	@Patch("file")
	patchFile(@Body() body: RenameBody): Promise<{ ok: true }> {
		return this.workspace.rename(body);
	}

	/**
	 * 流式上传：请求体为原始二进制（application/octet-stream），不经过 JSON 解析
	 * dir 为目标目录 key，name 为含相对层级的文件名
	 */
	@Post("workspace/upload")
	upload(
		@Req() request: Request,
		@Query("dir") dir?: string,
		@Query("name") name?: string,
	): Promise<UploadResult> {
		const length = Number(request.headers["content-length"]);
		return this.workspace.uploadStream({
			dir,
			name,
			size: Number.isFinite(length) && length > 0 ? length : undefined,
			stream: request,
		});
	}

	/** 解压压缩包到指定目录 */
	@Post("workspace/extract")
	extract(@Body() body: ExtractBody): Promise<ExtractResult> {
		return this.workspace.extractArchive(body);
	}
}
