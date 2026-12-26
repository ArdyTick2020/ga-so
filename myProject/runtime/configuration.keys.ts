/**
 * runtime/configuration.keys.ts —— Runtime 配置系统的关键字与结构权威定义。
 *
 * 职责（propmt-8 §5）：
 * - 明确规定 Agent 配置文件中，哪些 Key 是本程序能够识别、支持和使用的；
 * - 定义每个 Key 的：名称、所属节点、数据类型、是否必填、缺省行为、有效值
 *   约束、用途、所属节点是否允许扩展、校验规则；
 * - 提供统一的校验入口 validateConfiguration()——configuration.parse.ts 只消费
 *   本文件的注册表与校验函数，绝不维护第二套字段清单（§5.4 单一事实源）；
 *   runtime/model 通过本文件导出的类型消费配置节点（同样不再自建字段定义）。
 *
 * 识别规则（§5.2）：JSON/YAML 语法允许任意 Key ≠ 本程序允许任意 Key。
 * 只有在本注册表中定义的 Key 才会被识别与使用；未定义 Key 产生显式错误
 * （逐字段定位，不静默接受、不自动映射、不透传给 Provider）。
 *
 * 字段依据（§5.3 不凭空猜测）：
 * - model.apiKey / baseURL：OpenAI/Anthropic SDK 的 apiKey/baseURL 构造参数，
 *   仓库既有 custom-models.ts 与 agent-factory.ts 的 baseUrl/apiKey 先例；
 * - apiKey 缺省行为 = Provider 环境变量回退（OpenAI OPENAI_API_KEY、
 *   Anthropic ANTHROPIC_API_KEY、DeepSeek DEEPSEEK_API_KEY——三家 SDK 官方
 *   环境变量约定，Vercel AI SDK 同款设计）；apiKey/baseURL 组合支持兼容端点
 *   （如 DeepSeek 的 OpenAI 兼容端点）；
 * - model.params：framework2 GenerationParams 的公共生成参数（temperature/topP/
 *   maxOutputTokens/stopSequences），约束域与 framework2 一致（temperature [0,2]、
 *   topP (0,1]、maxOutputTokens ≥1、stopSequences ≤4——OpenAI/Anthropic 双双
 *   上限 4 条，docs/research.md §1.1/§1.3）；
 * - 不定义 MCP/Plugin/Skill 等未来模块的配置节点（§6.7）。
 */

import { aggregateErrors, recoverable, type AgentError } from "../shares/errors.ts";

/* ---------- 配置节点类型（权威定义，model 模块消费同一套类型） ---------- */

/** 模型生成参数默认值（framework2 GenerationParams 的配置侧投影）。 */
export interface ModelParamsConfig {
	/** 采样温度，域 [0, 2]。缺省 = Provider 默认。 */
	readonly temperature?: number;
	/** 核采样概率质量，域 (0, 1]。缺省 = Provider 默认。 */
	readonly topP?: number;
	/** 单次请求最大输出 token，整数 ≥1。缺省 = Provider 默认（Anthropic 请求级必填，
	 *  由 runtime/model 提供协议要求的安全缺省，见 model/call.ts）。 */
	readonly maxOutputTokens?: number;
	/** 停止序列，1–4 条非空字符串（OpenAI stop / Anthropic stop_sequences 上限）。 */
	readonly stopSequences?: readonly string[];
}

/** model 配置节点（解析与校验后的规范化形态）。 */
export interface ModelConfigNode {
	/** Provider 标识（runtime/model 注册表中的 providerId）。 */
	readonly provider: string;
	/** 模型 ID（Provider 命名空间内）。 */
	readonly id: string;
	/** API Key。缺省 = 回退到 Provider 环境变量（DEEPSEEK_API_KEY 等）；两者皆缺 → 模型初始化失败。 */
	readonly apiKey?: string;
	/** API 端点覆盖（http/https URL）。缺省 = Provider 注册表默认端点。 */
	readonly baseURL?: string;
	/** 生成参数默认值；请求级 generation 同名字段优先（framework2 §7 请求级配置）。 */
	readonly params?: ModelParamsConfig;
}

/* ---------- Key 注册表 ---------- */

/** 校验上下文：用于错误定位。 */
export interface KeyValidationContext {
	/** 配置文件显示位置（如 .agent/agent.config.yml）。 */
	readonly location: string;
}

