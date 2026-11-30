/**
 * mini-pi 的 HTTP API 服务（不含静态资源托管）。
 *
 * 同一套接口同时供两种进程使用：
 * - `server.ts`      → 旧的 Web UI 服务（API + 静态托管 webui/）
 * - `pi-agent.ts`    → 作为 webserver 的子进程运行，只暴露 API，并强制沙箱根
 *
 * 接口：
 *   GET  /api/state   → 当前模型 / 模式 / 忙碌状态 / 历史消息 / 统计
 *   GET  /api/events  → SSE 事件流（delta / tool_start / tool_end / turn_end / ...）
 *   POST /api/prompt  → { text, images?, imagePaths?, mode? } 启动一轮对话（busy 时 409）
 *   POST /api/abort   → 中止当前轮
 *   POST /api/mode    → { mode: "chat" | "agent" } 切换只读 / 可写工作模式
 *   GET  /api/stats   → 会话用量与缓存记账
 *   POST /api/rewind  → { seq, text? } 撤回并可选重发
 *   POST /api/confirm → { ok } 回应目录信任确认
 *   POST /api/model   → { modelId?, thinkingLevel? } 切换模型
 *   GET/POST/PUT/DELETE /api/models/custom → 自定义模型 CRUD
 */
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { buildAgent, type MiniPiRuntime } from "./agent-factory.ts";
import type { Mode } from "./modes.ts";
import {
	loadCustomModels,
	saveCustomModels,
	syncCustomProviders,
	customProviderId,
	type CustomModelEntry,
} from "./custom-models.ts";

export interface AgentApiServerOptions {
	/** 监听端口，0 表示由系统分配 */
	port: number;
	/** 监听地址，默认 127.0.0.1 */
	host?: string;
	demo: boolean;
	modelId?: string;
	mode?: Mode;
	/** 工作目录：工具执行的 cwd */
	cwd: string;
	/** 数据目录：会话、统计、自定义模型、信任记录 */
	dataDir: string;
	/** 沙箱根：设置后工具无法读写该目录之外的内容 */
	sandboxRoot?: string;
	/** 非 /api 的 GET 请求交给它处理（旧 Web UI 静态托管用） */
	handleStatic?: (req: http.IncomingMessage, res: http.ServerResponse, urlPath: string) => void;
	/** 服务就绪回调：实际端口 */
	onReady?: (port: number) => void;
}

export interface AgentApiServer {
	runtime: MiniPiRuntime;
	server: http.Server;
	/** 实际监听端口 */
	port: number;
	close(): Promise<void>;
}

/** 把 AgentMessage[] 压成前端需要的轻量结构；user 消息带全局序号 seq（撤回/删除定位用） */
function serializeMessages(messages: any[]): unknown[] {
	let userSeq = -1;
	return messages
		.filter((m) => m.role !== "system")
		.map((m) => {
			const timestamp = typeof m.timestamp === "number" ? m.timestamp : Date.now();
			if (m.role === "user") {
				userSeq += 1;
				const text =
					typeof m.content === "string"
						? m.content
						: (m.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join(" ");
				return { role: "user", text, seq: userSeq, timestamp };
			}
			if (m.role === "assistant") {
				const parts = (m.content ?? [])
					.map((c: any) => {
						if (c.type === "text") return { type: "text", text: c.text };
						if (c.type === "thinking") return { type: "thinking", text: c.thinking ?? "" };
						if (c.type === "toolCall") return { type: "toolCall", name: c.name, arguments: c.arguments };
						return null;
					})
					.filter(Boolean);
				return { role: "assistant", parts, errorMessage: m.errorMessage ?? null, timestamp };
			}
			if (m.role === "toolResult") {
				const text = (m.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
				return { role: "toolResult", toolName: m.toolName ?? (m as any).toolCallId ?? "tool", text, isError: !!m.isError, timestamp };
			}
			return null;
		})
		.filter(Boolean);
}

/** 读取请求体（上限 20MB，与文件接口保持一致） */
function readBody(req: http.IncomingMessage): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		req.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > 20 * 1024 * 1024) {
				reject(new Error("请求体过大"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => resolve(Buffer.concat(chunks)));
		req.on("error", reject);
	});
}

/** 统一 JSON 输出 */
function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
	res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
	res.end(JSON.stringify(payload));
}

