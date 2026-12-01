import { readdirSync, watch, type FSWatcher } from "node:fs";
import type { IncomingMessage } from "node:http";
import type * as http from "node:http";
import * as path from "node:path";
import type { Socket } from "node:net";
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from "@nestjs/common";
import { WebSocket, WebSocketServer } from "ws";
import { appConfig } from "../../../config/app.config";
import { LspService } from "../../runtime-editor/lsp/lsp.service";

export interface WorkspaceChangeEvent {
	type: "workspace:changed";
	/** 发生变动的目录 key（至少包含根或父目录） */
	dirs: string[];
	/** 发生变动的文件 key 列表 */
	files: string[];
	/** 变更爆发时设为 true，提示前端做可见树刷新 */
	fullRefresh: boolean;
	ts: number;
}

const IGNORED_SEGMENTS = new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	"out",
	"coverage",
	".cache",
	".trae",
	".trae-html-share-packages",
	".screenshots",
	".mini-pi",
	".pi-agent",
	".vscode",
	".attachments",
	".DS_Store",
	"__pycache__",
	".idea",
	".venv",
	"venv",
	".next",
	".nuxt",
	".turbo",
	".pytest_cache",
]);

const DEBOUNCE_MS = 180;
const HEARTBEAT_MS = 25_000;
const MAX_EVENT_ITEMS = 60;

/**
 * 工作区实时监听与 WebSocket 广播服务：
 * - 监听磁盘文件/文件夹增删改（优先 recursive watch，不支持时自动降级目录监听）
 * - 去抖合并脉冲事件，经 /api/workspace/ws 实时推送到网页端
 * - 同步通知 LspService 做单文件增量更新
 */