/** 单个配置 Key 的规范条目（§5.3 要求的全部八项元数据）。 */
export interface ConfigKeySpec {
	/** 完整路径（如 model.provider；根节点 Key 无点号）。 */
	readonly path: string;
	/** 所属配置节点（根节点为 "."）。 */
	readonly node: "." | "model" | "model.params";
	/** 数据类型。 */
	readonly type: "object" | "string" | "number" | "boolean" | "string[]";
	/** 是否必填。 */
	readonly required: boolean;
	/** 缺省行为说明（无缺省值注入时描述缺省语义）。 */
	readonly defaultBehavior: string;
	/** 有效值约束（人类可读；机器校验在 validate 内实现）。 */
	readonly constraints: string;
	/** 字段用途。 */
	readonly purpose: string;
	/** 所属节点是否允许扩展（未定义子 Key 是否可接受）。 */
	readonly extensible: false;
	/** 校验函数：返回本 Key 的问题列表（空 = 通过）。value 已是原始解析值。 */
	readonly validate: (value: unknown, ctx: KeyValidationContext) => readonly AgentError[];
}

/* ---- 复用校验器 ---- */

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/** 敏感值在错误信息中的显示约定：绝不回显内容。 */
const SENSITIVE_DISPLAY = "值已省略（敏感信息）";

function typeIssue(spec: ConfigKeySpec, ctx: KeyValidationContext, actual: string, extra?: string): AgentError {
	return recoverable("configuration", "CONFIG_TYPE_MISMATCH", `配置项 ${spec.path} 类型错误：期望 ${spec.type}，实际为 ${actual}${extra ? `（${extra}）` : ""}。`, {
		location: ctx.location,
		path: spec.path,
		hint: `参考 ${spec.path} 的约束：${spec.constraints}`,
	});
}

/** 字符串类 Key 校验器工厂。 */
function stringKey(opts: {
	path: string;
	node: "." | "model";
	required: boolean;
	defaultBehavior: string;
	constraints: string;
	purpose: string;
	validate?: (text: string, ctx: KeyValidationContext) => AgentError | undefined;
	sensitive?: boolean;
}): ConfigKeySpec {
	const spec: ConfigKeySpec = {
		path: opts.path,
		node: opts.node,
		type: "string",
		required: opts.required,
		defaultBehavior: opts.defaultBehavior,
		constraints: opts.constraints,
		purpose: opts.purpose,
		extensible: false,
		validate: (value, ctx) => {
			if (typeof value !== "string") {
				return [typeIssue(spec, ctx, value === null ? "null" : typeof value)];
			}
			const text = value.trim();
			if (text.length === 0) {
				return [
					recoverable("configuration", "CONFIG_EMPTY_VALUE", `配置项 ${opts.path} 不能为空白字符串。`, {
						location: ctx.location,
						path: opts.path,
					}),
				];
			}
			const issue = opts.validate?.(text, ctx);
			return issue ? [issue] : [];
		},
	};
	return spec;
}

/* ---- 具体注册表 ---- */

/** Provider 标识约束：小写字母开头的 [a-z0-9_-]，与 runtime/model 注册表 id 形态一致。 */
const PROVIDER_PATTERN = /^[a-z][a-z0-9_-]*$/;

/** http/https URL 校验（baseURL）。 */
function isValidHttpUrl(text: string): boolean {
	try {
		const url = new URL(text);
		return url.protocol === "http:" || url.protocol === "https:";
	} catch {
		return false;
	}
}

