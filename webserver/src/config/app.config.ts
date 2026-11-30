import { existsSync } from "node:fs";
import * as path from "node:path";

/**
 * webserver 根目录：
 * 开发时 __dirname = <root>/src/config，构建后 = <root>/dist/config，向上两级都是工程根
 */
const projectRoot = path.resolve(__dirname, "../..");

/** 默认全局工作区：优先源码内的 resource/META-INF/target，独立部署 dist 时回退到 dist/resource/META-INF/target */
function resolveDefaultWorkspace(): string {
	const srcTarget = path.join(projectRoot, "src", "resource", "META-INF", "target");
	if (existsSync(path.join(projectRoot, "src"))) return srcTarget;
	return path.join(__dirname, "..", "resource", "META-INF", "target");
}

/**
 * 前端产物目录：优先取当前配置文件同级的 resource（打包后为 dist/resource），
 * 回退到源码目录 src/resource
 */
function resolvePublicDir(): string {
	const bundled = path.join(__dirname, "..", "resource");
	return existsSync(path.join(bundled, "index.html")) ? bundled : path.join(projectRoot, "src", "resource");
}

/** pi-agent 入口：优先取同级构建产物（dist/libs/pi-agent），其次工程内构建/源码副本 */
function resolveAgentEntry(): string {
	const candidates = [
		path.join(__dirname, "..", "libs", "pi-agent", "index.js"),
		path.join(projectRoot, "dist", "libs", "pi-agent", "index.js"),
		path.join(projectRoot, "src", "libs", "pi-agent", "index.js"),
	];
	return candidates.find((file) => existsSync(file)) ?? candidates[0];
}

export interface AppConfig {
	/** HTTP 端口，默认 8787（与 webui2 的 vite 代理一致） */
	port: number;
	/** 全局路由前缀 */
	globalPrefix: string;
	projectRoot: string;
	/** 全局工作区根，所有文件接口与 pi-agent 都以此为上界 */
	workspaceRoot: string;
	/** pi-agent 会话 / 统计 / 自定义模型数据目录 */
	dataDir: string;
	/** 前端构建产物目录，存在时由本服务静态托管 */
	publicDir: string;
	/** pi-agent 子进程端口 */
	agentPort: number;
	/** pi-agent 入口文件 */
	agentEntry: string;
	/** 是否以 demo 假模型启动 pi-agent */
	agentDemo: boolean;
}

export function appConfig(): AppConfig {
	return {
		port: Number(process.env.PORT ?? 8787),
		globalPrefix: process.env.GLOBAL_PREFIX ?? "api",
		projectRoot,
		workspaceRoot: path.resolve(process.env.WORKSPACE_ROOT ?? resolveDefaultWorkspace()),
		dataDir: path.resolve(process.env.PI_AGENT_DATA_DIR ?? path.join(projectRoot, ".pi-agent")),
		publicDir: path.resolve(process.env.PUBLIC_DIR ?? resolvePublicDir()),
		agentPort: Number(process.env.PI_AGENT_PORT ?? 7900),
		agentEntry: resolveAgentEntry(),
		agentDemo: process.env.PI_AGENT_DEMO === "1",
	};
}
