/**
 * mini-pi 的 HTTP API 服务（不含静态资源托管）。
 *
 * 接口：
 *   GET  /api/state                → 当前模型 / 模式 / 忙碌状态 / 检查点 / Prompt 模板 / Reasonix 状态
 *   GET  /api/events               → SSE 事件流（含 15s 心跳保活、重试进度、Reasonix 态、断点状态）
 *   POST /api/prompt               → 启动对话（支持分离的 deps 依赖注入，不污染 session.jsonl）
 *   POST /api/continue             → 从中断点精确续接任务
 *   POST /api/abort                → 中止当前轮
 *   POST /api/mode                 → 切换 chat(只读) / agent(全量)
 *   GET  /api/stats                → 用量统计、缓存记账与 Reasonix 优化率指标
 *   GET/PUT /api/prompt-template   → 获取 / 更新动态 Prompt 模板
 *   POST /api/prompt-template/reset→ 恢复默认 Prompt 模板
 *   POST /api/rewind / delete / clear / confirm / export
 *   GET/POST/PUT/DELETE /api/models/custom → 自定义模型 CRUD（configId 与 Model ID 解耦）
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
	generateCustomConfigId,
	isDuplicateCustomModelConfig,
	type CustomModelEntry,
} from "./custom-models.ts";
import { sortAgentTools } from "./reasonix.ts";
import { isContinuationInstruction } from "./task-checkpoint.ts";
import type { ExternalDependenciesInput } from "./prompt-template.ts";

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
	/** 数据目录：会话、统计、自定义模型、信任记录、日志 */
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
	port: number;
	close(): Promise<void>;
}

const MAX_AUTO_CORRECTIONS = 2;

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
				return {
					role: "assistant",
					parts,
					stopReason: m.stopReason ?? null,
					errorMessage: m.errorMessage ?? null,
					timestamp,
				};
			}
			if (m.role === "toolResult") {
				const text = (m.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
				return {
					role: "toolResult",
					toolName: m.toolName ?? (m as any).toolCallId ?? "tool",
					text,
					isError: !!m.isError,
					timestamp,
				};
			}
			return null;
		})
		.filter(Boolean);
}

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

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
	res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
	res.end(JSON.stringify(payload));
}

async function readJson(req: http.IncomingMessage): Promise<any> {
	const raw = (await readBody(req)).toString("utf8").trim();
	if (!raw) return {};
	try {
		return JSON.parse(raw);
	} catch {
		throw new Error("请求体不是合法 JSON");
	}
}

function invalidEntry(e: any): string | null {
	if (!e || typeof e.id !== "string" || !String(e.id).trim()) return "模型 ID 不能为空";
	if (!/^[A-Za-z0-9._:/-]+$/.test(String(e.id).trim())) return "模型 ID 只能包含字母、数字和 . _ : / -";
	if (typeof e.baseUrl !== "string" || !String(e.baseUrl).trim()) return "Base URL 不能为空";
	return null;
}