/** model.params 节点下已注册的 Key（用于未知子 Key 检测与遍历校验）。 */
const MODEL_PARAMS_KEYS: readonly ConfigKeySpec[] = [
	{
		path: "model.params.temperature",
		node: "model.params",
		type: "number",
		required: false,
		defaultBehavior: "缺省 = Provider 默认采样参数（不做注入）。",
		constraints: "number，域 [0, 2]（framework2 GenerationParams.temperature）。",
		purpose: "采样温度默认值；请求级 generation.temperature 优先。",
		extensible: false,
		validate: (value, ctx) => {
			if (typeof value !== "number" || Number.isNaN(value)) return [typeIssue(MODEL_PARAMS_KEYS[0], ctx, typeof value)];
			if (value < 0 || value > 2) {
				return [
					recoverable("configuration", "CONFIG_OUT_OF_RANGE", `配置项 model.params.temperature 超出有效域 [0, 2]：收到 ${value}。`, {
						location: ctx.location,
						path: "model.params.temperature",
					}),
				];
			}
			return [];
		},
	},
	{
		path: "model.params.topP",
		node: "model.params",
		type: "number",
		required: false,
		defaultBehavior: "缺省 = Provider 默认采样参数（不做注入）。",
		constraints: "number，域 (0, 1]。",
		purpose: "核采样概率质量默认值；请求级 generation.topP 优先。",
		extensible: false,
		validate: (value, ctx) => {
			if (typeof value !== "number" || Number.isNaN(value)) return [typeIssue(MODEL_PARAMS_KEYS[1], ctx, typeof value)];
			if (value <= 0 || value > 1) {
				return [
					recoverable("configuration", "CONFIG_OUT_OF_RANGE", `配置项 model.params.topP 超出有效域 (0, 1]：收到 ${value}。`, {
						location: ctx.location,
						path: "model.params.topP",
					}),
				];
			}
			return [];
		},
	},
	{
		path: "model.params.maxOutputTokens",
		node: "model.params",
		type: "number",
		required: false,
		defaultBehavior: "缺省 = Provider 默认；Anthropic 请求级必填时由 runtime/model 提供安全缺省。",
		constraints: "整数，≥1。",
		purpose: "单次请求最大输出 token 默认值；请求级 generation.maxOutputTokens 优先。",
		extensible: false,
		validate: (value, ctx) => {
			if (typeof value !== "number" || Number.isNaN(value)) return [typeIssue(MODEL_PARAMS_KEYS[2], ctx, typeof value)];
			if (!Number.isInteger(value) || value < 1) {
				return [
					recoverable("configuration", "CONFIG_OUT_OF_RANGE", `配置项 model.params.maxOutputTokens 必须为 ≥1 的整数：收到 ${value}。`, {
						location: ctx.location,
						path: "model.params.maxOutputTokens",
					}),
				];
			}
			return [];
		},
	},
	{
		path: "model.params.stopSequences",
		node: "model.params",
		type: "string[]",
		required: false,
		defaultBehavior: "缺省 = 不附加停止序列。",
		constraints: "字符串数组，1–4 条，每条非空（OpenAI stop / Anthropic stop_sequences 上限 4）。",
		purpose: "停止序列默认值；请求级 generation.stopSequences 优先。",
		extensible: false,
		validate: (value, ctx) => {
			if (!Array.isArray(value)) return [typeIssue(MODEL_PARAMS_KEYS[3], ctx, typeof value)];
			const issues: AgentError[] = [];
			if (value.length < 1 || value.length > 4) {
				issues.push(
					recoverable("configuration", "CONFIG_OUT_OF_RANGE", `配置项 model.params.stopSequences 条数须为 1–4：收到 ${value.length} 条。`, {
						location: ctx.location,
						path: "model.params.stopSequences",
					}),
				);
			}
			for (let i = 0; i < value.length; i++) {
				const item = value[i];
				if (typeof item !== "string" || item.trim().length === 0) {
					issues.push(
						recoverable("configuration", "CONFIG_TYPE_MISMATCH", `配置项 model.params.stopSequences[${i}] 必须为非空字符串。`, {
							location: ctx.location,
							path: `model.params.stopSequences[${i}]`,
						}),
					);
				}
			}
			return issues;
		},
	},
];

/** model.params 节点规范。 */
const MODEL_PARAMS_KEY: ConfigKeySpec = {
	path: "model.params",
	node: "model",
	type: "object",
	required: false,
	defaultBehavior: "缺省 = 不设置任何生成参数默认值。",
	constraints: "object，仅允许 temperature/topP/maxOutputTokens/stopSequences 四个已注册子 Key。",
	purpose: "模型生成参数默认值集合（framework2 GenerationParams 投影）。",
	extensible: false,
	validate: (value, ctx) => {
		if (!isPlainObject(value)) return [typeIssue(MODEL_PARAMS_KEY, ctx, Array.isArray(value) ? "array" : typeof value)];
		const issues: AgentError[] = [];
		for (const [key, child] of Object.entries(value)) {
			const spec = MODEL_PARAMS_KEYS.find((k) => k.path === `model.params.${key}`);
			if (spec === undefined) {
				issues.push(
					recoverable("configuration", "CONFIG_UNKNOWN_KEY", `未定义的配置 Key：model.params.${key}（本程序不识别该配置项）。`, {
						location: ctx.location,
						path: `model.params.${key}`,
						hint: "支持的 Key 见 runtime/configuration.keys.ts。",
					}),
				);
				continue;
			}
			issues.push(...spec.validate(child, ctx));
		}
		return issues;
	},
};

