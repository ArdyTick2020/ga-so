/**
 * runtime/configuration.parse.ts —— Agent 配置文件的识别、读取、解析、校验与封装。
 *
 * 职责（propmt-8 §6）：
 * 1. 在 Agent 服务根目录下识别 `.agent` 文件夹（用户自建；本程序只识别、绝不创建，
 *    缺失时抛阻断错误，不用默认目录替代）；
 * 2. 仅扫描 `.agent` 直接包含的 `agent.config.json` / `agent.config.yml`
 *    （不递归子目录——mcp/plugins/skills 等目录不属于本模块）；
 * 3. 主配置文件二选一：同时存在 → 冲突错误；均不存在 → 缺失错误；绝不自动创建；
 * 4. 按扩展名选择解析器：JSON 用标准 JSON.parse（不支持注释/JSONC/JSON5，
 *    不通过额外解析器扩展语法）；YAML 用标准 YAML 解析（允许注释）；
 * 5. 按 configuration.keys.ts 校验（未知 Key / 类型 / 必填 / 约束，逐字段定位）；
 * 6. 规范化并封装为统一配置操作对象 AgentConfiguration，向 Runtime 其他模块
 *    提供稳定访问（model 模块只消费本对象，绝不自行扫描/读取/解析配置文件）。
 *
 * 职责分离（§6.8）：本文件不初始化任何 Provider/SDK、不连接模型、不启动任何
 * 其他 Runtime 子系统。
 *
 * 依赖方向：本文件 → shares（统一异常）+ yaml（YAML 解析）+ configuration.keys.ts；
 * 不依赖 framework2 / protocol / model。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { parse as parseYaml } from "yaml";
import { fatal } from "../shares/errors.ts";
import {
	validateConfiguration,
	aggregateConfigurationIssues,
	type ModelConfigNode,
} from "./configuration.keys.ts";

/** 本模块错误定位的显示前缀（与真实读取路径解耦，保持错误信息可移植）。 */
const AGENT_DIR_DISPLAY = ".agent";

/** 支持的主配置文件（仅两个；顺序仅用于探测，不存在优先级）。 */
const CONFIG_FILE_NAMES = ["agent.config.json", "agent.config.yml"] as const;

/** 配置格式（按扩展名确定，不从内容猜测）。 */
export type ConfigurationFormat = "json" | "yml";

/**
 * 统一配置操作对象（§6.7）：解析、校验、规范化完成后的稳定访问面。
 * 不暴露原始解析结果；Runtime 各模块按需获取自己的配置节点。
 * 本轮仅提供实际定义并实现的配置项（model）；不为未来模块预留占位访问器。
 */
export class AgentConfiguration {
	/** 配置格式（文件扩展名决定）。 */
	readonly format: ConfigurationFormat;
	/** 配置文件真实路径（诊断用）。 */
	readonly filePath: string;
	/** 错误定位显示路径（.agent/agent.config.yml 形态）。 */
	readonly locationDisplay: string;
	private readonly modelNode: ModelConfigNode;

	constructor(init: { format: ConfigurationFormat; filePath: string; locationDisplay: string; model: ModelConfigNode }) {
		this.format = init.format;
		this.filePath = init.filePath;
		this.locationDisplay = init.locationDisplay;
		this.modelNode = init.model;
	}

	/** 模型配置节点（runtime/model 的唯一模型配置来源）。 */
	getModel(): ModelConfigNode {
		return this.modelNode;
	}
}

/** 配置文件探测结果。 */
interface ConfigFileProbe {
	/** 真实读取路径。 */
	readonly absolutePath: string;
	/** 显示路径（.agent/agent.config.yml）。 */
	readonly displayPath: string;
	readonly format: ConfigurationFormat;
}

/**
 * 加载并解析 Agent 配置（完整流程见文件头 §6.6 十四步）。
 *
 * @param agentRoot Agent 服务根目录（`.agent` 应直接位于其下）。
 * @throws AgentError（severity fatal）：.agent 缺失/非目录、配置缺失/冲突、
 *         语法错误、校验未通过（聚合报告全部问题）。
 */
