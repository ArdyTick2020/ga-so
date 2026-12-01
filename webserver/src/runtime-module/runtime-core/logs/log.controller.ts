import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { SkipTransform } from "../../../common/skip-transform.decorator";
import { AppLogService } from "./app-log.service";

interface DeleteLogsBody {
	category?: string;
	name?: string;
	names?: string[];
}

interface ExportZipBody {
	category?: string;
	names?: string[];
}

interface RecordOperationBody {
	action?: string;
	message?: string;
	detail?: Record<string, unknown>;
}

@Controller("logs")
export class LogController {
	constructor(private readonly logs: AppLogService) {}

	/** 列出日志分类及各分类下全部日志文件 */
	@Get()
	list(@Query("category") category?: string) {
		if (category) {
			const cat = this.logs.assertCategory(category);
			return {
				category: cat,
				files: this.logs.listFiles(cat),
			};
		}
		return {
			categories: this.logs.listCategories(),
		};
	}

	/** 预览日志尾部内容 */
	@Get("preview")
	preview(@Query("category") category?: string, @Query("name") name?: string) {
		const cat = this.logs.assertCategory(category);
		return this.logs.previewFile(cat, name ?? "");
	}

	/** 下载单个原始 .log 文件 */
	@SkipTransform()
	@Get("download")
	download(
		@Query("category") category: string | undefined,
		@Query("name") name: string | undefined,
		@Res() res: Response,
	): void {
		const cat = this.logs.assertCategory(category);
		const cleanName = String(name ?? "").trim();
		const { content } = this.logs.readFile(cat, cleanName);
		this.logs.logOperation("download_log", `下载日志文件 ${cleanName}`, { category: cat, name: cleanName });
		res.setHeader("Content-Type", "text/plain; charset=utf-8");
		res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(cleanName)}"`);
		res.setHeader("Content-Length", String(content.length));
		res.send(content);
	}

	/** 删除单个或同分类多个日志文件（前端二次确认后调用） */
	@HttpCode(HttpStatus.OK)
	@Delete()
	remove(@Body() body?: DeleteLogsBody, @Query("category") qCat?: string, @Query("name") qName?: string) {
		const cat = this.logs.assertCategory(body?.category ?? qCat);
		const names = Array.isArray(body?.names)
			? body.names
			: body?.name
				? [body.name]
				: qName
					? [qName]
					: [];
		return this.logs.deleteFiles(cat, names);
	}

	/** 按单一分类多选打包导出 ZIP */
	@SkipTransform()
	@HttpCode(HttpStatus.OK)
	@Post("export-zip")
	exportZip(@Body() body: ExportZipBody, @Res() res: Response): void {
		const cat = this.logs.assertCategory(body?.category);
		const { filename, buffer } = this.logs.exportZip(cat, body?.names ?? []);
		res.setHeader("Content-Type", "application/zip");
		res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
		res.setHeader("Content-Length", String(buffer.length));
		res.send(buffer);
	}

	/** 记录前端用户显式触发的关键操作事件（例如导出 Markdown、应用代码修改、切换设置等） */
	@HttpCode(HttpStatus.OK)
	@Post("operation")
	recordOperation(@Body() body: RecordOperationBody) {
		const action = typeof body?.action === "string" && body.action.trim() ? body.action.trim().slice(0, 64) : "ui_action";
		const message = typeof body?.message === "string" && body.message.trim() ? body.message.trim().slice(0, 300) : action;
		this.logs.logOperation(action, message, body?.detail);
		return { ok: true };
	}
}
