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
export declare const CUSTOM_PROVIDER_PREFIX = "custom:";
export declare function customProviderId(configIdOrModelId: string): string;
export declare function generateCustomConfigId(modelId: string, existingIds: Set<string>): string;
export declare function ensureCustomConfigIds(entries: CustomModelEntry[]): CustomModelEntry[];
/** 仅当 modelId + baseUrl + apiKey 三者同时一致时才判定为重复配置 */
export declare function isDuplicateCustomModelConfig(entries: CustomModelEntry[], candidate: Pick<CustomModelEntry, "id" | "baseUrl" | "apiKey">, ignoreConfigId?: string): boolean;
/** 读取自定义模型列表；文件不存在或损坏时返回空列表，不 crash */
export declare function loadCustomModels(dataDir: string): CustomModelEntry[];
/** 原子写：先写临时文件再 rename，避免写一半留损坏 JSON */
export declare function saveCustomModels(dataDir: string, entries: CustomModelEntry[]): CustomModelEntry[];
/** 把一个 JSON 条目构造成可注册的 provider（openai-completions 兼容端点） */
export declare function buildCustomProvider(entry: CustomModelEntry): import("@earendil-works/pi-ai").Provider<"openai-completions">;
/** 全量重建自定义 provider 注册：删除所有 custom:* 后按 entries 重建 */
export declare function syncCustomProviders(models: any, entries: CustomModelEntry[]): void;
