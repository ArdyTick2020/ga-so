import { Body, Controller, Get, HttpCode, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { SkipTransform } from "../../../common/skip-transform.decorator";
import { UploadService } from "./upload.service";

/** 图片附件接口 */
@Controller("upload")
export class UploadController {
	constructor(private readonly upload: UploadService) {}

	/** 上传图片（JSON + dataURL，避开 multipart 依赖） */
	@Post()
	@HttpCode(200)
	save(@Body() body: { name?: string; dataUrl?: string }) {
		return this.upload.saveImage(body ?? {});
	}

	/** 读取图片用于预览：直出二进制，跳过统一信封 */
	@Get()
	@SkipTransform()
	async read(@Query("path") path: string | undefined, @Res() res: Response): Promise<void> {
		const { buffer, mime } = await this.upload.readImage(path);
		res.setHeader("Content-Type", mime);
		res.setHeader("Cache-Control", "private, max-age=86400");
		res.send(buffer);
	}
}
