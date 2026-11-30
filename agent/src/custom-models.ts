/**
 * 自定义模型管理：.mini-pi/models.json 落库 + 运行时注册。
 * 对齐上游 pi 的约定（vendor/ai 注释中的 models.json 自定义 provider）：
 * 每个条目注册为独立 provider（auth 是 provider 级，key 各自独立），
 * api 统一走 openai-completions（OpenAI 兼容端点），model.baseUrl 逐模型生效。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createProvider, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

/** models.json 中的一个自定义模型条目（OpenAI 兼容端点） */
export interface CustomModelEntry {
	id: string;
	name?: string;
	baseUrl: string;
	/** 留空时注入占位 key（本地免 key 服务如 Ollama） */
	apiKey?: string;
	contextWindow?: number;
	maxTokens?: number;
	reasoning?: boolean;
	vision?: boolean;
}

export const CUSTOM_PROVIDER_PREFIX = "custom:";

export function customProviderId(id: string): string {
	return CUSTOM_PROVIDER_PREFIX + id;
}

function modelsFile(dataDir: string): string {
	return path.join(dataDir, "models.json");
}

/** 读取自定义模型列表；文件不存在或损坏时返回空列表，不 crash（与 trust.json 同容错风格） */
export function loadCustomModels(dataDir: string): CustomModelEntry[] {
	try {
		const raw = fs.readFileSync(modelsFile(dataDir), "utf8");
		const parsed = JSON.parse(raw);
		const models = Array.isArray(parsed?.models) ? parsed.models : [];
		return models.filter((m: any) => typeof m?.id === "string" && typeof m?.baseUrl === "string");
	} catch {
		return [];
	}
}

/** 原子写：先写临时文件再 rename，避免写一半留损坏 JSON */
export function saveCustomModels(dataDir: string, entries: CustomModelEntry[]): void {
	fs.mkdirSync(dataDir, { recursive: true });
	const file = modelsFile(dataDir);
	const tmp = file + ".tmp";
	fs.writeFileSync(tmp, JSON.stringify({ models: entries }, null, "\t") + "\n", "utf8");
	fs.renameSync(tmp, file);
}

/** 把一个 JSON 条目构造成可注册的 provider（openai-completions 兼容端点） */
export function buildCustomProvider(entry: CustomModelEntry) {
	const providerId = customProviderId(entry.id);
	const model: Model<"openai-completions"> = {
		id: entry.id,
		name: entry.name || entry.id,
		api: "openai-completions",
		provider: providerId,
		baseUrl: entry.baseUrl,
		input: entry.vision ? ["text", "image"] : ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		reasoning: !!entry.reasoning,
		contextWindow: entry.contextWindow ?? 65536,
		maxTokens: entry.maxTokens ?? 8192,
	};
	return createProvider({
		id: providerId,
		name: entry.name || entry.id,
		baseUrl: entry.baseUrl,
		auth: {
			apiKey: {
				name: `${entry.name || entry.id} API Key`,
				resolve: async () => ({
					auth: { apiKey: entry.apiKey || "not-needed" },
					source: ".mini-pi/models.json",
				}),
			},
		},
		models: [model],
		api: openAICompletionsApi(),
	});
}

/** 全量重建自定义 provider 注册：删除所有 custom:* 后按 entries 重建 */
export function syncCustomProviders(models: any, entries: CustomModelEntry[]): void {
	for (const provider of models.getProviders()) {
		if (String(provider.id).startsWith(CUSTOM_PROVIDER_PREFIX)) {
			try {
				models.deleteProvider(provider.id);
			} catch {
				// 单个删除失败不阻断其余清理
			}
		}
	}
	for (const entry of entries) {
		try {
			models.setProvider(buildCustomProvider(entry));
		} catch (err) {
			console.warn(`[custom-models] 注册 ${entry.id} 失败:`, (err as Error).message);
		}
	}
}
