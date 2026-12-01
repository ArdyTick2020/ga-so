import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import * as http from "node:http";
import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from "@nestjs/common";
import type { Response } from "express";
import { appConfig } from "../../../config/app.config";
import { AppException } from "../../../common/errors";

const READY_TIMEOUT_MS = 30_000;
const READY_INTERVAL_MS = 250;
const AGENT_REQUEST_TIMEOUT_MS = 90_000;

/**
 * pi-agent 子进程管理 + 反向代理。
 * 支持异常退出自动拉起恢复与长连接心跳保活。
 */
@Injectable()
export class AgentService implements OnApplicationBootstrap, OnApplicationShutdown {
	private readonly logger = new Logger("pi-agent");
	private readonly config = appConfig();
	private child: ChildProcess | null = null;
	private ready = false;
	private stopping = false;
	private starting: Promise<void> | null = null;
	private restartTimer: NodeJS.Timeout | null = null;

	async onApplicationBootstrap(): Promise<void> {
		await this.start();
	}

	async onApplicationShutdown(): Promise<void> {
		this.stopping = true;
		if (this.restartTimer) {
			clearTimeout(this.restartTimer);
			this.restartTimer = null;
		}
		this.stop();
	}

	isReady(): boolean {
		return this.ready;
	}

	private async start(): Promise<void> {
		if (this.child || this.stopping) return;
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
			if (!this.stopping) {
				this.logger.error(`pi-agent 意外退出 code=${code} signal=${signal ?? "-"}，2 秒后自动尝试重启`);
				if (!this.restartTimer) {
					this.restartTimer = setTimeout(() => {
						this.restartTimer = null;
						void this.start().catch((err) => {
							this.logger.warn(`pi-agent 自动重启失败: ${err instanceof Error ? err.message : String(err)}`);
						});
					}, 2000);
					this.restartTimer.unref();
				}
			}
		});

		this.starting = this.waitReady();
		await this.starting;
	}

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
					}, 15_000);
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
					timeout: AGENT_REQUEST_TIMEOUT_MS,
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
