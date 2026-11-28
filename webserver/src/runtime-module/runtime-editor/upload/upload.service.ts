import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Injectable, Logger } from "@nestjs/common";
import { appConfig } from "../../../config/app.config";
import { AppException } from "../../../common/errors";

/** 允许上传的图片类型 */
const ALLOWED_MIME: Record<string, string> = {
	"image/png": ".png",
	"image/jpeg": ".jpg",
	"image/webp": ".webp",
	"image/gif": ".gif",
};

/** 单图上限：8MB，超过直接拒绝，避免拖垮会话与模型请求 */
const MAX_BYTES = 8 * 1024 * 1024;

/** 附件目录保留数量：超出后按时间清理最旧文件 */
const MAX_FILES = 60;

/** 上传结果：前端用它做缩略图与传给模型 */
export interface UploadResult {
	ok: true;
	/** 业务 key，如 /target/.attachments/20261125-1.png */
	key: string;
	/** 相对工作区路径，给模型看 */
	path: string;
	/** 原始文件名 */
	name: string;
	mime: string;
	size: number;
	/** 预览地址，可直接放 img src */
	url: string;
}

/**
 * 图片附件服务：
 * - 只接受 dataURL 形式的图片，落盘到工作区 .attachments（不进入资源管理器）
 * - 返回可直接预览的 url 与相对路径，模型侧按相对路径引用
 */
@Injectable()
export class UploadService {
	private readonly logger = new Logger("Upload");
	private readonly root = path.resolve(appConfig().workspaceRoot);
	private readonly dir = path.join(this.root, ".attachments");

	/** 保存图片：解析 dataURL → 校验 → 写盘 → 清理超额文件 */
	async saveImage(body: { name?: string; dataUrl?: string }): Promise<UploadResult> {
		const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
		const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
		if (!match) throw AppException.badRequest("仅支持 base64 编码的图片 dataURL");

		const mime = match[1].toLowerCase();
		const ext = ALLOWED_MIME[mime];
		if (!ext) throw AppException.badRequest(`不支持的图片类型：${mime}（支持 png/jpeg/webp/gif）`);

		const buffer = Buffer.from(match[2].replace(/\s/g, ""), "base64");
		if (!buffer.length) throw AppException.badRequest("图片内容为空");
		if (buffer.length > MAX_BYTES) throw AppException.badRequest("图片超过 8MB 上限");

		await fs.mkdir(this.dir, { recursive: true });
		const safeBase = sanitizeName(body.name) || "image";
		const stamp = timestamp();
		const fileName = `${stamp}-${safeBase.replace(/\.[^.]+$/, "")}${ext}`;
		const abs = path.join(this.dir, fileName);
		await fs.writeFile(abs, buffer);

		await this.prune();
		const relative = `.attachments/${fileName}`;
		this.logger.log(`图片已保存：${relative}（${(buffer.length / 1024).toFixed(0)}KB）`);
		return {
			ok: true,
			key: `/${path.basename(this.root)}/${relative}`,
			path: relative,
			name: fileName,
			mime,
			size: buffer.length,
			url: `/api/upload?path=${encodeURIComponent(relative)}`,
		};
	}

	/** 读取图片二进制：只允许 .attachments 下的图片，防目录穿越 */
	async readImage(relative?: string): Promise<{ buffer: Buffer; mime: string }> {
		const clean = (relative ?? "").replace(/\\/g, "/").replace(/^\.\/+/, "");
		if (!clean || clean.includes("..") || !clean.startsWith(".attachments/")) {
			throw AppException.badRequest("非法的附件路径");
		}
		const abs = path.resolve(this.root, clean);
		if (!abs.startsWith(path.resolve(this.dir) + path.sep)) throw AppException.badRequest("非法的附件路径");
		const ext = path.extname(abs).toLowerCase();
		const mime = ext === ".png" ? "image/png"
			: ext === ".jpg" || ext === ".jpeg" ? "image/jpeg"
				: ext === ".webp" ? "image/webp"
					: ext === ".gif" ? "image/gif" : "";
		if (!mime) throw AppException.badRequest("非图片附件");
		try {
			return { buffer: await fs.readFile(abs), mime };
		} catch {
			throw AppException.notFound("附件不存在");
		}
	}

	/** 清理超额附件：只保留最新 MAX_FILES 个，删除失败不影响上传结果 */
	private async prune(): Promise<void> {
		try {
			const entries = await fs.readdir(this.dir);
			if (entries.length <= MAX_FILES) return;
			const stats = await Promise.all(entries.map(async (name) => {
				const abs = path.join(this.dir, name);
				const stat = await fs.stat(abs).catch(() => null);
				return { abs, time: stat?.mtimeMs ?? 0 };
			}));
			stats.sort((a, b) => a.time - b.time);
			for (const item of stats.slice(0, stats.length - MAX_FILES)) {
				await fs.rm(item.abs, { force: true });
			}
		} catch {
			// 清理失败不阻断主流程
		}
	}
}

/** 文件名净化：只留字母数字与 - _，避免中文/空格/路径字符进磁盘 */
function sanitizeName(raw?: string): string {
	const base = path.basename(String(raw ?? "")).replace(/[^\w.-]+/g, "_").replace(/^_+/, "");
	return base.slice(0, 60);
}

/** 时间戳：精确到秒 + 随机尾号，保证并发不撞名 */
function timestamp(): string {
	const now = new Date();
	const pad = (value: number): string => String(value).padStart(2, "0");
	return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}${Math.random().toString(36).slice(2, 5)}`;
}
