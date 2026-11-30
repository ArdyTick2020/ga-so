/**
 * 同步前端产物：webui2/dist → webserver/src/resource
 *
 * webserver 构建时由 nest-cli 的 assets 配置把 src/resource 原样拷进 dist/resource，
 * 运行时静态托管 dist/resource，所以前端产物必须落到 src/resource。
 * 只替换 index.html / assets 等构建产物，保留 resource/META-INF/target 工作区。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const webserverRoot = path.resolve(here, "..");
const source = path.resolve(webserverRoot, "..", "webui2", "dist");
const target = path.join(webserverRoot, "src", "resource");

/// 工作区必须保留，不允许被前端产物覆盖
const KEEP = new Set(["META-INF"]);

if (!existsSync(path.join(source, "index.html"))) {
	console.warn(`[sync-web] 未找到前端产物：${source}，先执行 webui2 的构建`);
	process.exit(0);
}

mkdirSync(target, { recursive: true });

// 清掉上一版前端产物：只删文件与 assets 目录，META-INF 里的工作区不动
for (const name of readdirSync(target)) {
	if (KEEP.has(name)) continue;
	const abs = path.join(target, name);
	const stat = statSync(abs);
	if (stat.isDirectory() && name === "assets") {
		rmSync(abs, { recursive: true, force: true });
		continue;
	}
	if (stat.isFile()) rmSync(abs, { force: true });
}

for (const name of readdirSync(source)) {
	if (KEEP.has(name)) continue;
	cpSync(path.join(source, name), path.join(target, name), { recursive: true });
}

// 兼容旧布局：清掉 public，避免两份产物混淆
const legacy = path.join(webserverRoot, "public");
if (existsSync(legacy)) rmSync(legacy, { recursive: true, force: true });

console.log(`[sync-web] ${source} → ${target}`);