/** 全部已注册配置 Key（权威清单；§5.3 八项元数据齐备）。 */
export const CONFIGURATION_KEYS: readonly ConfigKeySpec[] = [
	{
		path: "model",
		node: ".",
		type: "object",
		required: true,
		defaultBehavior: "必填节点：缺失时配置校验失败（Agent 无模型无法运行）。",
		constraints: "object，仅允许 provider/id/apiKey/baseURL/params 五个已注册子 Key。",
		purpose: "模型配置节点：runtime/model 的唯一模型配置来源。",
		extensible: false,
		validate: () => [], // 子节点校验由 validateConfiguration 统一遍历（需要子 Key 清单）
	},
	stringKey({
		path: "model.provider",
		node: "model",
		required: true,
		defaultBehavior: "必填，无缺省。",
		constraints: `string，匹配 ${PROVIDER_PATTERN}（小写字母开头的 provider id）。`,
		purpose: "Provider 标识；runtime/model 注册表按此解析 Provider。",
		validate: (text, ctx) =>
			PROVIDER_PATTERN.test(text)
				? undefined
				: recoverable("configuration", "CONFIG_INVALID_VALUE", `配置项 model.provider 不是合法的 Provider 标识：格式须为小写字母开头、仅含 [a-z0-9_-]。`, {
						location: ctx.location,
						path: "model.provider",
						hint: "示例：deepseek / openai / anthropic。",
					}),
	}),
	stringKey({
		path: "model.id",
		node: "model",
		required: true,
		defaultBehavior: "必填，无缺省。",
		constraints: "string，非空（去除首尾空白后）。",
		purpose: "模型 ID（Provider 命名空间内）；runtime/model 据此解析具体模型。",
	}),
	stringKey({
		path: "model.apiKey",
		node: "model",
		required: false,
		defaultBehavior: "缺省 = 回退 Provider 环境变量（deepseek→DEEPSEEK_API_KEY，openai→OPENAI_API_KEY，anthropic→ANTHROPIC_API_KEY）；两者皆缺时模型初始化失败。",
		constraints: "string，非空。敏感信息：错误与日志中绝不回显值。",
		purpose: "模型 API Key；支持兼容端点场景下的显式注入。",
		validate: (_text, _ctx) => undefined, // 值不参与格式校验（任意字符串均可能合法；绝不回显）
	}),
	stringKey({
		path: "model.baseURL",
		node: "model",
		required: false,
		defaultBehavior: "缺省 = Provider 注册表默认端点（deepseek: https://api.deepseek.com，openai: https://api.openai.com/v1，anthropic: https://api.anthropic.com）。",
		constraints: "string，合法的 http/https URL。",
		purpose: "API 端点覆盖（兼容网关/代理场景，仓库 custom-models 先例）。",
		validate: (text, ctx) =>
			isValidHttpUrl(text)
				? undefined
				: recoverable("configuration", "CONFIG_INVALID_VALUE", `配置项 model.baseURL 不是合法的 http/https URL（值不回显，可能含凭据信息）。`, {
						location: ctx.location,
						path: "model.baseURL",
						hint: "示例：https://api.example.com/v1",
					}),
	}),
	MODEL_PARAMS_KEY,
];

/* ---------- 校验入口（configuration.parse.ts 的唯一校验依赖） ---------- */

/** 校验结果：规范化后的配置值 + 全部问题（逐字段定位）。 */
export interface ConfigurationValidationResult {
	/** 校验通过部分的规范化值（仅在对应节点合法时有意义；parse 在 issues 非空时不使用）。 */
	readonly values: { model?: ModelConfigNode };
	/** 全部校验问题（每个问题定位到具体字段路径）。 */
	readonly issues: readonly AgentError[];
}

/**
 * 对已解析的配置对象做完整校验（Key 识别 + 类型 + 必填 + 约束）并规范化。
 * raw 非 JSON 对象（数组/标量/null）时同样产出问题。
 */