@Injectable()
export class WorkspaceWatchService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger("WorkspaceWatch");
	private readonly root: string;
	private readonly rootKey: string;
	private wss: WebSocketServer | null = null;
	private attachedServer: http.Server | null = null;
	private watcher: FSWatcher | null = null;
	private fallbackDirWatchers = new Map<string, FSWatcher>();
	private heartbeatTimer: NodeJS.Timeout | null = null;
	private flushTimer: NodeJS.Timeout | null = null;
	private pendingFiles = new Set<string>();
	private pendingDirs = new Set<string>();
	private overflowBurst = false;
	private destroyed = false;

	private upgradeHandler = (req: IncomingMessage, socket: Socket, head: Buffer): void => {
		const rawUrl = req.url ?? "/";
		const pathname = rawUrl.split("?")[0];
		if (pathname !== "/api/workspace/ws" && pathname !== "/workspace/ws") return;
		if (!this.wss) {
			socket.destroy();
			return;
		}
		this.wss.handleUpgrade(req, socket, head, (ws) => {
			this.wss?.emit("connection", ws, req);
		});
	};

	constructor(@Optional() private readonly lsp?: LspService) {
		const config = appConfig();
		this.root = path.resolve(config.workspaceRoot);
		this.rootKey = `/${path.basename(this.root)}`;
	}

	onModuleInit(): void {
		this.startWatcher();
	}

	onModuleDestroy(): void {
		this.destroyed = true;
		if (this.flushTimer) clearTimeout(this.flushTimer);
		if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
		this.flushTimer = null;
		this.heartbeatTimer = null;

		try {
			this.watcher?.close();
		} catch {
			// 忽略关闭异常
		}
		this.watcher = null;
		for (const w of this.fallbackDirWatchers.values()) {
			try {
				w.close();
			} catch {
				// 忽略
			}
		}
		this.fallbackDirWatchers.clear();

		if (this.attachedServer) {
			this.attachedServer.off("upgrade", this.upgradeHandler);
			this.attachedServer = null;
		}
		if (this.wss) {
			for (const client of this.wss.clients) {
				try {
					client.terminate();
				} catch {
					// 忽略断开异常
				}
			}
			this.wss.close();
			this.wss = null;
		}
	}

	/** 挂载到 Nest 底层 HTTP Server，接管 /api/workspace/ws 握手升级 */
	attach(httpServer: http.Server): void {
		if (this.attachedServer === httpServer && this.wss) return;
		this.attachedServer = httpServer;
		const wss = new WebSocketServer({ noServer: true });
		this.wss = wss;

		const alive = new WeakMap<WebSocket, boolean>();
		wss.on("connection", (ws: WebSocket) => {
			alive.set(ws, true);
			ws.on("pong", () => alive.set(ws, true));
			ws.on("error", () => {
				// 防止单个坏连接抛出未捕获异常
			});
			this.safeSend(ws, {
				type: "workspace:ready",
				rootKey: this.rootKey,
				ts: Date.now(),
			});
		});

		httpServer.on("upgrade", this.upgradeHandler);

		this.heartbeatTimer = setInterval(() => {
			for (const client of wss.clients) {
				if (client.readyState !== WebSocket.OPEN) continue;
				if (alive.get(client) === false) {
					client.terminate();
					continue;
				}
				alive.set(client, false);
				try {
					client.ping();
				} catch {
					client.terminate();
				}
			}
		}, HEARTBEAT_MS);
		this.heartbeatTimer.unref();
		this.logger.log(`WebSocket 已挂载: /api/workspace/ws`);
	}

	/** 由 WorkspaceService 的写操作触发即时去抖通知 */
	emitLocalChange(fileKeys: string[], dirKeys: string[]): void {
		for (const key of fileKeys) {
			if (key) this.pendingFiles.add(key);
		}
		for (const key of dirKeys) {
			if (key) this.pendingDirs.add(key);
		}
		this.scheduleFlush();
	}

	private startWatcher(): void {
		try {
			this.watcher = watch(this.root, { recursive: true }, (_eventType, filename) => {
				this.handleFsEvent(typeof filename === "string" ? filename : "");
			});
			this.watcher.on("error", (err) => {
				this.logger.warn(`递归监听异常，尝试降级根监听: ${err.message}`);
				this.fallbackNonRecursiveWatch();
			});
			this.logger.log(`实时目录监听已启动: ${this.root}`);
		} catch (cause) {
			this.logger.warn(`平台不支持 recursive watch，降级根监听: ${cause instanceof Error ? cause.message : String(cause)}`);
			this.fallbackNonRecursiveWatch();
		}
	}

	private fallbackNonRecursiveWatch(): void {
		if (this.destroyed) return;
		try {
			this.watcher?.close();
		} catch {
			// 忽略
		}
		this.watcher = null;
		for (const w of this.fallbackDirWatchers.values()) {
			try {
				w.close();
			} catch {
				// 忽略
			}
		}
		this.fallbackDirWatchers.clear();

		// 按 BFS 遍历非忽略子目录（最多 300 个），避免不支持 recursive watch 的环境丢失深层变动
		const queue: string[] = [this.root];
		const MAX_FALLBACK_DIRS = 300;
		const attachDir = (dirAbs: string) => {
			if (this.destroyed || this.fallbackDirWatchers.has(dirAbs) || this.fallbackDirWatchers.size >= MAX_FALLBACK_DIRS) {
				return;
			}
			try {
				const relDir = path.relative(this.root, dirAbs).replace(/\\/g, "/");
				const w = watch(dirAbs, { recursive: false }, (_eventType, filename) => {
					const base = typeof filename === "string" ? filename : "";
					const combined = relDir ? (base ? `${relDir}/${base}` : relDir) : base;
					this.handleFsEvent(combined);
					// 若有新子目录出现，顺便补挂监听
					if (base) {
						const candidate = path.join(dirAbs, base);
						if (!this.fallbackDirWatchers.has(candidate)) {
							try {
								const entries = readdirSync(candidate);
								void entries;
								attachDir(candidate);
							} catch {
								// 非目录或已删除
							}
						}
					}
				});
				w.on("error", () => {
					this.fallbackDirWatchers.delete(dirAbs);
				});
				this.fallbackDirWatchers.set(dirAbs, w);
			} catch {
				// 忽略无权或已消失目录
			}
		};

		while (queue.length > 0 && this.fallbackDirWatchers.size < MAX_FALLBACK_DIRS) {
			const cur = queue.shift()!;
			attachDir(cur);
			try {
				const dirents = readdirSync(cur, { withFileTypes: true });
				for (const d of dirents) {
					if (!d.isDirectory() || IGNORED_SEGMENTS.has(d.name)) continue;
					queue.push(path.join(cur, d.name));
				}
			} catch {
				// 忽略
			}
		}
	}

	private handleFsEvent(rawRel: string): void {
		if (this.destroyed) return;
		const rel = rawRel.replace(/\\/g, "/").replace(/^\/+/, "");
		if (!rel) {
			this.pendingDirs.add(this.rootKey);
			this.scheduleFlush();
			return;
		}
		const segments = rel.split("/").filter(Boolean);
		if (segments.some((seg) => IGNORED_SEGMENTS.has(seg))) return;

		if (this.pendingFiles.size + this.pendingDirs.size >= MAX_EVENT_ITEMS) {
			this.overflowBurst = true;
			this.scheduleFlush();
			return;
		}

		const fullKey = `${this.rootKey}/${rel}`;
		const parentKey = segments.length > 1
			? `${this.rootKey}/${segments.slice(0, -1).join("/")}`
			: this.rootKey;
		const grandParentKey = segments.length > 2
			? `${this.rootKey}/${segments.slice(0, -2).join("/")}`
			: "";
		this.pendingFiles.add(fullKey);
		this.pendingDirs.add(parentKey);
		if (grandParentKey) this.pendingDirs.add(grandParentKey);
		this.scheduleFlush();
	}

	private scheduleFlush(): void {
		if (this.destroyed || this.flushTimer) return;
		this.flushTimer = setTimeout(() => {
			this.flushTimer = null;
			this.flush();
		}, DEBOUNCE_MS);
		this.flushTimer.unref();
	}

	private flush(): void {
		if (this.destroyed) return;
		const files = [...this.pendingFiles];
		const dirs = [...this.pendingDirs];
		const fullRefresh = this.overflowBurst || files.length + dirs.length >= MAX_EVENT_ITEMS;
		this.pendingFiles.clear();
		this.pendingDirs.clear();
		this.overflowBurst = false;

		if (!files.length && !dirs.length && !fullRefresh) return;

		const lspFiles = files.map((k) => this.stripRootPrefix(k)).filter(Boolean);
		const lspDirs = dirs.map((k) => this.stripRootPrefix(k)).filter(Boolean);
		this.lsp?.handleDiskEvents(lspFiles, lspDirs, fullRefresh);

		const event: WorkspaceChangeEvent = {
			type: "workspace:changed",
			dirs: dirs.length ? dirs : [this.rootKey],
			files,
			fullRefresh,
			ts: Date.now(),
		};
		this.broadcast(event);
	}

	private stripRootPrefix(key: string): string {
		if (key === this.rootKey) return "";
		return key.startsWith(`${this.rootKey}/`) ? key.slice(this.rootKey.length + 1) : key;
	}

	private broadcast(payload: unknown): void {
		if (!this.wss) return;
		const text = JSON.stringify(payload);
		for (const client of this.wss.clients) {
			if (client.readyState !== WebSocket.OPEN) continue;
			try {
				client.send(text);
			} catch {
				// 忽略单个发送失败
			}
		}
	}

	private safeSend(ws: WebSocket, payload: unknown): void {
		if (ws.readyState !== WebSocket.OPEN) return;
		try {
			ws.send(JSON.stringify(payload));
		} catch {
			// 忽略
		}
	}
}
