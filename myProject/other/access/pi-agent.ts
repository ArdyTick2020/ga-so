/**
 * pi-agent 进程入口：由 webserver 以子进程方式启动，只暴露 HTTP API。
 *
 * 用法:
 *   node index.js [--port 7900] [--host 127.0.0.1] [--cwd <dir>]
 *                 [--data-dir <dir>] [--model deepseek-chat] [--mode default] [--demo]
 *
 * 安全约定：cwd 即全局工作区根，同时作为沙箱根；工具与命令都不能越出该目录。
 * 就绪后向 stdout 打印 `[pi-agent] ready port=<n>`，供父进程等待。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createAgentApiServer } from "./api-server.ts";
import type { Mode } from "../../framework/kernel/modes.ts";

interface PiAgentArgs {
	port: number;
	host: string;
	cwd: string;
	dataDir: string;
	modelId?: string;
	mode: Mode;
	demo: boolean;
}

function parseArgs(argv: string[]): PiAgentArgs {
	const args: PiAgentArgs = {
		port: Number(process.env.PI_AGENT_PORT ?? 7900),
		host: process.env.PI_AGENT_HOST ?? "127.0.0.1",
		cwd: process.cwd(),
		dataDir: "",
		mode: "default",
		demo: process.env.PI_AGENT_DEMO === "1",
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--demo") args.demo = true;
		else if (a === "--port" && argv[i + 1]) args.port = Number(argv[++i]);
		else if (a === "--host" && argv[i + 1]) args.host = argv[++i];
		else if (a === "--model" && argv[i + 1]) args.modelId = argv[++i];
		else if (a === "--cwd" && argv[i + 1]) args.cwd = argv[++i];
		else if (a === "--data-dir" && argv[i + 1]) args.dataDir = argv[++i];
		else if (a === "--mode" && argv[i + 1]) args.mode = argv[++i] as Mode;
	}
	args.cwd = path.resolve(args.cwd);
	if (!args.dataDir) args.dataDir = path.join(args.cwd, ".mini-pi");
	args.dataDir = path.resolve(args.dataDir);
	return args;
}

async function main() {
	const args = parseArgs(process.argv.slice(2));

	// 工作区与数据目录缺失时自动创建，避免首启失败
	fs.mkdirSync(args.cwd, { recursive: true });
	fs.mkdirSync(args.dataDir, { recursive: true });

	const api = await createAgentApiServer({
		port: args.port,
		host: args.host,
		demo: args.demo,
		modelId: args.modelId,
		mode: args.mode,
		cwd: args.cwd,
		dataDir: args.dataDir,
		// 沙箱根 = 工作区根：读写与命令都不能越出这一层
		sandboxRoot: args.cwd,
	});

	console.log(`[pi-agent] ready port=${api.port} cwd=${args.cwd} demo=${args.demo} mode=${api.runtime.mode}`);

	const shutdown = () => {
		void api.close().then(() => process.exit(0));
	};
	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);
}

main().catch((err) => {
	console.error("[pi-agent] 启动失败:", err);
	process.exit(1);
});
