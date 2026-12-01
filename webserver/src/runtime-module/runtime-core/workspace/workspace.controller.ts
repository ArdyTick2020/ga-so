import { Body, Controller, Delete, Get, Patch, Post, Put, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { AppException } from "../../../common/errors";
import { WorkspaceArchiveService, type ArchiveTaskState, type UploadResult } from "./workspace-archive.service";
import { WorkspaceService } from "./workspace.service";
import type {
	CreateEntryBody,
	FileContent,
	RenameBody,
	ResolvedWorkspaceFile,
	WorkspaceChildrenResponse,
	WorkspaceNode,
	WorkspaceTree,
	WriteFileBody,
} from "./workspace.types";

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

function readRawUploadBuffer(req: Request): Promise<Buffer> {
	if (Buffer.isBuffer(req.body)) {
		return Promise.resolve(req.body);
	}
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		let done = false;
		req.on("data", (chunk: Buffer) => {
			if (done) return;
			total += chunk.length;
			if (total > MAX_UPLOAD_BYTES) {
				done = true;
				reject(AppException.badRequest("上传文件体积不能超过 200MB"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			if (done) return;
			done = true;
			resolve(Buffer.concat(chunks));
		});
		req.on("error", (err) => {
			if (done) return;
			done = true;
			reject(err);
		});
	});
}

/**
 * 工作区与文件接口：路径统一使用 "根 key + 相对路径"
 * 所有接口都限制在全局工作区根内，向上越界直接 400
 */
@Controller()
export class WorkspaceController {
	constructor(
		private readonly workspace: WorkspaceService,
		private readonly archive: WorkspaceArchiveService,
	) {}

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

	/** 按路径/后缀/文件名解析未展开目录中的文件路径 */
	@Get("workspace/resolve")
	resolveWorkspaceFile(@Query("path") path?: string): Promise<ResolvedWorkspaceFile> {
		return this.workspace.resolveFile(path);
	}

	/** 列出工作区文件（供未全量展开时的文件索引与补全候选） */
	@Get("workspace/files")
	listWorkspaceFiles(@Query("limit") limit?: string): Promise<ResolvedWorkspaceFile[]> {
		const parsed = limit ? Number(limit) : undefined;
		return this.workspace.listFiles(Number.isFinite(parsed) ? parsed : undefined);
	}

	/** 上传文件或压缩包到指定工作区目录；压缩包按 ?extract=1 启动异步带进度解压 */
	@Post("workspace/upload")
	async uploadWorkspaceFile(
		@Req() req: Request,
		@Query("dir") dir?: string,
		@Query("name") name?: string,
		@Query("extract") extract?: string,
	): Promise<UploadResult> {
		const fileName = typeof name === "string" ? name.trim() : "";
		if (!fileName) throw AppException.badRequest("缺少上传文件名 name 参数");
		const buffer = await readRawUploadBuffer(req);
		return this.archive.handleUpload({
			dirKey: dir,
			fileName,
			buffer,
			extract: extract !== "0" && extract !== "false",
		});
	}

	/** 查询压缩包解压实时进度与终态 */
	@Get("workspace/upload/status")
	getUploadTaskStatus(@Query("id") id?: string): ArchiveTaskState {
		return this.archive.getTaskStatus(id);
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
}
