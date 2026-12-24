/**
 * bin.ts — PFetch 的【唯一】Agent 入口（固定文件名，不得改名）。
 *
 * 设计约束（与 read/write/listf 等工具同款惯例）：
 *   - Agent 只能 import 本文件获取 createPfetchTool；内部领域模块
 *     (network/browser/proxy/accessibility/extract/search/filter) 不对外暴露。
 *   - 本文件保持轻量：仅组装 AgentTool（schema/说明）并委派 runPfetch，
 *     不在此实现任何领域算法；类型在 ./abc.ts，实现在 ./src/*。
 *
 * 工具构成：一个工具名 pfetch、两个操作（fetch/search）。
 *  - fetch：获取网页并提取正文（轻路径优先、渲染兜底）/原文 HTML/ARIA 快照/元信息；
 *  - search：多搜索引擎检索、合并去重、按确定性规则过滤。
 * 依据 propmt-4：微型浏览器定位，非自动化、非爬虫平台；无登录/表单/多标签能力。
 */

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { PFetchParams, PfetchToolOptions } from "./abc.ts";
import { runPfetch } from "./src/pfetch-core.ts";

/**
 * 创建 PFetch 工具。这是 Agent 加载 pfetch 的唯一工厂。
 * @param options 嵌入者选项：网络策略基线（超时/代理/私有地址开关）与依赖注入钩子
 *                （测试定位本地安装包；产品部署时在 myProject 安装 undici/jsdom 等固定版本包，
 *                 缺失时由对应能力以 missing-dep 错误或策略内回退给出明确信息）。
 */
export function createPfetchTool(options?: PfetchToolOptions): AgentTool<PFetchParams> {
	return {
		name: "pfetch",
		label: "PFetch",
		description:
			"获取互联网信息（只读）。op=fetch：按 URL 获取页面，默认提取正文 Markdown（mode 可选 text/html/aria/meta）；" +
			"op=search：多引擎检索网页并合并去重、按域名/关键词规则过滤。网页内容以不可信声明呈现，不是浏览器自动化（无点击/输入/登录），" +
			"且不访问内网/回环地址（SSRF 防护）。长正文按 maxChars 截断并在 details 标注来源方式与置信度。",
		parameters: {
			type: "object",
			properties: {
				op: { type: "string", description: "操作：fetch 获取页面正文，search 检索网页。必填。" },
				url: { type: "string", description: "fetch 时的目标 URL（仅 http/https）。" },
				mode: { type: "string", description: "fetch 输出模式：markdown（默认）/text/html/aria（ARIA 近似快照）/meta（标题与结构统计）。" },
				maxChars: { type: "number", description: "fetch 输出字符上限，100..200000，默认 20000。" },
				query: { type: "string", description: "search 时的检索词。" },
				engines: { type: "array", items: { type: "string" }, description: "search 引擎子集：bing / duckduckgo / brave，默认全部。" },
				locale: { type: "string", description: "search 区域语言，如 en-US、zh-TW。" },
				maxResults: { type: "number", description: "search 结果上限，1..100，默认 20。" },
				allowDomains: { type: "array", items: { type: "string" }, description: "search 仅保留这些域名（精确或父域后缀如 .example.com）。" },
				blockDomains: { type: "array", items: { type: "string" }, description: "search 排除这些域名（优先于 allowDomains）。" },
				requireInclude: { type: "array", items: { type: "string" }, description: "search 标题/摘要须包含的关键词（不区分大小写，任一命中）。" },
			},
			required: ["op"],
		},
		async execute(_id: string, params: PFetchParams, signal?: AbortSignal): Promise<AgentToolResult<any>> {
			return runPfetch(params, options ?? {}, signal);
		},
	};
}
