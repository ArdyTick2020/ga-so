# PFetch 合规与映射说明

## 上游来源（钉选）

| 能力 | 上游实现 | 版本钉选 | 许可证 | 采用方式 |
|---|---|---|---|---|
| HTTP/代理 | nodejs/undici（官方） | 8.14.1 | MIT | 软依赖直用（fetch + Agent/ProxyAgent/EnvHttpProxyAgent）；私有网络策略（SSRF/限长/重定向）自研 |
| DOM 渲染 | jsdom（官方） | 31.3.0 | MIT | 软依赖直用；子资源经其 requestInterceptor 接入自研网络策略 |
| 正文提取 | Mozilla Readability（官方包 `@mozilla/readability`） | 0.6.0 | MIT | 软依赖直用（克隆文档运行） |
| HTML→Markdown | mixmark-io/turndown | 7.2.2 | MIT | 软依赖直用（ATX 标题、围栏代码块） |
| ARIA 角色/名称 | dom-accessibility-api + aria-query | 0.7.1 / 5.3.2 | MIT | 软依赖直用（getRole/computeAccessibleName） |
| 搜索引擎适配逻辑 | SearXNG `searx/engines/{bing,duckduckgo,brave}.py` | clone @ 83df62b(2026-12-23) | **AGPL-3.0** | **仅研读请求构造/响应选择器逻辑，`src/search.ts` 为独立 TS 重写，不复制任何代码**（各适配器头部注释声明） |
| （被否）Happy DOM | happy-dom | 21.0.4 | MIT | 探针证实 v21 评估流程挂起/API 变更，否决（见 RESEARCH.md 阶段一） |
| （对照参考）Playwright/CDP | — | — | — | 仅作 ARIA 快照输出格式研究；按 §13 排除其运行时（子进程/外部浏览器），产品零依赖 |

全部入库代码（`src/*`、`bin.ts`、`abc.ts`、测试）为本工具原创实现，
无外部代码嵌入。第三方均为 npm 软依赖（不 vendor 入仓），与仓库既有
officeparser 等可选依赖惯例一致。

## 源 → 实现映射

| 领域 | 文件 | 对应能力与关键决策 |
|---|---|---|
| 网络 | `src/network.ts` | 手动重定向（逐跳 SSRF 复检）、流式限长（解压后计量）、选择性重试（仅可重试故障/状态机）、FIFO 并发限流（默认 4）、内部表单 POST（搜索适配专用，不重试） |
| 代理 | `network.ts` dispatcherFor | 三态语义：false 直连 / 字符串显式（ProxyAgent）/ undefined 环境变量（EnvHttpProxyAgent + NO_PROXY）；URL 哈希缓存；凭据脱敏 |
| 浏览器 | `src/browser.ts` | 主文档走网络层后构建 jsdom；子资源经 jsdom 31 `requestInterceptor` 回网络层（ResourceLoader 已被官方移除，方案随实测修正） |
| 无障碍 | `src/accessibility.ts` | dom-accessibility-api 计算角色/名称；generic 穿透；`mode` 字段如实区分 aria-approx 与 text-fallback |
| 提取 | `src/extract.ts` | Readability（克隆文档）→ DOM 文本回退 → Turndown；source/confidence/reason 审计三元组 |
| 搜索 | `src/search.ts` | 三引擎请求构造 + 响应解析（Bing ck/a、DDG uddg 解码、Brave 内嵌 JSON 括号配平提取）；captcha 不绕过 |
| 过滤 | `src/filter.ts` | URL 规范化去重键、域名/关键词规则、双去重、预算截断（纯函数、保序、独立计数） |
| 根编排 | `src/pfetch-core.ts` + `bin.ts` | fetch 轻路径（网络字节+无脚本解析）→ 低置信时渲染兜底；输出不可信声明 |

## 与框架既有机制的关系

- 注册/加载零改动：遵循既有「`bin.ts` 唯一入口 + `createXxxTool` 工厂」
  契约（同 listf/read/write/grep/glob）；框架装配点不变（本工具为新增工具）。
- 复用 `shares/fs-utils.ts` 无涉（本工具不触文件系统）；不新增任何框架抽象，
  不修改 `kernel/sandbox.ts`（其 params 键校验不覆盖 url 参数，SSRF 在工具内自理）。
- 调用链：`wrapTool`（60s 超时、中止联动）外层对非 mutating 工具另有瞬态重试，
  与网络层内部重试叠加——根编排默认内部 retries=1 收敛总预算（见 RESEARCH.md）。

## 未实现项与理由（已知限制，均如实标注）

| 限制 | 说明 |
|---|---|
| 真实互联网未验证 | 沙箱出网受限（见 RESEARCH.md 阶段一探针：example.com 连接重置、证书校验失败）。全部结论为本地确定性验证；真实站点结果不作任何声明 |
| 浏览器自动化 | 按规格定位不实现（无点击/输入/登录/多标签）；jsdom 无页内 `fetch`、无 `location` 跳转、`srcdoc` iframe 为空 |
| 搜索引擎分页 | Bing 分页依赖 JS（SearXNG 亦不支持）；DDG 分页需 vqd token 状态机。当前仅首屏，按设计为已知未支持 |
| SOCKS5 | undici 8.x 标注 experimental；选路有本地验证，稳定性风险已知 |
| 二进制内容 | fetch 的 markdown/text 对非 HTML 明确报错不交付原文；`mode=meta` 只报元信息（PDF 等需另行设计的字节通道） |
| DNS rebinding | 存在解析后连接层 TOCTOU 残余风险；当前做解析期拦截（全记录任一落阻断段即拒），连接级 IP pinning 未实现 |
