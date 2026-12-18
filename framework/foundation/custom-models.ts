/**
 * 自定义模型管理：.mini-pi/models.json 落库 + 运行时注册。
 * - 将唯一内部配置标识 `configId` 与实际发送给上游厂商接口的 Model ID (`id`) 解耦
 * - 同一 Model ID（例如 gpt-4o / deepseek-chat）可在不同 API Key 或不同 baseUrl/endpoint 下共存
 * - 仅阻止完全相同的 (baseUrl + id + apiKey) 重复配置
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { createProvider, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

/** models.json 中的一个自定义模型条目（OpenAI 兼容端点） */
export interface CustomModelEntry {
	/** 唯一配置 ID，用于在系统内区分不同 Key/BaseUrl 的同名模型；旧条目自动兼容回填 */
	configId?: string;
	/** 上游推理请求使用的真实 Model ID */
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

export function customProviderId(configIdOrModelId: string): string {
	return CUSTOM_PROVIDER_PREFIX + configIdOrModelId;
}

function modelsFile(dataDir: string): string {
	return path.join(dataDir, "models.json");
}

function normalizeUrl(url: string): string {
	return url.trim().replace(/\/+$/, "").toLowerCase();
}

function normalizeApiKey(key?: string): string {
	return (key ?? "").trim();
}

export function generateCustomConfigId(modelId: string, existingIds: Set<string>): string {
	const slug = modelId.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 32) || "model";
	let idx = 1;
	if (!existingIds.has(slug)) {
		return slug;
	}
	while (existingIds.has(`${slug}#${idx}`)) {
		idx += 1;
	}
	return `${slug}#${idx}`;
}

export function ensureCustomConfigIds(entries: CustomModelEntry[]): CustomModelEntry[] {
	const used = new Set<string>();
	return entries.map((entry, idx) => {
		let cid = typeof entry.configId === "string" ? entry.configId.trim() : "";
		if (!cid || used.has(cid)) {
			// 旧数据兼容：优先沿用 id（若不冲突），否则基于 id+baseUrl+idx 生成稳定唯一标识
			const cleanId = entry.id.trim();
			if (!used.has(cleanId) && !entries.some((other, oIdx) => oIdx !== idx && other.configId?.trim() === cleanId)) {
				cid = cleanId;
			} else {
				const hash = createHash("sha1")
					.update(`${entry.id}|${entry.baseUrl}|${entry.apiKey ?? ""}|${idx}`)
					.digest("hex")
					.slice(0, 6);
				cid = `${cleanId.slice(0, 28)}-${hash}`;
				while (used.has(cid)) {
					cid = `${cid}-x`;
				}
			}
		}
		used.add(cid);
		return {
			...entry,
			configId: cid,
		};
	});
}

/** 仅当 modelId + baseUrl + apiKey 三者同时一致时才判定为重复配置 */
export function isDuplicateCustomModelConfig(
	entries: CustomModelEntry[],
	candidate: Pick<CustomModelEntry, "id" | "baseUrl" | "apiKey">,
	ignoreConfigId?: string,
): boolean {
	const cId = candidate.id.trim();
	const cUrl = normalizeUrl(candidate.baseUrl);
	const cKey = normalizeApiKey(candidate.apiKey);
	return entries.some((item) => {
		if (ignoreConfigId && item.configId === ignoreConfigId) return false;
		return (
			item.id.trim() === cId &&
			normalizeUrl(item.baseUrl) === cUrl &&
			normalizeApiKey(item.apiKey) === cKey
		);
	});
}

/** 读取自定义模型列表；文件不存在或损坏时返回空列表，不 crash */
export function loadCustomModels(dataDir: string): CustomModelEntry[] {
	try {
		const raw = fs.readFileSync(modelsFile(dataDir), "utf8");
		const parsed = JSON.parse(raw);
		const models = Array.isArray(parsed?.models) ? parsed.models : [];
		const valid = models.filter((m: any) => typeof m?.id === "string" && typeof m?.baseUrl === "string");
		return ensureCustomConfigIds(valid);
	} catch {
		return [];
	}
}

/** 原子写：先写临时文件再 rename，避免写一半留损坏 JSON */
export function saveCustomModels(dataDir: string, entries: CustomModelEntry[]): CustomModelEntry[] {
	const normalized = ensureCustomConfigIds(entries);
	fs.mkdirSync(dataDir, { recursive: true });
	const file = modelsFile(dataDir);
	const tmp = file + ".tmp";
	fs.writeFileSync(tmp, JSON.stringify({ models: normalized }, null, "\t") + "\n", "utf8");
	fs.renameSync(tmp, file);
	return normalized;
}

/** 把一个 JSON 条目构造成可注册的 provider（openai-completions 兼容端点） */
export function buildCustomProvider(entry: CustomModelEntry) {
	const cid = entry.configId?.trim() || entry.id.trim();
	const providerId = customProviderId(cid);
	const displayName = entry.name?.trim() || entry.id;
	const model: Model<"openai-completions"> = {
		id: entry.id,
		name: displayName,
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
		name: displayName,
		baseUrl: entry.baseUrl,
		auth: {
			apiKey: {
				name: `${displayName} API Key`,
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
	const normalized = ensureCustomConfigIds(entries);
	for (const provider of models.getProviders()) {
		if (String(provider.id).startsWith(CUSTOM_PROVIDER_PREFIX)) {
			try {
				models.deleteProvider(provider.id);
			} catch {
				// 单个删除失败不阻断其余清理
			}
		}
	}
	for (const entry of normalized) {
		try {
			models.setProvider(buildCustomProvider(entry));
		} catch (err) {
			console.warn(`[custom-models] 注册 ${entry.id} (${entry.configId}) 失败:`, (err as Error).message);
		}
	}
}
