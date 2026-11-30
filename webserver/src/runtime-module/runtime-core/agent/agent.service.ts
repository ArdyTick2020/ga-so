import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import * as http from "node:http";
import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from "@nestjs/common";
import type { Response } from "express";
import { appConfig } from "../../../config/app.config";
import { AppException } from "../../../common/errors";

/// 启动就绪等待上限：模型注册与 MCP 连接都在启动阶段完成
const READY_TIMEOUT_MS = 30_000;
const READY_INTERVAL_MS = 250;

/**
 * pi-agent 子进程管理 + 反向代理。
 *
 * - 随 Nest 启动拉起一个独立的 node 进程（webserver/src/libs/pi-agent）
 * - 转发 /api/agent/* 到子进程的 /api/*
 * - SSE 事件流原样透传，不做任何缓冲
 */
@Injectable()
export class AgentService implements OnApplicationBootstrap, OnApplicationShutdown {
	private readonly logger = new Logger("pi-agent");
	private readonly config = appConfig();
	private child: ChildProcess | null = null;
	private ready = false;
	private starting: Promise<void> | null = null;

	async onApplicationBootstrap(): Promise<void> {
		await this.start();
	}

	async onApplicationShutdown(): Promise<void> {
		this.stop();
	}

	/** 子进程是否已就绪 */
	isReady(): boolean {
		return this.ready;
	}

	/** 启动子进程：入口缺失时只告警，不阻断主服务 */
	private async start(): Promise<void> {
		if (this.child) return;
		if (!existsSync(this.config.agentEntry)) {
			this.logger.warn(`未找到 pi-agent 入口（${this.config.agentEntry}），执行 npm run build:agent 后重启`);
			return;
		}

		mkdirSync(this.config.workspaceRoot, { recursive: true });
		mkdirSync(this.config.dataDir, { recursive: true });

		const args = [
			this.config.agentEntry,
			"--port",
			String(this.config.agentPort),
			"--host",
			"127.0.0.1",
			"--cwd",
			this.config.workspaceRoot,
			"--data-dir",
			this.config.dataDir,
		];
		if (this.config.agentDemo) args.push("--demo");

		const child = spawn(process.execPath, args, {
			cwd: this.config.workspaceRoot,
			env: { ...process.env, PI_AGENT_PORT: String(this.config.agentPort) },
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		});
		this.child = child;

		child.stdout?.on("data", (chunk: Buffer) => {
			const text = chunk.toString("utf8").trim();
			if (text) this.logger.log(text);
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			const text = chunk.toString("utf8").trim();
			if (text) this.logger.error(text);
		});
		child.on("exit", (code, signal) => {
			this.ready = false;
			this.child = null;
			this.starting = null;
			if (code !== 0 && code !== null) {
				this.logger.error(`pi-agent 退出 code=${code} signal=${signal ?? "-"}`);
			}
		});

		this.starting = this.waitReady();
		await this.starting;
	}

	/** 轮询 /api/state，直到子进程可用或超时 */
	private async waitReady(): Promise<void> {
		const deadline = Date.now() + READY_TIMEOUT_MS;
		while (Date.now() < deadline) {
			if (!this.child) throw AppException.unavailable("pi-agent 进程已退出，请查看日志");
			try {
				await this.rawRequest("GET", "/api/state");
				this.ready = true;
				this.logger.log(`已就绪 http://127.0.0.1:${this.config.agentPort} · 工作区 ${this.config.workspaceRoot}`);
				return;
			} catch {
				await new Promise((resolve) => setTimeout(resolve, READY_INTERVAL_MS));
			}
		}
		throw AppException.unavailable("pi-agent 启动超时");
	}

	/** 关停子进程：先 SIGTERM，宽限期后强制结束 */
	private stop(): void {
		const child = this.child;
		if (!child) return;
		this.ready = false;
		this.child = null;
		try {
			child.kill("SIGTERM");
			const timer = setTimeout(() => {
				if (!child.killed) child.kill("SIGKILL");
			}, 3000);
			timer.unref();
		} catch (cause) {
			this.logger.warn(`结束 pi-agent 失败: ${cause instanceof Error ? cause.message : String(cause)}`);
		}
	}

