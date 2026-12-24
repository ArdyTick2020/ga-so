/**
 * abc.ts — PFetch 开发者私有抽象与接口规范（固定文件，不得改名）。
 *
 * 使用者：开发者（不是 Agent）。Agent 只能通过 bin.ts 使用 pfetch。
 *
 * PFetch 是面向 Agent 的微型互联网获取工具（非浏览器自动化）：
 * 轻量 HTTP 请求优先、纯 Node.js DOM 渲染兜底、无障碍语义提取、
 * 搜索引擎检索与筛选、确定性过滤降噪。barrel 入口（runPfetchFetch /
 * runPfetchSearch 等门面）于集成阶段收口于此；本文件同时声明各领域
 * (network/proxy/browser/accessibility/extract/search/filter) 的
 * 公共类型、错误分类与策略接口，实现见 src/*。
 *
 * 依据 propmt-4 §2.2 最小抽象原则：接口只随真实实现阶段增长，
 * 不预留未来 Provider/Service/Manager。
 */

export type PFetchErrorKind =
	| "missing-dep"
	| "invalid-params"
	| "invalid-url"
	| "blocked-url"
	| "dns"
	| "connect"
	| "timeout"
	| "aborted"
	| "redirect-limit"
	| "proxy"
	| "render"
	| "extract"
	| "search";

/** PFetch 统一错误：kind 为稳定分类（供上层决定降级/重试/提示） */
export class PFetchError extends Error {
	readonly kind: PFetchErrorKind;
	constructor(kind: PFetchErrorKind, message: string) {
		super(message);
		this.name = "PFetchError";
		this.kind = kind;
	}
}

/** 网络请求策略（默认值经测试确定，见 network.ts 与 RESEARCH.md） */
export interface NetworkPolicy {
	/** 单请求总超时（毫秒，含重定向与响应体），默认 30000 */
	timeoutMs?: number;
	/** 响应体最大字节数（解压后流式上限），默认 5 * 1024 * 1024 */
	maxBytes?: number;
	/** 最大重定向跳数，默认 5 */
	maxRedirects?: number;
	/** 失败重试次数（不含首次），默认 2；仅 GET/HEAD 与可重试故障 */
	retries?: number;
	/**
	 * 代理：字符串为代理 URL（http/https/socks5，含可选认证）；false=强制直连；
	 * undefined=遵循环境变量（undici EnvHttpProxyAgent：HTTP(S)_PROXY/NO_PROXY）
	 */
	proxy?: string | false;
	/** 允许访问内网/回环地址（默认 false=SSRF 阻断；供本地测试与受控嵌入） */
	allowPrivateHosts?: boolean;
	/** 自定义 User-Agent */
	userAgent?: string;
	/** 额外请求头（不含被策略管理的 Cookie 语义） */
	headers?: Record<string, string>;
}

/** 浏览器页面加载策略（在网络策略之上扩展） */
export interface BrowserPolicy extends NetworkPolicy {
	/** 是否执行页面脚本（内联+外链），默认 true（探针证实 jsdom 可动态改 DOM） */
	runScripts?: boolean;
	/** 是否加载子资源（脚本/样式/图片/框架），默认 true；关闭时仅解析主文档 */
	loadSubresources?: boolean;
	/** 单个子资源字节上限（解压后），默认 2 MiB */
	maxSubresourceBytes?: number;
	/** 子资源总数上限，默认 50 */
	maxSubresources?: number;
	/** load 事件后等待动态初始化的沉降时间（毫秒），默认 250，上限 5000 */
	settleMs?: number;
	/** 整体页面加载超时（毫秒），默认复用 timeoutMs，总上限含沉降 */
	pageTimeoutMs?: number;
	/** 调用方取消信号（与页面级截止联合；触发时以 aborted 分类，非 timeout） */
	signal?: AbortSignal;
}

/** 页面结构统计（DOM 层计数，非真实浏览器渲染指标） */
export interface PageStats {
	elements: number;
	scripts: number;
	images: number;
	links: number;
	forms: number;
	iframes: number;
	/** 子资源成功加载次数（含脚本/样式/图片等） */
	subresourcesLoaded: number;
	/** 子资源加载失败次数（含被上限/策略拒绝） */
	subresourcesFailed: number;
	/** 子资源累计字节数（解压后） */
	subresourceBytes: number;
	/** 脚本执行错误次数（virtualConsole jsdomError 中脚本类） */
	scriptErrors: number;
	/** 主文档状态码 */
	mainStatus: number;
	/** 是否由脚本改动过 DOM（粗略：load 后文档元素数与初始解析差） */
	dynamicDom: boolean;
}

/** ARIA 近似快照节点（DOM 计算，非浏览器 Accessibility Tree） */
export interface AriaNode {
	role: string;
	/** 可访问名称（computeAccessibleName，截断 120 字）；无则不输出该键 */
	name?: string;
	/** 文本叶子（段落/列表项/标题等语义节点的净化文本，截断 200 字） */
	text?: string;
	/** heading 层级等数值属性（aria-level 或标签推导） */
	level?: number;
	children?: AriaNode[];
}