/** 解析 JSON 请求体，空体按 {} 处理 */
async function readJson(req: http.IncomingMessage): Promise<any> {
	const raw = (await readBody(req)).toString("utf8").trim();
	if (!raw) return {};
	try {
		return JSON.parse(raw);
	} catch {
		throw new Error("请求体不是合法 JSON");
	}
}

/** 校验自定义模型条目 */
function invalidEntry(e: any): string | null {
	if (!e || typeof e.id !== "string" || !String(e.id).trim()) return "模型 ID 不能为空";
	if (!/^[A-Za-z0-9._:-]+$/.test(String(e.id).trim())) return "模型 ID 只能包含字母、数字和 . _ : -";
	if (typeof e.baseUrl !== "string" || !String(e.baseUrl).trim()) return "Base URL 不能为空";
	return null;
}

/** 规范化条目：去空白、可选字段仅在设置时写入 */
function normalizeEntry(e: any): CustomModelEntry {
	return {
		id: String(e.id).trim(),
		name: e.name ? String(e.name).trim() : undefined,
		baseUrl: String(e.baseUrl).trim(),
		apiKey: e.apiKey ? String(e.apiKey) : undefined,
		contextWindow: Number(e.contextWindow) > 0 ? Number(e.contextWindow) : undefined,
		maxTokens: Number(e.maxTokens) > 0 ? Number(e.maxTokens) : undefined,
		reasoning: !!e.reasoning,
		vision: !!e.vision,
	};
}

/**
 * 创建并启动 API 服务
 * @param options 端口、模式、工作目录、数据目录与沙箱根
 * @returns 服务句柄（含运行时，便于测试与关停）
 */