function normalizeEntry(e: any, existingConfigId?: string): CustomModelEntry {
	return {
		configId: existingConfigId || (typeof e.configId === "string" && e.configId.trim() ? e.configId.trim() : undefined),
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

function countUserMessages(messages: any[]): number {
	return messages.filter((m) => m?.role === "user").length;
}

/** 清理尾部失败/未闭合的消息，使 `agent.continue()` 可安全续接而不破坏角色交替契约 */
function repairTailForContinuation(messages: any[]): "can_continue" | "needs_prompt" {
	if (!messages.length) return "needs_prompt";
	const last = messages[messages.length - 1];
	if (last?.role === "user" || last?.role === "toolResult") {
		return "can_continue";
	}
	if (last?.role === "assistant") {
		if (last.stopReason === "error" || last.stopReason === "aborted" || !last.stopReason) {
			// 未产生有效工具结果的失败 assistant 消息安全移除，由任务检查点记录其失败原因并重新推进
			messages.pop();
			if (messages.length > 0) {
				const tail = messages[messages.length - 1];
				if (tail?.role === "user" || tail?.role === "toolResult") {
					return "can_continue";
				}
			}
		}
		return "needs_prompt";
	}
	return "needs_prompt";
}

export async function createAgentApiServer(options: AgentApiServerOptions): Promise<AgentApiServer> {
	const cwd = path.resolve(options.cwd);
	const host = options.host ?? "127.0.0.1";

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
	const { agent, stats, store, aiLogger, checkpointStore, promptTemplates, reasonix } = runtime;

	let busy = false;
	let userAbortedCurrentRun = false;

	const fullTools = sortAgentTools(agent.state.tools.slice());
	const READ_ONLY_NAMES = new Set(["read", "ls", "grep"]);
	const chatTools = sortAgentTools(fullTools.filter((tool: any) => READ_ONLY_NAMES.has(tool.name)));
	const fullSystemPrompt = agent.state.systemPrompt;
	const chatSystemPrompt = `${fullSystemPrompt}\n\n# 当前模式：聊天（只读）\n- 你的任务是回答问题、解释代码、给出修改建议。\n- 禁止调用任何写入类工具（write / edit / bash），不要修改用户文件。\n- 需要确认代码结构或检索位置时可用 ls / grep / read 工具。\n- 需要改动时，用带目标文件路径的代码块（如 \`\`\`ts:src/app.ts 或 \`\`\`diff:src/app.ts）给出建议，并提示用户可直接点击「应用」或切到 Agent 模式执行。\n- 引用文件位置时请使用相对路径加行号（如 \`src/app.ts:10-25\`），方便用户点击跳转。`;
	let agentMode: "agent" | "chat" = runtime.mode === "plan" ? "chat" : "agent";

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
		for (const res of clients) {
			try {
				if (!res.writableEnded && !res.destroyed) {
					res.write(payload);
				} else {
					clients.delete(res);
				}
			} catch {
				clients.delete(res);
			}
		}
	}

	const heartbeatTimer = setInterval(() => {
		for (const res of clients) {
			try {
				if (!res.writableEnded && !res.destroyed) {
					res.write(": ping\n\n");
				} else {
					clients.delete(res);
				}
			} catch {
				clients.delete(res);
			}
		}
	}, 15_000);
	heartbeatTimer.unref?.();

	function customConfigIdOfProvider(provider: string): string | undefined {
		const s = String(provider);
		return s.startsWith("custom:") ? s.slice("custom:".length) : undefined;
	}

	function listAvailableModels() {
		return runtime.models.getModels().map((m: any) => {
			const cfgId = customConfigIdOfProvider(m.provider);
			return {
				configId: cfgId ?? `${m.provider}/${m.id}`,
				id: m.id,
				name: m.name,
				provider: m.provider,
				baseUrl: m.baseUrl,
				custom: Boolean(cfgId),
				vision: Array.isArray(m.input) && m.input.includes("image"),
			};
		});
	}

	function currentModelLabel() {
		return `${agent.state.model.provider}/${agent.state.model.id}`;
	}

	function currentConfigId() {
		const cfg = customConfigIdOfProvider(agent.state.model.provider);
		return cfg ?? `${agent.state.model.provider}/${agent.state.model.id}`;
	}

	function publishModelsChanged() {
		broadcast("models_changed", {
			availableModels: listAvailableModels(),
			customModels: loadCustomModels(options.dataDir),
			model: currentModelLabel(),
			modelId: agent.state.model.id,
			configId: currentConfigId(),
		});
	}

	agent.subscribe((event: any) => {
		switch (event.type) {
			case "message_update": {
				const ame = event.assistantMessageEvent;
				if (ame?.type === "text_delta" && ame.delta) broadcast("delta", { text: ame.delta });
				else if (ame?.type === "thinking_delta" && ame.delta) broadcast("thinking_delta", { text: ame.delta });
				break;
			}
			case "message_retry": {
				broadcast("stream_retry", {
					attempt: event.attempt,
					maxAttempts: event.maxAttempts,
					delayMs: event.delayMs,
					errorMessage: event.errorMessage,
				});
				break;
			}
			case "tool_execution_start": {
				const toolName = String(event.toolName ?? "");
				const args = (event.args ?? {}) as Record<string, unknown>;
				const extra: Record<string, unknown> = {};
				if ((toolName === "write" || toolName === "edit") && typeof args.path === "string") {
					const target = path.isAbsolute(args.path) ? args.path : path.resolve(options.cwd, args.path);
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
				broadcast("task_checkpoint", { checkpoint: checkpointStore.getSnapshot() });
				break;
			case "turn_end": {
				const decision = runtime.getLastLoopDecision();
				const optMetrics = runtime.getLastOptimizationMetrics();
				if (decision) {
					broadcast("reasonix_state", {
						...decision,
						optimization: optMetrics,
						summary: reasonix.getOptimizationSummary(),
					});
				}
				broadcast("turn_end", {
					messages: serializeMessages(agent.state.messages),
					checkpoint: checkpointStore.getSnapshot(),
				});
				break;
			}
		}
	});

	function supportsVision(): boolean {
		const input = agent.state.model.input as unknown;
		return Array.isArray(input) && input.includes("image");
	}

	async function executeTurnLifecycle(opts: {
		kind: "prompt" | "continue";
		rawUserInput: string;
		deps?: ExternalDependenciesInput;
		images?: any[];
		forceContinue?: boolean;
		extraRecoveryNote?: string;
	}) {
		busy = true;
		userAbortedCurrentRun = false;
		const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
		const isCont = opts.forceContinue || isContinuationInstruction(opts.rawUserInput);

		// 若属于续接请求且存在中断检查点，则沿用原任务目标与进度；否则新建任务检查点
		const seqEstimate = Math.max(0, countUserMessages(agent.state.messages));
		const existingCkpt = checkpointStore.getSnapshot();
		const canReuse = isCont && Boolean(existingCkpt && (existingCkpt.status === "interrupted" || existingCkpt.status === "loop_aborted"));
		if (opts.kind === "prompt") {
			checkpointStore.startTask(opts.rawUserInput, seqEstimate, canReuse);
		} else {
			const goal = existingCkpt?.goal || opts.rawUserInput || "继续执行上一项未完成任务";
			checkpointStore.startTask(goal, Math.max(0, seqEstimate - 1), true);
		}
		broadcast("task_checkpoint", { checkpoint: checkpointStore.getSnapshot() });
		aiLogger.log("INFO", opts.kind === "continue" ? "task_continue_start" : "task_prompt_start", {
			reqId,
			rawLength: opts.rawUserInput.length,
			isContinuation: isCont,
			reusedCheckpoint: canReuse,
			model: currentModelLabel(),
			agentMode,
		});

		try {
			let recoveryNote = opts.extraRecoveryNote;
			let attemptKind = opts.kind;
			let forceContFlag = Boolean(opts.forceContinue);

			while (true) {
				runtime.setActivePromptContext({
					requestId: `${reqId}-${Math.random().toString(36).slice(2, 5)}`,
					rawUserInput: opts.rawUserInput,
					deps: opts.deps,
					forceContinue: forceContFlag,
					extraRecoveryNote: recoveryNote,
				});

				if (attemptKind === "continue") {
					const modeTail = repairTailForContinuation(agent.state.messages as any[]);
					if (modeTail === "can_continue") {
						await agent.continue();
					} else {
						await agent.prompt(opts.rawUserInput || "请继续完成未完成的部分");
					}
				} else {
					const vision = supportsVision();
					if (opts.images?.length && vision) {
						await agent.prompt(opts.rawUserInput, opts.images);
					} else {
						await agent.prompt(opts.rawUserInput);
					}
				}

				const loopDecision = runtime.getLastLoopDecision();
				if (loopDecision?.confirmedLoop && !userAbortedCurrentRun) {
					const attempts = checkpointStore.incrementAutoCorrection();
					if (attempts <= MAX_AUTO_CORRECTIONS) {
						const ckpt = checkpointStore.getSnapshot();
						const completedSummaries = (ckpt?.completedSteps ?? []).filter((s) => s.ok).map((s) => s.summary);
						recoveryNote = reasonix.buildAutoCorrectionInstruction(
							ckpt?.goal || opts.rawUserInput,
							loopDecision,
							completedSummaries,
						);
						broadcast("reasonix_recovering", {
							attempt: attempts,
							maxAttempts: MAX_AUTO_CORRECTIONS,
							reason: loopDecision.reason,
						});
						aiLogger.log("WARN", "reasonix_auto_correction", {
							attempt: attempts,
							maxAttempts: MAX_AUTO_CORRECTIONS,
							reason: loopDecision.reason,
						});

						// 准备下一次纠偏接管：如果最后一轮是重复文本而非 toolResult，移除重复失败的 assistant 气泡，保持角色配对合法
						const msgs = agent.state.messages as any[];
						if (msgs.length > 0 && msgs[msgs.length - 1]?.role === "assistant") {
							const lastAssistant = msgs[msgs.length - 1];
							const hasToolCalls = (lastAssistant.content ?? []).some((b: any) => b?.type === "toolCall");
							if (!hasToolCalls) {
								msgs.pop();
							}
						}
						attemptKind = "continue";
						forceContFlag = true;
						continue;
					}

					// 已达到最大纠偏次数：安全终止并给前端明确提示，防止继续烧 Token
					broadcast("reasonix_halted", {
						reason: loopDecision.reason,
						attempts: MAX_AUTO_CORRECTIONS,
						checkpoint: checkpointStore.getSnapshot(),
					});
					aiLogger.log("ERROR", "reasonix_halted_max_attempts", {
						attempts: MAX_AUTO_CORRECTIONS,
						reason: loopDecision.reason,
					});
				}
				break;
			}
		} catch (err: any) {
			const message = err?.message ?? String(err);
			checkpointStore.markInterrupted(message, "run_exception", "interrupted");
			aiLogger.log("ERROR", "run_exception", { error: message });
			broadcast("agent_error", { message, checkpoint: checkpointStore.getSnapshot() });
		} finally {
			runtime.setActivePromptContext(null);
			busy = false;
			broadcast("task_checkpoint", { checkpoint: checkpointStore.getSnapshot() });
			broadcast("agent_end", {
				stats: stats.summary(),
				reasonix: reasonix.getOptimizationSummary(),
				checkpoint: checkpointStore.getSnapshot(),
			});
		}
	}

	async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: string): Promise<boolean> {
		if (url === "/api/state" && req.method === "GET") {
			sendJson(res, 200, {
				demo: options.demo,
				model: currentModelLabel(),
				modelId: agent.state.model.id,
				configId: currentConfigId(),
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
				reasonix: reasonix.getOptimizationSummary(),
				taskCheckpoint: checkpointStore.getSnapshot(),
				promptTemplate: promptTemplates.getState(),
				cwd,
				sandboxRoot: options.sandboxRoot ?? null,
			});
			return true;
		}

		if (url === "/api/model" && req.method === "POST") {
			const body = await readJson(req);
			const configId = typeof body.configId === "string" ? body.configId : undefined;
			const provider = typeof body.provider === "string" ? body.provider : undefined;
			const modelId = typeof body.modelId === "string" ? body.modelId : undefined;
			const thinkingLevel = typeof body.thinkingLevel === "string" ? body.thinkingLevel : undefined;

			if (configId !== undefined || modelId !== undefined) {
				const allModels = runtime.models.getModels() as any[];
				let found: any;
				if (configId) {
					const targetCustomProvider = customProviderId(configId);
					found = allModels.find(
						(m) => m.provider === targetCustomProvider || `${m.provider}/${m.id}` === configId,
					);
				}
				if (!found && provider && modelId) {
					found = allModels.find((m) => m.provider === provider && m.id === modelId);
				}
				if (!found && modelId) {
					found = allModels.find((m) => m.id === modelId);
				}
				if (!found) {
					sendJson(res, 404, { error: `模型 ${configId || modelId} 不存在` });
					return true;
				}
				agent.state.model = found;
			}
			if (thinkingLevel !== undefined) {
				(agent.state as any).thinkingLevel = thinkingLevel;
			}
			aiLogger.log("INFO", "model_changed", {
				configId: currentConfigId(),
				modelId: agent.state.model.id,
				thinkingLevel: agent.state.thinkingLevel ?? "off",
			});
			broadcast("model_changed", {
				model: currentModelLabel(),
				modelId: agent.state.model.id,
				configId: currentConfigId(),
				thinkingLevel: agent.state.thinkingLevel ?? "off",
				vision: supportsVision(),
			});
			sendJson(res, 200, {
				ok: true,
				modelId: agent.state.model.id,
				configId: currentConfigId(),
				thinkingLevel: agent.state.thinkingLevel ?? "off",
			});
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
			const entries = loadCustomModels(options.dataDir);
			const entry = normalizeEntry(body);
			if (isDuplicateCustomModelConfig(entries, entry)) {
				sendJson(res, 409, { error: `完全相同的模型配置（${entry.id} @ ${entry.baseUrl} + 当前 API Key）已存在` });
				return true;
			}
			const existingIds = new Set(entries.map((e) => e.configId!).filter(Boolean));
			entry.configId = generateCustomConfigId(entry.id, existingIds);
			entries.push(entry);
			const saved = saveCustomModels(options.dataDir, entries);
			syncCustomProviders(runtime.models, saved);
			publishModelsChanged();
			sendJson(res, 200, { ok: true, configId: entry.configId });
			return true;
		}

		if (url === "/api/models/custom" && req.method === "PUT") {
			const body = await readJson(req);
			const targetKey =
				typeof body.originalConfigId === "string" && body.originalConfigId.trim()
					? body.originalConfigId.trim()
					: typeof body.originalId === "string"
						? body.originalId.trim()
						: "";
			const invalid = invalidEntry(body.model);
			if (invalid || !targetKey) {
				sendJson(res, 400, { error: invalid || "缺少 originalConfigId" });
				return true;
			}
			const entries = loadCustomModels(options.dataDir);
			let idx = entries.findIndex((e) => e.configId === targetKey);
			if (idx < 0) idx = entries.findIndex((e) => e.id === targetKey);
			if (idx < 0) {
				sendJson(res, 404, { error: `模型配置 ${targetKey} 不存在` });
				return true;
			}
			const targetConfigId = entries[idx].configId!;
			const entry = normalizeEntry(body.model, targetConfigId);
			if (isDuplicateCustomModelConfig(entries, entry, targetConfigId)) {
				sendJson(res, 409, { error: `完全相同的模型配置（${entry.id} @ ${entry.baseUrl} + 当前 API Key）已存在` });
				return true;
			}
			entries[idx] = entry;
			const saved = saveCustomModels(options.dataDir, entries);
			syncCustomProviders(runtime.models, saved);
			if (agent.state.model.provider === customProviderId(targetConfigId)) {
				const updated = runtime.models.getModel(customProviderId(targetConfigId), entry.id);
				if (updated) {
					agent.state.model = updated;
					broadcast("model_changed", {
						model: currentModelLabel(),
						modelId: updated.id,
						configId: currentConfigId(),
						thinkingLevel: agent.state.thinkingLevel ?? "off",
						vision: supportsVision(),
					});
				}
			}
			publishModelsChanged();
			sendJson(res, 200, { ok: true, configId: targetConfigId });
			return true;
		}

		if (url === "/api/models/custom" && req.method === "DELETE") {
			const qs = new URLSearchParams((req.url ?? "").split("?")[1] ?? "");
			const deleteConfigId = qs.get("configId") ?? "";
			const deleteId = qs.get("id") ?? "";
			const target = deleteConfigId || deleteId;
			if (!target) {
				sendJson(res, 400, { error: "缺少 configId 或 id 参数" });
				return true;
			}
			const entries = loadCustomModels(options.dataDir);
			let removedConfigId = "";
			const next = entries.filter((e) => {
				const match = deleteConfigId ? e.configId === deleteConfigId : e.configId === deleteId || e.id === deleteId;
				if (match && !removedConfigId) {
					removedConfigId = e.configId || e.id;
					return false;
				}
				return true;
			});
			if (next.length === entries.length) {
				sendJson(res, 404, { error: `模型配置 ${target} 不存在` });
				return true;
			}
			const saved = saveCustomModels(options.dataDir, next);
			syncCustomProviders(runtime.models, saved);
			if (agent.state.model.provider === customProviderId(removedConfigId)) {
				const fallback = runtime.models.getModel(runtime.providerId, options.demo ? "faux-1" : "deepseek-chat");
				if (fallback) {
					agent.state.model = fallback;
					broadcast("model_changed", {
						model: currentModelLabel(),
						modelId: fallback.id,
						configId: currentConfigId(),
						thinkingLevel: agent.state.thinkingLevel ?? "off",
						vision: supportsVision(),
					});
				}
			}
			publishModelsChanged();
			sendJson(res, 200, { ok: true });
			return true;
		}

		if (url === "/api/prompt-template" && req.method === "GET") {
			sendJson(res, 200, promptTemplates.getState());
			return true;
		}

		if (url === "/api/prompt-template" && req.method === "PUT") {
			const body = await readJson(req);
			if (typeof body.template !== "string") {
				sendJson(res, 400, { error: "template 必须为字符串" });
				return true;
			}
			const nextState = promptTemplates.save(body.template);
			aiLogger.log("INFO", "prompt_template_saved", {
				isDefault: nextState.isDefault,
				length: nextState.template.length,
				warnings: nextState.warnings,
			});
			broadcast("prompt_template_changed", nextState);
			sendJson(res, 200, nextState);
			return true;
		}

		if (url === "/api/prompt-template/reset" && req.method === "POST") {
			const nextState = promptTemplates.reset();
			aiLogger.log("INFO", "prompt_template_reset", {});
			broadcast("prompt_template_changed", nextState);
			sendJson(res, 200, nextState);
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
			if (body.mode === "chat" || body.mode === "agent") applyMode(body.mode);

			const imagePaths: string[] = Array.isArray(body.imagePaths)
				? body.imagePaths.filter((item: unknown) => typeof item === "string" && item.trim()).slice(0, 6)
				: [];
			const images = Array.isArray(body.images)
				? body.images
						.filter((item: any) => item && typeof item.data === "string" && typeof item.mimeType === "string")
						.slice(0, 6)
				: [];

			const deps: ExternalDependenciesInput = {
				refs: Array.isArray(body.deps?.refs) ? body.deps.refs : [],
				selections: Array.isArray(body.deps?.selections) ? body.deps.selections : [],
				imagePaths,
				nonVisionImageNotice: images.length > 0 && !supportsVision(),
			};

			broadcast("turn_start", { text: rawText });
			sendJson(res, 202, { ok: true });
			void executeTurnLifecycle({
				kind: "prompt",
				rawUserInput: rawText,
				deps,
				images,
			});
			return true;
		}

		if (url === "/api/continue" && req.method === "POST") {
			if (busy) {
				sendJson(res, 409, { error: "agent 正忙" });
				return true;
			}
			const body = await readJson(req);
			if (body.mode === "chat" || body.mode === "agent") applyMode(body.mode);
			const hintText = typeof body.text === "string" && body.text.trim() ? body.text.trim() : "继续";
			const analysis = checkpointStore.analyzeContinuation(hintText, agent.state.messages, true);
			const ckpt = analysis.checkpoint ?? checkpointStore.getSnapshot();

			if (!ckpt && agent.state.messages.every((m: any) => m.role === "system")) {
				sendJson(res, 400, { error: "当前会话暂无待恢复或待继续的任务" });
				return true;
			}

			broadcast("turn_start", { text: hintText, continued: true });
			sendJson(res, 202, { ok: true, checkpoint: ckpt });
			void executeTurnLifecycle({
				kind: "continue",
				rawUserInput: hintText,
				forceContinue: true,
			});
			return true;
		}

		if (url === "/api/abort" && req.method === "POST") {
			if (!busy) {
				sendJson(res, 200, { ok: true, aborted: false });
				return true;
			}
			userAbortedCurrentRun = true;
			agent.abort();
			checkpointStore.markInterrupted("用户主动中止执行", "user_aborted", "interrupted");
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
			sendJson(res, 200, {
				summary: stats.summary(),
				ledger: runtime.ledger.summary(),
				reasonix: reasonix.getOptimizationSummary(),
			});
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
			checkpointStore.clear();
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
			const deps: ExternalDependenciesInput = {
				refs: Array.isArray(body.deps?.refs) ? body.deps.refs : [],
				selections: Array.isArray(body.deps?.selections) ? body.deps.selections : [],
				imagePaths,
				nonVisionImageNotice: images.length > 0 && !supportsVision(),
			};

			broadcast("turn_start", { text: rawText });
			sendJson(res, 202, { ok: true, reprompted: true });
			void executeTurnLifecycle({
				kind: "prompt",
				rawUserInput: rawText,
				deps,
				images,
			});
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
				if (endIdx > startIdx + 1) {
					msgs.splice(startIdx + 1, endIdx - (startIdx + 1));
				}
			} else {
				msgs.splice(startIdx, endIdx - startIdx);
			}
			store.save(agent.state.messages);
			checkpointStore.clear();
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
			checkpointStore.clear();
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

			if (url.startsWith("/api/")) {
				try {
					const handled = await handleApi(req, res, url);
					if (!handled) sendJson(res, 404, { error: "unknown api" });
				} catch (err: any) {
					aiLogger.log("ERROR", "api_error", { url, error: err?.message ?? String(err) });
					if (!res.headersSent) sendJson(res, 500, { error: err?.message ?? "服务器错误" });
				}
				return;
			}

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
			clearInterval(heartbeatTimer);
			for (const res of clients) res.end();
			clients.clear();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}