/** ARIA 近似快照（mode 为 aria-approx 时 tree 有效；text-fallback 时仅 lines） */
export interface AriaSnapshot {
	mode: "aria-approx" | "text-fallback";
	url: string;
	title: string;
	/** 语义节点总数（含被上限截断前的计数） */
	nodeCount: number;
	/** 是否因 maxNodes 上限被截断 */
	truncated: boolean;
	tree?: AriaNode;
	lines?: string[];
}

/** 提取置信度（粗分档：基于来源与正文长度的确定性规则，非模型评分） */
export type ExtractConfidence = "high" | "medium" | "low";

/** 正文提取结果（Markdown 主输出；text/html 为同源派生） */
export interface ExtractResult {
	url: string;
	title: string;
	/** 选择的提取路径 */
	source: "readability" | "dom-fallback";
	confidence: ExtractConfidence;
	/** 分档理由（可审计：命中算法/回退/长度） */
	reason: string;
	/** Markdown 正文（按 maxChars 截断；turndown 不可用时为带标题标记的纯文本） */
	markdown: string;
	/** 纯文本正文（与 markdown 同源、未经 Markdown 语法化） */
	text: string;
	/** 选中片段 HTML（Readability content 或回退路径拼接的块 HTML） */
	html: string;
	/** markdown 字符数（截断后） */
	chars: number;
	truncated: boolean;
	/** Markdown 转换层是否真实产出（不可用依赖时为 false，markdown 退化为纯文本） */
	markdownAvailable: boolean;
}

/** 单条搜索结果（跨引擎合并后；sources 标注来源引擎集合） */
export interface SearchResultItem {
	title: string;
	url: string;
	snippet: string;
	sources: string[];
}

/** 单引擎失败记录（脱敏：不含查询凭据外泄、不含页面原文） */
export interface SearchEngineError {
	engine: string;
	kind: string;
	message: string;
}

/** 多引擎搜索汇总结局 */
export interface SearchOutcome {
	query: string;
	results: SearchResultItem[];
	/** 实际成功返回的引擎 */
	enginesUsed: string[];
	/** 失败引擎明细（全部成功时为空） */
	errors: SearchEngineError[];
}

/* ---------------- 根工具参数（Agent 面，经 bin.ts） ---------------- */

/** fetch 操作的输出模式 */
export type PFetchFetchMode = "markdown" | "text" | "html" | "aria" | "meta";

/** pfetch 工具参数（op 判别联合；schema 层合并呈现，见 bin.ts） */
export type PFetchParams =
	| {
			op: "fetch";
			url: string;
			/** 输出模式，默认 markdown */
			mode?: PFetchFetchMode;
			/** 输出字符上限（截断并标记），默认 20000 */
			maxChars?: number;
	  }
	| {
			op: "search";
			query: string;
			/** 引擎子集（bing/duckduckgo/brave），默认全部 */
			engines?: string[];
			/** 区域语言，如 en-US / zh-TW */
			locale?: string;
			/** 总结果上限，默认 20 */
			maxResults?: number;
			/** 允许域名（精确或父域后缀如 .example.com） */
			allowDomains?: string[];
			/** 排除域名（优先于允许名单） */
			blockDomains?: string[];
			/** 标题/摘要须包含的关键词（不区分大小写，任一命中） */
			requireInclude?: string[];
	  };

/** 根工具嵌入者选项（默认策略 + 测试注入） */
export interface PfetchToolOptions {
	/** 策略基线（超时/限长/代理/私有地址开关） */
	network?: NetworkPolicy;
	/** 搜索端点覆盖（测试仿真用） */
	searchEndpoints?: Record<string, string>;
	/** 依赖注入钩子集合（测试定位本地安装包；产品路径默认软加载） */
	hooks?: {
		loadUndiciImpl?: () => Promise<Record<string, unknown>>;
		loadJsdomImpl?: () => Promise<Record<string, unknown>>;
		loadReadabilityImpl?: () => Promise<Record<string, unknown>>;
		loadTurndownImpl?: () => Promise<unknown>;
		loadDomA11yImpl?: () => Promise<Record<string, unknown>>;
		loadAriaQueryImpl?: () => Promise<Record<string, unknown>>;
		dispatcherOverride?: unknown;
	};
}

/** 一次网络请求的完整结果（HTTP 错误状态亦为正常返回，由上层处置） */
export interface NetworkResult {
	status: number;
	statusText: string;
	/** 响应头（小写键名） */
	headers: Record<string, string>;
	/** 响应体（已按 maxBytes 截断，截断时 truncated=true 且为已读前缀） */
	body: Buffer;
	truncated: boolean;
	/** 最终 URL（重定向后） */
	finalUrl: string;
	/** 依次跳转的 URL（不含起始） */
	redirects: string[];
	/** 实际尝试次数（含重试） */
	attempts: number;
}