export async function createAgentApiServer(options: AgentApiServerOptions): Promise<AgentApiServer> {
	const cwd = path.resolve(options.cwd);
	const host = options.host ?? "127.0.0.1";

	// 信任确认：经 SSE 发给前端，等 POST /api/confirm 回应
	let pendingConfirm: ((ok: boolean) => void) | null = null;
	const confirmCb = (msg: string) =>
		new Promise<boolean>((resolve) => {
			pendingConfirm = resolve;
			broadcast("confirm_request", { message: msg });
		});

	const runtime: MiniPiRuntime = await buildAgent({
		cwd,
		dataDir: options.dataDir,
		demo: options.demo,
		modelId: options.modelId,
		mode: options.mode,
		sandboxRoot: options.sandboxRoot,
		confirm: confirmCb,
	});
	const { agent, stats, store } = runtime;

	let busy = false;

	// 工具集快照：chat 模式保留只读工具（read / ls / grep），切回 agent 时恢复全量
	const fullTools = agent.state.tools.slice();
	const READ_ONLY_NAMES = new Set(["read", "ls", "grep"]);
	const chatTools = fullTools.filter((tool: any) => READ_ONLY_NAMES.has(tool.name));
	const fullSystemPrompt = agent.state.systemPrompt;
	const chatSystemPrompt = `${fullSystemPrompt}\n\n# 当前模式：聊天（只读）\n- 你的任务是回答问题、解释代码、给出修改建议。\n- 禁止调用任何写入类工具（write / edit / bash），不要修改用户文件。\n- 需要确认代码结构或检索位置时可用 ls / grep / read 工具。\n- 需要改动时，用带目标文件路径的代码块（如 \`\`\`ts:src/app.ts 或 \`\`\`diff:src/app.ts）给出建议，并提示用户可直接点击「应用」或切到 Agent 模式执行。\n- 引用文件位置时请使用相对路径加行号（如 \`src/app.ts:10-25\`），方便用户点击跳转。`;
	let agentMode: "agent" | "chat" = runtime.mode === "plan" ? "chat" : "agent";

	/** 应用工作模式：chat 只读，agent 全量；systemPrompt 落在首条 system 消息上 */
	function applyMode(next: "agent" | "chat"): void {
		agentMode = next === "chat" ? "chat" : "agent";
		agent.state.tools = agentMode === "chat" ? chatTools.slice() : fullTools.slice();
		const prompt = agentMode === "chat" ? chatSystemPrompt : fullSystemPrompt;
		const messages = agent.state.messages as any[];
		const head = messages[0];
		if (head?.role === "system") {
			head.content = prompt;
		} else {
			messages.unshift({ role: "system", content: prompt, timestamp: 0 });
		}
		broadcast("mode_changed", { agentMode });
	}
	const clients = new Set<http.ServerResponse>();

	function broadcast(event: string, data: unknown) {
		const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
		for (const res of clients) res.write(payload);
	}

	function listAvailableModels() {
		return runtime.models.getModels().map((m: any) => ({
			id: m.id,
			name: m.name,
			provider: m.provider,
			custom: String(m.provider).startsWith("custom:"),
			vision: Array.isArray(m.input) && m.input.includes("image"),
		}));
	}

	function currentModelLabel() {
		return `${agent.state.model.provider}/${agent.state.model.id}`;
	}

	function publishModelsChanged() {
		broadcast("models_changed", {
			availableModels: listAvailableModels(),
			customModels: loadCustomModels(options.dataDir),
		});
	}

	// agent 事件 → SSE
	agent.subscribe((event: any) => {
		switch (event.type) {
			case "message_update": {
				const ame = event.assistantMessageEvent;
				if (ame?.type === "text_delta" && ame.delta) broadcast("delta", { text: ame.delta });
				else if (ame?.type === "thinking_delta" && ame.delta) broadcast("thinking_delta", { text: ame.delta });
				break;
			}
			case "tool_execution_start": {
				const toolName = String(event.toolName ?? "");
				const args = (event.args ?? {}) as Record<string, unknown>;
				const extra: Record<string, unknown> = {};
				// 写类工具在真正执行前把原文带给前端，避免前端异步读取时已被覆盖
				if ((toolName === "write" || toolName === "edit") && typeof args.path === "string") {
					const target = path.isAbsolute(args.path)
						? args.path
						: path.resolve(options.cwd, args.path);
					try {
						extra.before = fs.readFileSync(target, "utf8");
						extra.exists = true;
					} catch {
						extra.before = "";
						extra.exists = false;
					}
				}
				broadcast("tool_start", { toolName, args, ...extra });
				break;
			}
			case "tool_execution_end":
				broadcast("tool_end", {
					toolName: event.toolName,
					isError: event.isError,
					durationMs: event.durationMs ?? 0,
				});
				break;
			case "turn_end":
				broadcast("turn_end", { messages: serializeMessages(agent.state.messages) });
				break;
		}
	});

	/** 当前模型是否接受图片输入：前端据此决定是否上传二进制 */
	function supportsVision(): boolean {
		const input = agent.state.model.input as unknown;
		return Array.isArray(input) && input.includes("image");
	}

	async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: string): Promise<boolean> {
		if (url === "/api/state" && req.method === "GET") {
			sendJson(res, 200, {
				demo: options.demo,
				model: currentModelLabel(),
				modelId: agent.state.model.id,
				availableModels: listAvailableModels(),
				customModels: loadCustomModels(options.dataDir),
				thinkingLevel: agent.state.thinkingLevel ?? "off",
				vision: supportsVision(),
				mode: runtime.mode,
				agentMode,
				busy,
				mcpErrors: runtime.mcpErrors,
				messages: serializeMessages(agent.state.messages),
				stats: stats.summary(),
				cwd,
				sandboxRoot: options.sandboxRoot ?? null,
			});
			return true;
		}

		if (url === "/api/model" && req.method === "POST") {
			const body = await readJson(req);
			const modelId = typeof body.modelId === "string" ? body.modelId : undefined;
			const thinkingLevel = typeof body.thinkingLevel === "string" ? body.thinkingLevel : undefined;
			if (modelId !== undefined) {
				const found = runtime.models.getModels().find((m: any) => m.id === modelId);
				if (!found) {
					sendJson(res, 404, { error: `模型 ${modelId} 不存在` });
					return true;
				}
				agent.state.model = found;
			}
			if (thinkingLevel !== undefined) {
				(agent.state as any).thinkingLevel = thinkingLevel;
			}
			broadcast("model_changed", {
				model: currentModelLabel(),
				modelId: agent.state.model.id,
				thinkingLevel: agent.state.thinkingLevel ?? "off",
				vision: supportsVision(),
			});
			sendJson(res, 200, { ok: true, modelId: agent.state.model.id, thinkingLevel: agent.state.thinkingLevel ?? "off" });
			return true;
		}

		if (url === "/api/models/custom" && req.method === "GET") {
			sendJson(res, 200, { models: loadCustomModels(options.dataDir) });
			return true;
		}

		if (url === "/api/models/custom" && req.method === "POST") {
			const body = await readJson(req);
			const invalid = invalidEntry(body);
			if (invalid) {
				sendJson(res, 400, { error: invalid });
				return true;
			}
			const entry = normalizeEntry(body);
			const entries = loadCustomModels(options.dataDir);
			if (entries.some((e) => e.id === entry.id)) {
				sendJson(res, 409, { error: `自定义模型 ${entry.id} 已存在` });
				return true;
			}
			if (listAvailableModels().some((m) => !m.custom && m.id === entry.id)) {
				sendJson(res, 409, { error: `ID ${entry.id} 与内置模型冲突` });
				return true;
			}
			entries.push(entry);
			saveCustomModels(options.dataDir, entries);
			syncCustomProviders(runtime.models, entries);
			publishModelsChanged();
			sendJson(res, 200, { ok: true });
			return true;
		}

		if (url === "/api/models/custom" && req.method === "PUT") {
			const body = await readJson(req);
			const originalId = typeof body.originalId === "string" ? body.originalId : "";
			const invalid = invalidEntry(body.model);
			if (invalid || !originalId) {
				sendJson(res, 400, { error: invalid || "缺少 originalId" });
				return true;
			}
			const entries = loadCustomModels(options.dataDir);
			const idx = entries.findIndex((e) => e.id === originalId);
			if (idx < 0) {
				sendJson(res, 404, { error: `模型 ${originalId} 不存在` });
				return true;
			}
			const entry = normalizeEntry(body.model);
			if (entry.id !== originalId) {
				if (entries.some((e) => e.id === entry.id)) {
					sendJson(res, 409, { error: `自定义模型 ${entry.id} 已存在` });
					return true;
				}
				if (listAvailableModels().some((m) => !m.custom && m.id === entry.id)) {
					sendJson(res, 409, { error: `ID ${entry.id} 与内置模型冲突` });
					return true;
				}
			}
			entries[idx] = entry;
			saveCustomModels(options.dataDir, entries);
			syncCustomProviders(runtime.models, entries);
			if (agent.state.model.provider === customProviderId(originalId)) {
				const updated = runtime.models.getModel(customProviderId(entry.id), entry.id);
				if (updated) {
					agent.state.model = updated;
					broadcast("model_changed", {
						model: currentModelLabel(),
						modelId: updated.id,
						thinkingLevel: agent.state.thinkingLevel ?? "off",
						vision: supportsVision(),
					});
				}
			}
			publishModelsChanged();
			sendJson(res, 200, { ok: true });
			return true;
		}

		if (url === "/api/models/custom" && req.method === "DELETE") {
			const deleteId = new URLSearchParams(((req.url ?? "").split("?")[1]) ?? "").get("id") ?? "";
			if (!deleteId) {
				sendJson(res, 400, { error: "缺少 id 参数" });
				return true;
			}
			const entries = loadCustomModels(options.dataDir);
			const next = entries.filter((e) => e.id !== deleteId);
			if (next.length === entries.length) {
				sendJson(res, 404, { error: `模型 ${deleteId} 不存在` });
				return true;
			}
			saveCustomModels(options.dataDir, next);
			syncCustomProviders(runtime.models, next);
			if (agent.state.model.provider === customProviderId(deleteId)) {
				const fallback = runtime.models.getModel(runtime.providerId, options.demo ? "faux-1" : "deepseek-chat");
				if (fallback) {
					agent.state.model = fallback;
					broadcast("model_changed", {
						model: currentModelLabel(),
						modelId: fallback.id,
						thinkingLevel: agent.state.thinkingLevel ?? "off",
						vision: supportsVision(),
					});
				}
			}
			publishModelsChanged();
			sendJson(res, 200, { ok: true });
			return true;
		}

		if (url === "/api/prompt" && req.method === "POST") {
			if (busy) {
				sendJson(res, 409, { error: "agent 正忙" });
				return true;
			}
			const body = await readJson(req);
			const rawText = String(body.text ?? "").trim();
			if (!rawText) {
				sendJson(res, 400, { error: "text 不能为空" });
				return true;
			}
			// 模式随每轮一起下发：保证本轮工具集与前端显示一致
			if (body.mode === "chat" || body.mode === "agent") applyMode(body.mode);

			const imagePaths: string[] = Array.isArray(body.imagePaths)
				? body.imagePaths.filter((item: unknown) => typeof item === "string" && item.trim()).slice(0, 6)
				: [];
			const images = Array.isArray(body.images)
				? body.images
					.filter((item: any) => item && typeof item.data === "string" && typeof item.mimeType === "string")
					.slice(0, 6)
				: [];
			const vision = Array.isArray((agent.state.model as any).input) && (agent.state.model as any).input.includes("image");

			let text = rawText;
			if (imagePaths.length) {
				text += `\n\n[用户上传的图片]\n${imagePaths.map((item) => `- ${item}`).join("\n")}`;
			}
			if (images.length && !vision) {
				text += `\n（当前模型不支持图像输入，无法直接解析图片内容；如需查看请让用户描述或切换支持视觉的模型）`;
			}

			busy = true;
			broadcast("turn_start", { text });
			sendJson(res, 202, { ok: true });
			try {
				if (images.length && vision) await agent.prompt(text, images);
				else await agent.prompt(text);
			} catch (err: any) {
				broadcast("agent_error", { message: err?.message ?? String(err) });
			} finally {
				busy = false;
				broadcast("agent_end", { stats: stats.summary() });
			}
			return true;
		}

		if (url === "/api/abort" && req.method === "POST") {
			if (!busy) {
				sendJson(res, 200, { ok: true, aborted: false });
				return true;
			}
			agent.abort();
			broadcast("aborting", {});
			sendJson(res, 200, { ok: true, aborted: true });
			return true;
		}

		if (url === "/api/mode" && req.method === "POST") {
			if (busy) {
				sendJson(res, 409, { error: "agent 正忙，无法切换模式" });
				return true;
			}
			const body = await readJson(req);
			if (body.mode !== "chat" && body.mode !== "agent") {
				sendJson(res, 400, { error: "mode 只能是 chat 或 agent" });
				return true;
			}
			applyMode(body.mode);
			sendJson(res, 200, { ok: true, agentMode });
			return true;
		}

		if (url === "/api/stats" && req.method === "GET") {
			sendJson(res, 200, { summary: stats.summary(), ledger: runtime.ledger.summary() });
			return true;
		}

		if (url === "/api/rewind" && req.method === "POST") {
			if (busy) {
				sendJson(res, 409, { error: "agent 正忙" });
				return true;
			}
			const body = await readJson(req);
			const seq = Number(body.seq);
			const rawText = typeof body.text === "string" ? body.text.trim() : "";
			if (!Number.isInteger(seq) || seq < 0) {
				sendJson(res, 400, { error: "seq 不合法" });
				return true;
			}
			if (body.mode === "chat" || body.mode === "agent") applyMode(body.mode);
			let count = -1;
			let cutAt = -1;
			for (let i = 0; i < agent.state.messages.length; i++) {
				if ((agent.state.messages[i] as any).role === "user") {
					count++;
					if (count === seq) {
						cutAt = i;
						break;
					}
				}
			}
			if (cutAt < 0) {
				sendJson(res, 404, { error: `消息 seq=${seq} 不存在` });
				return true;
			}
			store.backup(agent.state.messages, "rewind");
			(agent.state.messages as any).splice(cutAt);
			store.save(agent.state.messages);
			// 回滚后清前缀指纹与压缩缓存：下一轮按新会话重建
			runtime.tracker?.reset();
			runtime.resetCompaction();
			broadcast("rewind", { messages: serializeMessages(agent.state.messages) });
			if (!rawText) {
				sendJson(res, 200, { ok: true, reprompted: false });
				return true;
			}

			const imagePaths: string[] = Array.isArray(body.imagePaths)
				? body.imagePaths.filter((item: unknown) => typeof item === "string" && item.trim()).slice(0, 6)
				: [];
			const images = Array.isArray(body.images)
				? body.images
					.filter((item: any) => item && typeof item.data === "string" && typeof item.mimeType === "string")
					.slice(0, 6)
				: [];
			const vision = supportsVision();
			let text = rawText;
			if (imagePaths.length) {
				text += `\n\n[用户上传的图片]\n${imagePaths.map((item) => `- ${item}`).join("\n")}`;
			}
			if (images.length && !vision) {
				text += `\n（当前模型不支持图像输入，无法直接解析图片内容；如需查看请让用户描述或切换支持视觉的模型）`;
			}

			busy = true;
			broadcast("turn_start", { text });
			sendJson(res, 202, { ok: true, reprompted: true });
			try {
				if (images.length && vision) await agent.prompt(text, images);
				else await agent.prompt(text);
			} catch (err: any) {
				broadcast("agent_error", { message: err?.message ?? String(err) });
			} finally {
				busy = false;
				broadcast("agent_end", { stats: stats.summary() });
			}
			return true;
		}

		if (url === "/api/delete" && req.method === "POST") {
			if (busy) {
				sendJson(res, 409, { error: "agent 正忙，无法删除消息" });
				return true;
			}
			const body = await readJson(req);
			const seq = Number(body.seq);
			const target = body.target === "assistant" ? "assistant" : "turn";
			if (!Number.isInteger(seq) || seq < 0) {
				sendJson(res, 400, { error: "seq 不合法" });
				return true;
			}
			const msgs = agent.state.messages as any[];
			let count = -1;
			let startIdx = -1;
			for (let i = 0; i < msgs.length; i++) {
				if (msgs[i]?.role === "user") {
					count++;
					if (count === seq) {
						startIdx = i;
						break;
					}
				}
			}
			if (startIdx < 0) {
				sendJson(res, 404, { error: `消息 seq=${seq} 不存在` });
				return true;
			}
			let endIdx = msgs.length;
			for (let i = startIdx + 1; i < msgs.length; i++) {
				if (msgs[i]?.role === "user") {
					endIdx = i;
					break;
				}
			}
			store.backup(agent.state.messages, "delete");
			if (target === "assistant") {
				// 只删该轮用户的回复部分（assistant + toolResult），保留用户消息
				if (endIdx > startIdx + 1) {
					msgs.splice(startIdx + 1, endIdx - (startIdx + 1));
				}
			} else {
				// 删除整轮对话（user + 对应的 assistant / toolResult）
				msgs.splice(startIdx, endIdx - startIdx);
			}
			store.save(agent.state.messages);
			runtime.tracker?.reset();
			runtime.resetCompaction();
			const serialized = serializeMessages(agent.state.messages);
			broadcast("history_changed", { messages: serialized });
			sendJson(res, 200, { ok: true, messages: serialized });
			return true;
		}

		if (url === "/api/clear" && req.method === "POST") {
			if (busy) {
				sendJson(res, 409, { error: "agent 正忙，无法清空对话" });
				return true;
			}
			const msgs = agent.state.messages as any[];
			if (msgs.some((m) => m?.role !== "system")) {
				store.backup(agent.state.messages, "clear");
			}
			const sys = msgs.filter((m) => m?.role === "system");
			msgs.splice(0, msgs.length, ...sys);
			store.save(agent.state.messages);
			runtime.tracker?.reset();
			runtime.resetCompaction();
			broadcast("history_changed", { messages: [] });
			sendJson(res, 200, { ok: true, messages: [] });
			return true;
		}

		if (url === "/api/export" && req.method === "GET") {
			sendJson(res, 200, {
				markdown: store.exportMarkdown(agent.state.messages),
				messages: serializeMessages(agent.state.messages),
			});
			return true;
		}

		if (url === "/api/confirm" && req.method === "POST") {
			const body = await readJson(req);
			const ok = !!body.ok;
			if (pendingConfirm) {
				const resolve = pendingConfirm;
				pendingConfirm = null;
				resolve(ok);
			}
			sendJson(res, 200, { ok });
			return true;
		}

		return false;
	}

	const server = http.createServer((req, res) => {
		const url = (req.url ?? "/").split("?")[0];
		void (async () => {
			// ---- SSE ----
			if (url === "/api/events" && req.method === "GET") {
				res.writeHead(200, {
					"Content-Type": "text/event-stream",
					"Cache-Control": "no-cache",
					Connection: "keep-alive",
				});
				res.write(`event: hello\ndata: ${JSON.stringify({ ok: true })}\n\n`);
				clients.add(res);
				req.on("close", () => clients.delete(res));
				return;
			}

			// ---- API ----
			if (url.startsWith("/api/")) {
				try {
					const handled = await handleApi(req, res, url);
					if (!handled) sendJson(res, 404, { error: "unknown api" });
				} catch (err: any) {
					if (!res.headersSent) sendJson(res, 500, { error: err?.message ?? "服务器错误" });
				}
				return;
			}

			// ---- 静态资源 / 其它 ----
			if (req.method === "GET") {
				if (options.handleStatic) {
					options.handleStatic(req, res, url);
					return;
				}
				res.writeHead(404).end("Not Found");
				return;
			}
			res.writeHead(405).end();
		})();
	});

	const port = await new Promise<number>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, host, () => {
			const address = server.address();
			resolve(typeof address === "object" && address ? address.port : options.port);
		});
	});

	options.onReady?.(port);

	return {
		runtime,
		server,
		port,
		async close() {
			for (const res of clients) res.end();
			clients.clear();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}
