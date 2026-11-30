import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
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
import { createCodingTools } from "./tools/index.ts";
import { createReadTool } from "./tools/read.ts";
import { createCompactionTransform, type CompactionController } from "./compaction.ts";
import { withRetry } from "./retry.ts";
import { ReadCache } from "./cache.ts";
import { TrustStore } from "./trust.ts";
import { SessionStore } from "./persistence.ts";
import { StatsLogger, type UsageRecord } from "./stats.ts";
import { wrapTool } from "./tool-runner.ts";
import { connectMcpServers, type McpServerConfig } from "./mcp.ts";
import { MODES, filterToolsByMode, type Mode } from "./modes.ts";
import { loadCustomModels, syncCustomProviders } from "./custom-models.ts";
import { guardToolsSandbox } from "./sandbox.ts";
import { CacheLedger, PrefixTracker, VolatileScratch, type CacheBreakReason } from "./cache-layers.ts";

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

/** 组装完整运行时：模型 + 四工具 + MCP + 缓存 + 信任闸门 + 超时 + 重试 + 压缩 + 持久化钩子 */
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
	// 本轮缓存断裂原因与裁剪条数（transformContext 回调写入，agent_end 落库后清空）
	let pendingBreak: { reason: CacheBreakReason; pruned: number } = { reason: "fresh", pruned: 0 };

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

	// 自定义模型：启动时从 .mini-pi/models.json 加载并注册（demo 下同样可用，走真实网络）
	syncCustomProviders(modelsRegistry, loadCustomModels(opts.dataDir));

	// 重试包装
	const streamFn = withRetry(rawStreamFn, { maxAttempts: 3, baseDelayMs: 500 });

	// 2. 工具：六件套 + MCP，按模式过滤，再套信任闸门与超时；读取工具开启上下文切片去重防循环
	const baseTools = createCodingTools(opts.cwd, cache).map((tool) =>
		tool.name === "read" ? createReadTool(opts.cwd, cache, { dedupInContext: true }) : tool,
	);
	const { tools: mcpTools, errors: mcpErrors } = await connectMcpServers(opts.mcpServers ?? []);
	const allTools = filterToolsByMode<AgentTool<any>>([...baseTools, ...mcpTools], mode).map((tool) =>
		wrapTool(tool, { cwd: opts.cwd, trust, confirm, defaultTimeoutMs: 60_000 }),
	);
	// 沙箱：pi-agent 模式下强制把工具限制在工作区根内
	const sandboxedTools = opts.sandboxRoot ? guardToolsSandbox(allTools, opts.sandboxRoot) : allTools;

	// 3. 上下文压缩（getter 迟绑定：切模型后摘要与阈值读当前模型；onView 记账缓存断裂原因）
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

	// 4. 恢复历史会话
	const restored = store.load();

	const agent = new Agent({
		initialState: {
			systemPrompt: MODES[mode].systemPrompt,
			model,
			tools: sandboxedTools,
			messages: restored,
		},
		streamFn,
		transformContext: compactionTransform,
	});

	// 5. 落盘 + 用量统计：每轮结束持久化，记录 token/耗时/工具
	const startedAt = Date.now();
	let toolNames: string[] = [];
	agent.subscribe((event) => {
		if (event.type === "tool_execution_start") {
			toolNames.push(event.toolName);
		} else if (event.type === "agent_end") {
			store.save(agent.state.messages);
			const last = [...agent.state.messages].reverse().find((m) => m.role === "assistant") as any;
			const usage = last?.usage ?? {};
			const cacheRead = usage.cacheRead ?? 0;
			const cacheWrite = usage.cacheWrite ?? 0;
			const record: UsageRecord = {
				ts: new Date().toISOString(),
				model: agent.state.model.id,
				provider: agent.state.model.provider ?? "unknown",
				mode,
				inputTokens: usage.input ?? 0,
				outputTokens: usage.output ?? 0,
				totalTokens: usage.totalTokens ?? 0,
				durationMs: Date.now() - startedAt,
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
		resetCompaction: () => {
			compactionTransform.reset?.();
			cache.clearSlices();
		},
	};
}
