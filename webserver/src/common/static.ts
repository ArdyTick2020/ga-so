import { existsSync } from "node:fs";
import * as path from "node:path";
import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, Response } from "express";

/** 静态资源可用的扩展名：只放行真实文件，避免把 /api 之类的路径当文件找 */
const ASSET_EXTENSIONS = new Set([
	".html",
	".js",
	".mjs",
	".css",
	".json",
	".svg",
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".ico",
	".woff",
	".woff2",
	".ttf",
	".map",
]);

/**
 * 托管 webui2 构建产物并做 SPA 回退：
 * - 命中真实文件 → 直接返回
 * - 其它 GET（非 /api）→ 返回 index.html，交给前端路由
 * @param app Nest 应用
 * @param publicDir 前端产物目录
 */
export function mountWebUi(app: NestExpressApplication, publicDir: string): void {
	const logger = new Logger("Static");
	if (!existsSync(path.join(publicDir, "index.html"))) {
		logger.warn(`未找到前端产物（${publicDir}），仅提供 API；执行 npm run build:web 可同步 webui2/dist`);
		return;
	}

	app.useStaticAssets(publicDir, { index: false });

	app.use((req: Request, res: Response, next: NextFunction) => {
		if (req.method !== "GET" && req.method !== "HEAD") return next();
		if (req.path.startsWith("/api")) return next();
		if (ASSET_EXTENSIONS.has(path.extname(req.path).toLowerCase())) return next();
		res.sendFile(path.join(publicDir, "index.html"));
	});

	logger.log(`前端静态托管: ${publicDir}`);
}