export function validateConfiguration(raw: unknown, ctx: KeyValidationContext): ConfigurationValidationResult {
	const issues: AgentError[] = [];
	if (!isPlainObject(raw)) {
		return {
			values: {},
			issues: [
				recoverable("configuration", "CONFIG_INVALID_STRUCTURE", `配置文件顶层必须为对象（JSON object / YAML mapping），实际为 ${Array.isArray(raw) ? "array" : raw === null ? "null" : typeof raw}。`, {
					location: ctx.location,
				}),
			],
		};
	}
	const rootKeys = CONFIGURATION_KEYS.filter((k) => k.node === ".");
	const modelKeys = CONFIGURATION_KEYS.filter((k) => k.node === "model");

	// 1) 未知根 Key
	const knownRoot = new Set(rootKeys.map((k) => k.path));
	for (const [key] of Object.entries(raw)) {
		if (!knownRoot.has(key)) {
			issues.push(
				recoverable("configuration", "CONFIG_UNKNOWN_KEY", `未定义的配置 Key：${key}（本程序不识别该配置项）。`, {
					location: ctx.location,
					path: key,
					hint: "支持的顶层节点见 runtime/configuration.keys.ts。",
				}),
			);
		}
	}

	// 2) model 节点
	const knownModel = new Set(modelKeys.map((k) => k.path));
	let modelRaw: Record<string, unknown> | undefined;
	const modelEntry = raw["model"];
	if (modelEntry === undefined) {
		issues.push(
			recoverable("configuration", "CONFIG_MISSING_KEY", `缺少必填配置节点：model。`, {
				location: ctx.location,
				path: "model",
			}),
		);
	} else if (!isPlainObject(modelEntry)) {
		issues.push(typeIssue(modelKeys[0], ctx, Array.isArray(modelEntry) ? "array" : typeof modelEntry));
	} else {
		modelRaw = modelEntry;
		for (const [key, child] of Object.entries(modelRaw)) {
			const spec = modelKeys.find((k) => k.path === `model.${key}`);
			if (spec === undefined) {
				issues.push(
					recoverable("configuration", "CONFIG_UNKNOWN_KEY", `未定义的配置 Key：model.${key}（本程序不识别该配置项）。`, {
						location: ctx.location,
						path: `model.${key}`,
						hint: "支持的 Key 见 runtime/configuration.keys.ts。",
					}),
				);
				continue;
			}
			issues.push(...spec.validate(child, ctx));
		}
		// 必填项存在性检查（只遍历出现的 Key 会漏掉缺失的必填项）
		for (const spec of modelKeys) {
			if (spec.required && modelRaw[spec.path.slice("model.".length)] === undefined) {
				issues.push(
					recoverable("configuration", "CONFIG_MISSING_KEY", `缺少必填配置项：${spec.path}。`, {
						location: ctx.location,
						path: spec.path,
					}),
				);
			}
		}
	}

	// 3) 规范化（仅当无 model 路径相关问题时构造；字符串值 trim）
	let model: ModelConfigNode | undefined;
	const modelIssues = issues.some((e) => e.path !== undefined && e.path.startsWith("model"));
	if (modelRaw !== undefined && !modelIssues) {
		const provider = (modelRaw["provider"] as string).trim();
		const id = (modelRaw["id"] as string).trim();
		const apiKeyRaw = modelRaw["apiKey"];
		const baseURLRaw = modelRaw["baseURL"];
		const paramsRaw = modelRaw["params"];
		const params: {
			temperature?: number;
			topP?: number;
			maxOutputTokens?: number;
			stopSequences?: readonly string[];
		} = {};
		if (isPlainObject(paramsRaw)) {
			const temperature = paramsRaw["temperature"];
			const topP = paramsRaw["topP"];
			const maxOutputTokens = paramsRaw["maxOutputTokens"];
			const stopSequences = paramsRaw["stopSequences"];
			if (temperature !== undefined) params.temperature = temperature as number;
			if (topP !== undefined) params.topP = topP as number;
			if (maxOutputTokens !== undefined) params.maxOutputTokens = maxOutputTokens as number;
			if (stopSequences !== undefined) params.stopSequences = Object.freeze((stopSequences as string[]).map((s) => s.trim()));
		}
		model = {
			provider,
			id,
			...(apiKeyRaw !== undefined ? { apiKey: (apiKeyRaw as string).trim() } : {}),
			...(baseURLRaw !== undefined ? { baseURL: (baseURLRaw as string).trim() } : {}),
			...(Object.keys(params).length > 0 ? { params } : {}),
		};
	}
	return { values: { ...(model !== undefined ? { model } : {}) }, issues };
}

/** 汇总校验问题为一条可抛出的聚合错误（issues 为空返回 undefined）。 */
export function aggregateConfigurationIssues(issues: readonly AgentError[], location: string): AgentError | undefined {
	return aggregateErrors("configuration", "CONFIG_INVALID", issues, location);
}