export function loadAgentConfiguration(agentRoot: string): AgentConfiguration {
	// 1-3) 定位并检查 .agent（真实存在且为目录；不创建、不替代）
	const agentDir = path.join(agentRoot, ".agent");
	let agentStat: fs.Stats;
	try {
		agentStat = fs.statSync(agentDir);
	} catch {
		throw fatal("configuration", "CONFIG_AGENT_DIR_MISSING", `未找到 Agent 配置目录：${AGENT_DIR_DISPLAY}（位于 ${agentRoot}）。`, {
			location: AGENT_DIR_DISPLAY,
			hint: "请自行创建 .agent 目录并在其中放置 agent.config.json 或 agent.config.yml；本程序不会自动创建。",
		});
	}
	if (!agentStat.isDirectory()) {
		throw fatal("configuration", "CONFIG_AGENT_DIR_NOT_DIRECTORY", `${AGENT_DIR_DISPLAY} 存在但不是目录。`, {
			location: AGENT_DIR_DISPLAY,
			hint: "删除同名文件后创建 .agent 目录。",
		});
	}

	// 4-6) 仅检查目录直接包含的两个主配置文件（不递归子目录）
	const probes: ConfigFileProbe[] = [];
	for (const name of CONFIG_FILE_NAMES) {
		const absolutePath = path.join(agentDir, name);
		let st: fs.Stats | undefined;
		try {
			st = fs.statSync(absolutePath);
		} catch {
			continue; // 不存在即跳过（不做任何递归探测）
		}
		if (!st.isFile()) continue; // 同名目录不视为配置文件
		probes.push({
			absolutePath,
			displayPath: `${AGENT_DIR_DISPLAY}/${name}`,
			format: name.endsWith(".json") ? "json" : "yml",
		});
	}
	if (probes.length === 2) {
		throw fatal(
			"configuration",
			"CONFIG_CONFLICT",
			"检测到两个主配置文件同时存在：agent.config.json 与 agent.config.yml。只允许使用一个主配置文件。",
			{
				location: `${AGENT_DIR_DISPLAY}/agent.config.{json,yml}`,
				hint: "保留一个主配置文件，删除另一个；本程序不做选择也不做合并。",
			},
		);
	}
	if (probes.length === 0) {
		throw fatal("configuration", "CONFIG_MISSING", `在 ${AGENT_DIR_DISPLAY} 下未找到主配置文件（agent.config.json 或 agent.config.yml）。`, {
			location: AGENT_DIR_DISPLAY,
			hint: "在 .agent 目录下创建其中一个主配置文件；本程序不会自动创建默认配置。",
		});
	}
	const probe = probes[0];

	// 7) 读取
	let text: string;
	try {
		text = fs.readFileSync(probe.absolutePath, "utf8");
	} catch (err) {
		throw fatal("configuration", "CONFIG_READ_FAILURE", `配置文件读取失败：${err instanceof Error ? err.message : String(err)}。`, {
			location: probe.displayPath,
		});
	}

	// 8-9) 按扩展名解析（JSON 不支持注释；YAML 支持注释；不从内容猜测格式）
	const raw: unknown = probe.format === "json" ? parseJson(text, probe.displayPath) : parseYamlText(text, probe.displayPath);

	// 10-12) 按 configuration.keys.ts 校验（未知 Key / 类型 / 必填 / 约束）
	const result = validateConfiguration(raw, { location: probe.displayPath });
	const aggregated = aggregateConfigurationIssues(result.issues, probe.displayPath);
	if (aggregated !== undefined) throw aggregated;

	// 13-14) 封装统一配置操作对象
	if (result.values.model === undefined) {
		// 理论不可达：model 节点必填且校验已通过；防御性保留明确错误
		throw fatal("configuration", "CONFIG_INVALID", "配置校验通过但 model 节点缺失（内部不一致）。", { location: probe.displayPath });
	}
	return new AgentConfiguration({
		format: probe.format,
		filePath: probe.absolutePath,
		locationDisplay: probe.displayPath,
		model: result.values.model,
	});
}

/** 标准 JSON 解析（严格语法：注释/JSONC/JSON5 特性均不被支持）。 */
function parseJson(text: string, location: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch (err) {
		throw fatal("configuration", "CONFIG_PARSE_FAILURE", `JSON 配置解析失败：${err instanceof Error ? err.message : String(err)}。`, {
			location,
			hint: "agent.config.json 仅支持标准 JSON 语法（不支持注释/JSONC/JSON5）。",
		});
	}
}

/** 标准 YAML 解析（允许注释）。 */
function parseYamlText(text: string, location: string): unknown {
	try {
		return parseYaml(text) as unknown;
	} catch (err) {
		throw fatal("configuration", "CONFIG_PARSE_FAILURE", `YAML 配置解析失败：${err instanceof Error ? err.message : String(err)}。`, {
			location,
			hint: "agent.config.yml 使用标准 YAML 语法。",
		});
	}
}
