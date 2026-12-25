/**
 * mini-pi Web UI 服务器：静态托管 webui/ + SSE 流式 agent 接口。
 *
 * 用法:
 *   npx tsx src/server.ts [--demo] [--port 7777] [--model deepseek-chat]
 *                          [--mode default] [--cwd <dir>] [--data-dir <dir>]
 *
 * 接口实现集中在 api-server.ts；这里只负责参数解析与 webui 静态托管。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as http from "node:http";
import { fileURLToPath } from "node:url";
import { createAgentApiServer } from "./api-server.ts";
import type { Mode } from "../../framework/kernel/modes.ts";

interface ServerArgs {
	port: number;
	demo: boolean;
	modelId?: string;
	cwd: string;
	dataDir: string;
	mode: Mode;
}

function parseArgs(argv: string[]): ServerArgs {
	const args: ServerArgs = { port: 7777, demo: false, cwd: process.cwd(), dataDir: "", mode: "default" };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--demo") args.demo = true;
		else if (a === "--port" && argv[i + 1]) args.port = Number(argv[++i]);
		else if (a === "--model") args.modelId = argv[++i];
		else if (a === "--cwd" && argv[i + 1]) args.cwd = argv[++i];
		else if (a === "--data-dir" && argv[i + 1]) args.dataDir = argv[++i];
		else if (a === "--mode" && argv[i + 1]) args.mode = argv[++i] as Mode;
		else if (a === "-h" || a === "--help") {
			console.log(`mini-pi web server
  --demo          内置假模型（不联网、不要 key）
  --port <n>      监听端口，默认 7777
  --model <id>    deepseek-chat | deepseek-reasoner
  --mode <m>      default | plan | review
  --cwd <dir>     工作目录，默认当前目录
  --data-dir <dir> 数据目录，默认 <cwd>/.mini-pi
环境变量: DEEPSEEK_API_KEY`);
			process.exit(0);
		}
	}
	if (!args.dataDir) args.dataDir = path.join(args.cwd, ".mini-pi");
	return args;
}

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".vue": "text/plain; charset=utf-8",
};

/** webui 静态托管：只允许访问 webuiDir 内的文件 */
function createStaticHandler(webuiDir: string) {
	return (req: http.IncomingMessage, res: http.ServerResponse, urlPath: string) => {
		const rel = urlPath === "/" ? "index.html" : decodeURIComponent(urlPath.slice(1));
		const file = path.normalize(path.join(webuiDir, rel));
		if (!file.startsWith(webuiDir)) {
			res.writeHead(403).end("Forbidden");
			return;
		}
		fs.readFile(file, (err, buf) => {
			if (err) {
				res.writeHead(404).end("Not Found");
				return;
			}
			res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream" });
			res.end(buf);
		});
	};
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const webuiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../webui");

	const api = await createAgentApiServer({
		port: args.port,
		demo: args.demo,
		modelId: args.modelId,
		cwd: args.cwd,
		dataDir: args.dataDir,
		mode: args.mode,
		handleStatic: createStaticHandler(webuiDir),
	});

	console.log(`mini-pi web ui → http://localhost:${api.port}`);
	console.log(
		`  模式: ${args.demo ? "demo（假模型，不联网）" : "deepseek（需 DEEPSEEK_API_KEY）"} · agent mode: ${api.runtime.mode} · cwd: ${args.cwd}`,
	);

	const shutdown = () => {
		void api.close().then(() => process.exit(0));
	};
	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);
}

main().catch((err) => {
	console.error("启动失败:", err);
	process.exit(1);
});
