import { createHash } from "node:crypto";
import { Agent, type AgentMessage, type AgentTool } from "@earendil-works/pi-agent-core";
import {
	createModels,
	createProvider,
	fauxProvider,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type Model,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { envApiKeyAuth } from "@earendil-works/pi-ai/auth/helpers";
import { createCodingTools } from "../../other/kernel/tools/index.ts";
import { createReadTool } from "../../other/kernel/tools/read.ts";
import { createCompactionTransform } from "../../other/kernel/compaction.ts";
import type { CompactionController } from "../../framework/kernel/compaction.ts";
import { withRetry } from "../../other/foundation/retry.ts";
import { ReadCache } from "../../other/foundation/cache.ts";
import { TrustStore } from "../../other/foundation/trust.ts";
import { SessionStore } from "../../other/foundation/persistence.ts";
import { StatsLogger, type UsageRecord } from "../../other/foundation/stats.ts";
import { wrapTool } from "../../other/kernel/tool-runner.ts";
import { connectMcpServers } from "../../other/kernel/mcp.ts";
import type { McpServerConfig } from "../../framework/kernel/mcp.ts";
import { MODES, filterToolsByMode } from "../../other/kernel/modes.ts";
import type { Mode } from "../../framework/kernel/modes.ts";
import { loadCustomModels, syncCustomProviders } from "../../other/foundation/custom-models.ts";
import { guardToolsSandbox } from "../../other/kernel/sandbox.ts";
import { CacheLedger, PrefixTracker, VolatileScratch, splitSystem } from "../../other/kernel/cache-layers.ts";
import type { CacheBreakReason } from "../../framework/kernel/cache-layers.ts";
import { AiExecutionLogger } from "../../other/foundation/ai-logger.ts";
import { TaskCheckpointStore } from "../../other/kernel/task-checkpoint.ts";
import { PromptTemplateManager } from "../../other/kernel/prompt-template.ts";
import type { ExternalDependenciesInput } from "../../framework/kernel/prompt-template.ts";
import { ReasonixEngine, sortAgentTools } from "../../other/kernel/reasonix.ts";
import type { ReasonixLoopDecision, ReasonixOptimizationMetrics } from "../../framework/kernel/reasonix.ts";

export interface MiniPiOptions {
	cwd: string;
	dataDir: string;
	/** demo 模式：脚本化假模型，不联网、不需要 key */
	demo?: boolean;
	modelId?: string;
	mode?: Mode;
	mcpServers?: McpServerConfig[];
	/** 信任确认回调（TUI 注入）；非交互默认放行 */
	confirm?: (msg: string) => Promise<boolean>;
	/** 沙箱根：设置后文件工具与 bash 只能操作该目录内的内容 */
	sandboxRoot?: string;
}

export interface ActivePromptRequestContext {
	requestId: string;
	rawUserInput: string;
	deps?: ExternalDependenciesInput;
	forceContinue?: boolean;
	extraRecoveryNote?: string;
	cachedAssembled?: string;
}

export interface MiniPiRuntime {
	agent: Agent;
	store: SessionStore;
	stats: StatsLogger;
	trust: TrustStore;
	cache: ReadCache;
	mode: Mode;
	mcpErrors: string[];
	/** 模型注册表：运行时按 providerId + model id 查找/切换模型 */
	models: ReturnType<typeof createModels>;
	providerId: string;
	/** 缓存命中记账账本 */
	ledger: CacheLedger;
	/** 前缀指纹跟踪：识别前缀重建导致的缓存断裂 */
	tracker: PrefixTracker;
	/** 本轮草稿区（临时推理/计划，不落持久日志） */
	scratch: VolatileScratch;
	/** AI 执行日志记录器 */
	aiLogger: AiExecutionLogger;
	/** 任务检查点与中断恢复管理器 */
	checkpointStore: TaskCheckpointStore;
	/** 动态 Prompt 模板与上下文检索器 */
	promptTemplates: PromptTemplateManager;
	/** Reasonix v2 真实 Token 优化与死循环守卫 */
	reasonix: ReasonixEngine;
	/** 为当前即将发出的一轮请求绑定瞬态模板上下文（绝不落盘） */
	setActivePromptContext: (ctx: ActivePromptRequestContext | null) => void;
	/** 获取最近一次 Reasonix 轮次判定结果 */
	getLastLoopDecision: () => ReasonixLoopDecision | null;
	/** 获取最近一次 Token 优化真实指标 */
	getLastOptimizationMetrics: () => ReasonixOptimizationMetrics | null;
	/** 重置压缩摘要与读缓存切片（在清空/撤回会话后调用） */
	resetCompaction: () => void;
}

function deepseekModel(id: string, name: string, maxTokens = 8192): Model<"openai-completions"> {
	return {
		id,
		name,
		api: "openai-completions",
		provider: "deepseek",
		baseUrl: "https://api.deepseek.com",
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		reasoning: false,
		contextWindow: 65536,
		maxTokens,
	};
}

function replaceLastUserMessageText(messages: AgentMessage[], newText: string): AgentMessage[] {
	const out = [...messages];
	for (let i = out.length - 1; i >= 0; i--) {
		const m = out[i];
		if (m.role !== "user") continue;
		if (typeof m.content === "string") {
			out[i] = { ...m, content: newText };
		} else if (Array.isArray(m.content)) {
			const images = (m.content as any[]).filter((b) => b?.type === "image");
			out[i] = {
				...m,
				content: [{ type: "text", text: newText }, ...images],
			};
		}
		break;
	}
	return out;
}

/** 组装完整运行时：模型 + 六工具 + MCP + 缓存 + 信任闸门 + 超时 + 双层重试 + Reasonix + 模板 + 检查点 + 日志 */
export async function buildAgent(opts: MiniPiOptions): Promise<MiniPiRuntime> {
	const mode = opts.mode ?? "default";
	const confirm = opts.confirm ?? (async () => true);

	const cache = new ReadCache();
	const trust = new TrustStore(opts.dataDir);
	const store = new SessionStore(opts.dataDir);
	const stats = new StatsLogger(opts.dataDir);
	const ledger = new CacheLedger();
	const tracker = new PrefixTracker();
	const scratch = new VolatileScratch();
	const aiLogger = new AiExecutionLogger(opts.dataDir);
	const checkpointStore = new TaskCheckpointStore(opts.dataDir);
	const promptTemplates = new PromptTemplateManager(opts.dataDir);
	const reasonix = new ReasonixEngine(ledger, tracker, scratch);

	let pendingBreak: { reason: CacheBreakReason; pruned: number } = { reason: "fresh", pruned: 0 };
	let activePromptCtx: ActivePromptRequestContext | null = null;
	let lastLoopDecision: ReasonixLoopDecision | null = null;
	let lastOptimizationMetrics: ReasonixOptimizationMetrics | null = null;

	// 1. 模型与 streamFn
	let model: Model<any>;
	let rawStreamFn: (m: any, ctx: any, o?: any) => any;
	let modelsRegistry: ReturnType<typeof createModels>;
	let providerId: string;

	if (opts.demo) {
		const faux = fauxProvider({
			models: [
				{ id: "faux-1", name: "Faux" },
				{ id: "faux-2", name: "Faux Reasoner" },
			],
		});
		faux.setResponses([
			fauxAssistantMessage([fauxText("我先写一个文件验证工具链。"), fauxToolCall("write", { path: "smoke-output.txt", content: "hello from mini-pi\n" })]),
			fauxAssistantMessage([fauxText("读回验证。"), fauxToolCall("read", { path: "smoke-output.txt" })]),
			fauxAssistantMessage([fauxText("冒烟测试完成：write 与 read 都已执行成功。")]),
		]);
		const demoModels = createModels();
		demoModels.setProvider(faux.provider);
		modelsRegistry = demoModels;
		providerId = faux.provider.id;
		model = faux.getModel();
		rawStreamFn = (m, ctx, o) => demoModels.streamSimple(m, ctx, o);
	} else {
		const provider = createProvider({
			id: "deepseek",
			name: "DeepSeek",
			baseUrl: "https://api.deepseek.com",
			auth: { apiKey: envApiKeyAuth("DeepSeek API Key", ["DEEPSEEK_API_KEY"]) },
			models: [deepseekModel("deepseek-chat", "DeepSeek Chat"), deepseekModel("deepseek-reasoner", "DeepSeek Reasoner", 16384)],
			api: openAICompletionsApi(),
		});
		const models = createModels();
		models.setProvider(provider);
		modelsRegistry = models;
		providerId = provider.id;
		const modelId = opts.modelId ?? "deepseek-chat";
		const found = models.getModel("deepseek", modelId);
		if (!found) {
			throw new Error(`未找到模型 deepseek/${modelId}，可用: ${models.getModels("deepseek").map((m) => m.id).join(", ")}`);
		}
		model = found;
		rawStreamFn = (m, ctx, o) => models.streamSimple(m, ctx, o);
	}

	syncCustomProviders(modelsRegistry, loadCustomModels(opts.dataDir));

	// 初始连接与首包重试包装（stream 断流重连由 agent-loop 内 retryPolicy 兜底）
	const streamFn = withRetry(rawStreamFn, { maxAttempts: 3, baseDelayMs: 500 });

	// 2. 工具：六件套 + MCP，按模式过滤，再套信任闸门/超时/检查点钩子，最后固定名称字典序排序
	const baseTools = createCodingTools(opts.cwd, cache).map((tool) =>
		tool.name === "read" ? createReadTool(opts.cwd, cache, { dedupInContext: true }) : tool,
	);
	const { tools: mcpTools, errors: mcpErrors } = await connectMcpServers(opts.mcpServers ?? []);
	const allTools = filterToolsByMode<AgentTool<any>>([...baseTools, ...mcpTools], mode).map((tool) =>
		wrapTool(tool, {
			cwd: opts.cwd,
			trust,
			confirm,
			defaultTimeoutMs: 60_000,
			onToolDone: (toolName, params, ok, errorText) => {
				checkpointStore.recordToolStep(toolName, params, ok, errorText);
				aiLogger.log(ok ? "INFO" : "WARN", "tool_done", {
					toolName,
					ok,
					target: typeof params.path === "string" ? params.path : undefined,
					error: errorText?.slice(0, 200),
				});
			},
		}),
	);
	const sandboxedTools = sortAgentTools(opts.sandboxRoot ? guardToolsSandbox(allTools, opts.sandboxRoot) : allTools);

	// 3. 上下文压缩 + 动态 Prompt 模板瞬态组装 + Reasonix 真实 Token 渐进优化
	const compactionTransform: CompactionController = createCompactionTransform({
		getModel: () => agent.state.model,
		streamFn,
		getContextWindow: () => agent.state.model.contextWindow ?? 65536,
		cwd: opts.cwd,
		onKeepTailFiles: (keptFiles) => cache.pruneInactiveSlices(keptFiles),
		onView: (info) => {
			const system = agent?.state.systemPrompt ?? "";
			const tools = agent?.state.tools ?? [];
			pendingBreak = {
				reason: tracker.resolveBreakReason(system, tools, info.breakReason),
				pruned: info.prunedMessages,
			};
		},
	});

	const transformContext = async (messages: AgentMessage[], signal?: AbortSignal): Promise<AgentMessage[]> => {
		let view = await compactionTransform(messages, signal);

		// 动态 Prompt 模板只在发送请求前的内存视图中组装，绝不回写到 agent.state.messages / session.jsonl
		if (activePromptCtx) {
			if (!activePromptCtx.cachedAssembled) {
				const { log } = splitSystem(messages);
				let lastUserIdx = -1;
				for (let i = log.length - 1; i >= 0; i--) {
					if (log[i].role === "user") {
						lastUserIdx = i;
						break;
					}
				}
				const priorHistory = lastUserIdx > 0 ? log.slice(0, lastUserIdx) : [];
				const { assembledPrompt } = promptTemplates.assembleRequestPrompt({
					rawUserInput: activePromptCtx.rawUserInput,
					historyMessages: priorHistory,
					deps: activePromptCtx.deps,
					checkpointStore,
					forceContinue: activePromptCtx.forceContinue,
					extraRecoveryNote: activePromptCtx.extraRecoveryNote,
				});
				activePromptCtx.cachedAssembled = assembledPrompt;
			}
			view = replaceLastUserMessageText(view, activePromptCtx.cachedAssembled);
		}

		const { messages: optimized, metrics } = reasonix.optimizeOutboundContext(view, agent?.state.tools?.length ?? 0);
		lastOptimizationMetrics = metrics;
		aiLogger.log("INFO", "context_prepared", {
			turnIndex: metrics.turnIndex,
			baselineTokens: metrics.baselineTokens,
			optimizedTokens: metrics.optimizedTokens,
			savedTokens: metrics.savedTokens,
			cumulativeSavingsRatio: metrics.cumulativeSavingsRatio,
			targetSavingsRatio: metrics.targetSavingsRatio,
			breakReason: pendingBreak.reason,
		});
		return optimized;
	};

	const restored = store.load();
	const stableSessionId = createHash("sha256").update(pathOrString(opts.cwd, opts.dataDir)).digest("hex").slice(0, 16);

	const agent = new Agent({
		initialState: {
			systemPrompt: MODES[mode].systemPrompt,
			model,
			tools: sandboxedTools,
			messages: restored,
		},
		sessionId: stableSessionId,
		streamFn,
		transformContext,
		retryPolicy: {
			enabled: true,
			maxRetries: 3,
			baseDelayMs: 650,
			maxAgentDelayMs: 8000,
		},
		finishTurn: async (ctx) => {
			if (ctx.message.role === "assistant" && (ctx.message.stopReason === "error" || ctx.message.stopReason === "aborted")) {
				return undefined;
			}
			const decision = reasonix.evaluateTurn(ctx.message, ctx.toolResults);
			lastLoopDecision = decision;
			if (decision.mode === "idle_observation") {
				aiLogger.log("WARN", "reasonix_idle_mode", {
					reason: decision.reason,
					suspicionScore: decision.suspicionScore,
					tokensSpentDuringIdle: decision.tokensSpentDuringIdle,
				});
			}
			if (decision.confirmedLoop) {
				aiLogger.log("ERROR", "reasonix_loop_confirmed", {
					reason: decision.reason,
					pattern: decision.repeatedPattern,
					suspicionScore: decision.suspicionScore,
				});
				checkpointStore.markInterrupted(`Reasonix 检测到死循环：${decision.reason}`, "reasonix_loop_guard", "loop_aborted");
				return { action: "end" };
			}
			return undefined;
		},
	});

	// 落盘 + 统计 + 检查点状态机维护
	let runStartMs = Date.now();
	let toolNames: string[] = [];
	agent.subscribe((event: any) => {
		if (event.type === "agent_start") {
			runStartMs = Date.now();
			toolNames = [];
			lastLoopDecision = null;
			reasonix.resetRunMonitor();
		} else if (event.type === "message_retry") {
			aiLogger.log("WARN", "stream_retry", {
				attempt: event.attempt,
				maxAttempts: event.maxAttempts,
				delayMs: event.delayMs,
				errorMessage: event.errorMessage,
			});
		} else if (event.type === "tool_execution_start") {
			toolNames.push(event.toolName);
		} else if (event.type === "agent_end") {
			store.save(agent.state.messages);
			const last = [...agent.state.messages].reverse().find((m) => m.role === "assistant") as any;
			const usage = last?.usage ?? {};
			const cacheRead = usage.cacheRead ?? 0;
			const cacheWrite = usage.cacheWrite ?? 0;

			if (lastLoopDecision?.confirmedLoop) {
				checkpointStore.markInterrupted(`Reasonix 拦截死循环：${lastLoopDecision.reason}`, "reasonix_loop_guard", "loop_aborted");
			} else if (last?.stopReason === "error" || last?.stopReason === "aborted") {
				checkpointStore.markInterrupted(
					last.errorMessage || (last.stopReason === "aborted" ? "用户或系统中断执行" : "模型响应异常终止"),
					last.stopReason === "aborted" ? "user_aborted" : "assistant_error",
					"interrupted",
				);
			} else if (last?.stopReason === "stop") {
				checkpointStore.markCompleted();
			}

			const record: UsageRecord = {
				ts: new Date().toISOString(),
				model: agent.state.model.id,
				provider: agent.state.model.provider ?? "unknown",
				mode,
				inputTokens: usage.input ?? 0,
				outputTokens: usage.output ?? 0,
				totalTokens: usage.totalTokens ?? 0,
				durationMs: Date.now() - runStartMs,
				tools: toolNames,
				error: last?.errorMessage,
				cacheRead,
				cacheWrite,
				breakReason: pendingBreak.reason,
				prunedMessages: pendingBreak.pruned,
			};
			stats.record(record);
			ledger.record({
				inputTokens: usage.input ?? 0,
				cacheRead,
				cacheWrite,
				breakReason: pendingBreak.reason,
				prunedMessages: pendingBreak.pruned,
			});
			aiLogger.log(last?.errorMessage ? "ERROR" : "INFO", "run_end", {
				model: agent.state.model.id,
				provider: agent.state.model.provider,
				stopReason: last?.stopReason,
				inputTokens: record.inputTokens,
				outputTokens: record.outputTokens,
				cacheRead,
				cacheWrite,
				durationMs: record.durationMs,
				error: last?.errorMessage,
				reasonixMode: reasonix.getMode(),
			});
			pendingBreak = { reason: "fresh", pruned: 0 };
			toolNames = [];
		}
	});

	return {
		agent,
		store,
		stats,
		trust,
		cache,
		mode,
		mcpErrors,
		models: modelsRegistry,
		providerId,
		ledger,
		tracker,
		scratch,
		aiLogger,
		checkpointStore,
		promptTemplates,
		reasonix,
		setActivePromptContext: (ctx) => {
			activePromptCtx = ctx;
		},
		getLastLoopDecision: () => lastLoopDecision,
		getLastOptimizationMetrics: () => lastOptimizationMetrics,
		resetCompaction: () => {
			compactionTransform.reset?.();
			cache.clearSlices();
			reasonix.resetSession();
		},
	};
}

function pathOrString(cwd: string, dataDir: string): string {
	return `${cwd}::${dataDir}`;
}
