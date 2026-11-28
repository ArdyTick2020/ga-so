import { Module } from "@nestjs/common";
import { UploadController } from "./upload.controller";
import { UploadService } from "./upload.service";

/** 图片附件模块：上传 + 预览 */
@Module({
	controllers: [UploadController],
	providers: [UploadService],
})
export class UploadModule {}