	/** 确保子进程可用 */
	async ensureReady(): Promise<void> {
		if (this.ready) return;
		if (this.starting) {
			await this.starting;
			if (this.ready) return;
		}
		if (!this.child) await this.start();
		if (!this.ready && this.starting) await this.starting;
		if (!this.ready) throw AppException.unavailable("pi-agent 尚未就绪");
	}

	/** 转发 JSON 接口：子进程的业务错误按要求转成统一异常 */
	async forward<T>(method: string, path: string, body?: unknown): Promise<T> {
		await this.ensureReady();
		const { status, text } = await this.rawRequest(method, `/api${path}`, body);
		let parsed: unknown = null;
		if (text) {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = text;
			}
		}
		if (status >= 400) {
			const message =
				parsed && typeof parsed === "object" && "error" in parsed
					? String((parsed as { error?: string }).error ?? "pi-agent 请求失败")
					: `pi-agent 返回 ${status}`;
			throw new AppException(status, message);
		}
		return parsed as T;
	}

	/** SSE 透传：子进程的 text/event-stream 直接写回浏览器，附带心跳保活防止 Node 默认超时断开 */
	async pipeEvents(res: Response): Promise<void> {
		await this.ensureReady();
		await new Promise<void>((resolve) => {
			res.socket?.setTimeout(0);
			let heartbeat: NodeJS.Timeout | null = null;
			const stopHeartbeat = () => {
				if (heartbeat) {
					clearInterval(heartbeat);
					heartbeat = null;
				}
			};
			const upstream = http.get(
				{ host: "127.0.0.1", port: this.config.agentPort, path: "/api/events", headers: { Accept: "text/event-stream" } },
				(incoming) => {
					res.writeHead(incoming.statusCode ?? 200, {
						"Content-Type": "text/event-stream; charset=utf-8",
						"Cache-Control": "no-cache, no-transform",
						Connection: "keep-alive",
						"X-Accel-Buffering": "no",
					});
					res.flushHeaders();
					heartbeat = setInterval(() => {
						if (!res.writableEnded) res.write(": ping\n\n");
					}, 25_000);
					heartbeat.unref();
					incoming.pipe(res);
					incoming.on("end", () => {
						stopHeartbeat();
						res.end();
						resolve();
					});
					incoming.on("error", () => {
						stopHeartbeat();
						res.end();
						resolve();
					});
				},
			);
			upstream.on("error", (err) => {
				stopHeartbeat();
				if (!res.headersSent) {
					res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
				}
				res.write(`event: proxy_error\ndata: ${JSON.stringify({ message: err.message })}\n\n`);
				res.end();
				resolve();
			});
			res.on("close", () => {
				stopHeartbeat();
				upstream.destroy();
				resolve();
			});
		});
	}

	/** 原始 HTTP 调用：不做错误映射，供就绪探测与转发共用 */
	private rawRequest(
		method: string,
		path: string,
		body?: unknown,
	): Promise<{ status: number; text: string }> {
		return new Promise((resolve, reject) => {
			const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), "utf8");
			const req = http.request(
				{
					host: "127.0.0.1",
					port: this.config.agentPort,
					path,
					method,
					headers: {
						...(payload ? { "Content-Type": "application/json; charset=utf-8", "Content-Length": payload.length } : {}),
						Accept: "application/json",
					},
					timeout: 30_000,
				},
				(res) => {
					const chunks: Buffer[] = [];
					res.on("data", (chunk: Buffer) => chunks.push(chunk));
					res.on("end", () => {
						resolve({ status: res.statusCode ?? 500, text: Buffer.concat(chunks).toString("utf8") });
					});
				},
			);
			req.on("timeout", () => {
				req.destroy(new Error("pi-agent 请求超时"));
			});
			req.on("error", reject);
			if (payload) req.write(payload);
			req.end();
		});
	}
}
