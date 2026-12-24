# PFetch 源码研究与阶段验收记录

按 propmt-4（PFetch）分阶段推进的证据档案：每阶段含研究结论、方案、测试与验收。
§13（纯 Node.js、禁止外部可执行程序/浏览器运行时/子进程）为最高优先级，
凡与 §4 早期候选（Playwright/Puppeteer 运行时等）冲突者，以 §13 为准并在此记录排除理由。

## 阶段一：现有项目审查（审计完成，未改代码）

### 环境与框架基线

- Node.js `v22.22.3`；内置 fetch 即 undici `6.24.1`（`process.versions.undici`）。
- TS 工程：agent/tsconfig（ES2023/Bundler/allowImportingTsExtensions/paths→vendor）；工具测试惯例为 `node --experimental-strip-types` 直跑 `.mts`（listf/grep/glob/read/write 均然）。
- 四层：Access（`framework/access` 外部入口/轮次生命周期）、Orchestration（`framework/orchestration/agent-factory` 组装+modes+沙箱套壳+wrapTool）、Kernel（`framework/kernel` 策略模块 + kernel/tools 六件套实体）、Foundation（`framework/foundation` cache/retry/ai-logger/stats/trust/persistence/custom-models/fs-utils 副本）。公共工具正规律：**`myProject/shares/`**（listf/read/write/glob/grep 统一引用 shares/fs-utils；foundation 另有一份内容相同的副本供 kernel 引用）。
- 工具调用链：Agent → `wrapTool`（agent-factory:209；默认 60s 超时 AbortSignal、pfetch 属非 mutating 工具可享外层瞬态重试×2 —— 工具内重试须与之叠加控制总量）→ 工具 execute(id, params, signal) → AgentToolResult{content,details}。模式过滤（modes.ts）在注册面，pfetch 注册切换属可选后续（沿既有惯例不改组装）。
- 既有网络能力盘点：agent/src 与 myProject **无任何 fetch/undici/代理处理代码**（模型网络全在 vendor pi-ai 内）；无 HTTP(S)_PROXY/NO_PROXY 处理；`foundation/retry.ts` 为 StreamFn 专用指数退避（分类正则可作参照，语义不直接复用）。
- 既有安全策略：`kernel/sandbox.ts guardToolsSandbox` 只校验 params 的 path/file/cwd 键与 bash 命令，对 url/query 不构成约束 → pfetch 必须自带 SSRF 防护（见阶段二设计），其参数避开 path/file/cwd 命名以免被误套工作区沙箱（URL 非工作区路径）。
- 沙箱外网约束（本机实测）：`example.com` fetch → ECONNRESET；`api.github.com` → UNABLE_TO_VERIFY_LEAF_SIGNATURE（出口代理限制）。**真实互联网测试在本环境不可达**，按「环境不满足」记录证据；确定性行为以本地可控服务器验证，样本语料以 GitHub 上游测试集（允许主机）取得。

### 候选依赖审计（§13.9，先期实测，/tmp 安装探针）

| 包 | 版本 | 纯JS | 原生/脚本/下载 | 依赖数 | 体积 | 结论 |
|---|---|---|---|---|---|---|
| undici | 8.14.1 | 是 | 无 deps、无脚本 | 0 | 2.7M | **采用**（软加载）：内置 fetch(undici 6.24.1) 无法注入逐请求 dispatcher/ProxyAgent，代理能力必须依赖独立 undici；其 engines `node>=22.19` 与本机 22.22.3 兼容 |
| jsdom | 31.3.0 | 是 | 无脚本；依赖含 parse5/tough-cookie/undici 等 19 项 | 19 直接 | 8.8M | **采用**（DOM 渲染域，阶段四）：探针实测 inline/外部脚本、定时器、localStorage、cookie 均可运行，页面无 require/process 泄漏；页面 fetch 未定义（记录差距，渲染态可用 XHR） |
| happy-dom | 21.0.4 | 是 | 无脚本 | 7 直接 | 18M | 不采用：v21 转 Browser 窗口 API，探针按其文档模式多次出现挂起/报错，生命周期风险与体量均劣于 jsdom |
| @mozilla/readability | 0.6.0 | 是 | 无 | 0 | 小 | **采用**（正文提取主路径，阶段六） |
| turndown | (main@207d76e) | 是 | 无 | 0 | 小 | 采用（HTML→Markdown，阶段六） |
| dom-accessibility-api | 0.7.1 | 是 | 无 | 0 | 小 | 采用（ARIA 名称/角色计算，阶段五） |
| aria-query | 5.3.2 | 是 | 无 | 0 | 小 | 采用（ARIA 语义表，阶段五） |
| ws | 8.23.4 | 是 | 无 | 0 | 小 | **不引入**：无真实通信对象（§13.4 问询无答），页面 WebSocket 由 jsdom 内部处理 |
| Playwright / Puppeteer / CDP 外部浏览器 | — | — | 含浏览器二进制（数百 MB）、子进程控制 | — | — | **排除**：违反 §13.2/13.3（外部可执行程序、完整浏览器运行时、通过子进程/远程协议变相依赖外部浏览器）。仅研究其 ARIA snapshot/CDP AX 语义输出格式 |

许可证：undici/jsdom/happy-dom/readability/turndown/dom-accessibility-api/aria-query 均为 MIT；SearXNG 为 AGPL-3.0（仅参考引擎适配逻辑并以 TS 重写，不复制代码、不引入运行环境，见阶段七记录）。

### DOM 双实现探针结论（实测）

本地服务器页面（含内联脚本、外部 /app.js、30ms 定时器注入节点、localStorage、cookie、fetch('/api')、srcdoc iframe）：

- jsdom 31.3.0：内联✓ 外部脚本✓ 定时器动态节点✓ localStorage✓ cookie✓ `getComputedStyle` 基础✓；页面 `fetch` 未定义（ERR 已知差距）；无 require/process✓；srcdoc iframe 的 contentDocument 读取为空（记录差距）。
- happy-dom 21.0.4：默认禁用 JS 求值；开启后按文档模式探针挂起（waitUntilComplete 不返回）与 API 错误（navigate 不存在），iframe srcdoc 可读。综合体量/API 稳定性/生命周期风险 → jsdom。

### 能力对齐矩阵（初版，随阶段更新）

| 能力 | 参考项目 | 源码位置 | 原始行为 | PFetch 方案 | 测试结果 |
|---|---|---|---|---|---|
| HTTP 请求 | undici | lib/fetch, lib/dispatcher | fetch+dispatcher（连接池/超时/代理） | 软加载 undici 8.14.1，流式限长 | 已测试 45/45（tests/network.test.mts） |
| 代理（HTTP CONNECT/SOCKS5/env） | undici ProxyAgent/EnvHttpProxyAgent | lib/dispatcher/proxy-agent.js, socks5-proxy-agent.js, env-http-proxy-agent.js | CONNECT 隧道、SOCKS5、env+NO_PROXY | 同上（逐请求 dispatcher，凭据脱敏） | 已测试 17/17（tests/proxy.test.mts 本地代理） |
| 完整浏览器运行时 | Playwright/Puppeteer | — | 外部 Chromium + CDP | **排除**（§13） | 差距记录 |
| DOM/JS 渲染 | jsdom | JSDOM API | 纯 JS DOM + vm 脚本 | jsdom 软加载，资源受控 | 阶段四测试 |
| 无障碍树 | CDP Accessibility / Playwright ariaSnapshot | 输出格式研究 | 浏览器 AX 树/YAML 快照 | DOM 上计算 ARIA 快照（明确非浏览器 AX 树） | 已测试（随阶段四 tests/browser.test.mts H 段） |
| 正文提取 | Mozilla Readability | src/Readability.js | 启发式正文评分 | Readability 主路径 + DOM 文本回退 | 已测试 25/25（tests/extract.test.mts） |
| 搜索引擎适配 | SearXNG engines | searx/engines/{bing,duckduckgo,brave}.py | 查询构造/解析/分页参数 | TS 重写适配器（逻辑迁移，AGPL 代码不复制） | 已测试 17/17（tests/search.test.mts 本地仿真） |
| 内容过滤 | （策略自研+Readability 参照） | — | 确定性规则+启发式 | URL 规范化/域筛选/重复段落/预算截断 | 已测试 26/26（tests/filter.test.mts） |

状态口径：上表「方案」列为待阶段验证项，逐阶段更新为已测试/存在限制后方为完成。

## 阶段二：Network 网络请求

实现：`src/network.ts`（手动重定向逐跳 SSRF 复检、`undici` fetch + per-request
dispatcher、流式读取截断、选择性重试、FIFO 并发限流）；类型与错误在 `abc.ts`；
依赖软加载在 `src/deps.ts`。验收：`tests/network.test.mts` **45/45**（本地可控
HTTP/HTTPS 服务，undici 经 `PFETCH_TEST_UNDICI` 注入）。

- 协议白名单 http/https；重定向默认上限 5，逐跳重新校验（含 `file:` 等非白名单协议拦截）。
- SSRF：拦截回环/私网/链路本地/CGNAT/基准测试网/组播/保留段（含 IPv4-mapped IPv6 委托
  判定）；域名先解析全部 A/AAAA 记录，任一被拦截即拒绝（DNS rebinding 的 TOCTOU 残余
  风险已注记，连接层 pinning 不做）。验收中修复一处真实 bug：`URL.hostname` 对 IPv6
  字面量保留方括号导致 `isIP` 漏判误走 DNS 路径（F7/F8），已在 `assertUrlAllowed` 归一化。
- 响应体流式读取并按 `maxBytes`（默认 5MiB）截断，`truncated` 标记；gzip/deflate 在同一
  流上解压后计数，50MB 炸弹用例验证按解压后字节计量（E2）。
- 重试仅 GET/HEAD 且仅可重试错误（`ECONNRESET` 等）与 429/502/503/504，尊重
  `Retry-After` 并封顶 10s；超时/阻断/中止/4xx 不重试；wrapTool 的外层瞬态重试与本层
  总预算的叠加约束已在 `abc.ts` 注记。
- 超时（默认 30s）走 AbortController 与调用方 signal 联动；中止分类为 `aborted`，
  不与超时混淆。charset 按响应头 `TextDecoder` 解码（含 shift_jis 用例）。
- HTTPS：自签证书本地服务验证默认拒绝、测试用 `dispatcherOverride` 放行（产品路径不提供
  跳过校验的选项，保持默认安全）。

## 阶段三：Proxy 代理支持

实现：`dispatcherFor` 三态语义——`proxy: false` 直连（普通 `Agent`）、字符串为显式代理
（`ProxyAgent`，协议 http/https/socks/socks5）、`undefined` 走环境变量
（`EnvHttpProxyAgent`，含 NO_PROXY 逐目标匹配）；按代理 URL 哈希缓存 dispatcher，
凭据仅经哈希入键、不入日志/错误消息。验收：`tests/proxy.test.mts` **17/17**
（本地最小 CONNECT 代理 + 最小 SOCKS5 代理，确定性验证）。

- 明文 HTTP 代理转发、环境变量 `HTTP_PROXY` 选路、`NO_PROXY` 命中绕行、显式直连四条路径均验证。
- HTTPS 经 CONNECT 隧道验证（`ProxyAgent` 发起隧道、自签证书经 `requestTls` 仅测试放行；
  产品路径 `ProxyAgent(url)` 为同一类，构造参数不同）。
- SOCKS5 选路验证通过；注意 undici 8.x 标注 SOCKS5 支持为 experimental
  （`ExperimentalWarning`），使用时记录该风险。
- 不可达代理与非法代理协议的错误信息经脱敏断言：密码/用户名不出现在消息中（D2/D3）。
- 真实远端代理行为未验证（沙箱出网受限），结论仅限本地确定性选路与隧道机制。

## 阶段四：Browser 浏览器核心（jsdom）

实现：`src/browser.ts`——主文档经网络层取字节后以最终 URL 构建 jsdom；页面对象
`BrowserPage`（`document`/`serialize()`/`stats`/`cookies`/`close()`）。
验收：`tests/browser.test.mts` **30/30**（本地可控页面服务 8 类页面）。

- **API 形态变更（实测修正阶段一假设）**：jsdom 31.3.0 已移除公共导出
  `ResourceLoader`，子资源控制改为请求拦截器
  （`resources: { interceptors: [requestInterceptor(fn)] }`，回调返回合成
  `Response` 接管请求、返回 `undefined` 则穿透到全局 dispatcher）。
  本实现始终合成响应回网络层，使每子请求过 SSRF/协议/上限/超时策略；
  阶段一「子类化 ResourceLoader」方案作废。
- 脚本执行：内联/外链/定时器动态改 DOM 均验证生效（B 段：setTimeout 注入元素、
  外链脚本改标题、dynamicDom 标记）；`runScripts:false` 时不执行（I 段）。
- 脚本错误非致命：抛错脚本计入 `scriptErrors`（virtualConsole `jsdomError`
  事件 `type="unhandled-exception"`，经探针确认）且页面其余内容正常渲染（C 段）。
- 子资源上限：总数上限提前拦截、被拒计数（D 段 20 脚本限 5）；挂死子资源触发
  页级截止并以 `timeout` 失败、已返回页面不滞留（E 段）。
- 已知缺口（与阶段一探针一致）：页内 `fetch` 不可用；`location` 跳转未实现；
  `srcdoc` iframe 内容为空；CSS 布局仅有限 `getComputedStyle`，无真实渲染。
- Happy DOM 维持拒绝（v21 探针挂起/API 变更，见阶段一）；本层坚持"DOM 结构统计"
  口径，不冒充浏览器渲染指标。

## 阶段五：Accessibility 无障碍结构

实现：`src/accessibility.ts`——在 jsdom DOM 上用 dom-accessibility-api
（`getRole`/`computeAccessibleName`/`isInaccessible`）+ aria-query 角色表构建
ARIA 近似快照；generic 容器穿透、文本叶子（paragraph/listitem/heading/cell）、
节点上限截断与确定性文本渲染 `renderAriaSnapshot`。验收随阶段四 H 段一并完成
（快照 mode/heading/button 名称/link/label 关联/display:none 排除/文本叶子）。

- 语义边界如实标注：`mode: "aria-approx"`，输出为 DOM 推导的 ARIA 结构，
  非浏览器 Accessibility Tree（无渲染树、无完整级联可见性判定、无焦点顺序）。
- 依赖不可用时回退 `text-fallback` 纯文本行并在 mode 明示，不冒充语义快照。
- 与 Playwright `ariaSnapshot()` 的对照仅限输出格式研究（§13 排除其运行时），
  本实现不声称兼容其 YAML 模式。

## 阶段六：Extract 正文提取

实现：`src/extract.ts`——Readability 主路径（克隆文档上运行，原页面不被改动）
+ DOM 文本回退（块级抽取）+ Turndown Markdown（保留标题层级/链接/图片 alt）；
结果附 `source`/`confidence`/`reason` 审计三元组。验收：`tests/extract.test.mts` **25/25**。

- 文章页：导航/页脚噪音被排除、正文段落完整、置信度 high/medium（A 段）；
  Readability 把标题摘至 `title` 字段、content 不含 `<h1>`（实测行为），
  呈现层据此在 Markdown 前置一级标题（与回退路径保留 H1 的行为一致）。
- 瘦页走 `dom-fallback` 且置信度 low（B 段）；空页不抛错、空正文 + low（C 段）；
  超出 `maxChars` 截断并标记（D 段）；离线 HTML 字符串模式与页面路径一致（E 段）。
- 依赖缺失的降级是策略内行为而非静默：Readability 不可用 → 回退且 reason 明示
  原因（F 段）；Turndown 不可用 → `markdownAvailable=false` 且 Markdown 退化纯文本。

## 阶段七、八前置：网络层受控表单 POST

搜索引擎适配（DDG 的 `html.duckduckgo.com/html/` 端点）需要向第三方提交查询
表单，这与「Agent 面只读」是两个层面。为不破坏阶段二的只读约束，网络层重构为
内部 `executeRequest(method, formBody)`：对外 `httpRequest` 仍严格仅 GET/HEAD，
新增内部 `httpRequestForm`（强制 retries=0、POST 绝不重试、重定向按 HTTP 语义
301/302/303 转 GET、307/308 保体）与 GET 共用 SSRF/限长/超时/代理策略。
Agent 工具参数面不暴露 POST。回归：阶段二 45/45、阶段三 17/17 全绿，tsc 零错误。

## 阶段七：Search 搜索引擎适配

实现：`src/search.ts` 三引擎适配器（`bing`/`duckduckgo`/`brave`），逻辑依
SearXNG 源码研读、独立 TS 重写（AGPL 代码不复制，见各适配器头部注释）。
验收：`tests/search.test.mts` **17/17**（本地按研究结构仿真三引擎响应页）。

- Bing：GET `/search?q=&adlt=moderate`（`setlang`/`cc` 由 locale 拆分）；
  解析 `#b_results li.b_algo` 的 `h2/a` 与 `p`（先剔 `algoSlug_icon`）；
  `ck/a?u=a1<base64url>` 跳转解码——本地用例验证解码后与直连同指一篇文章。
- DuckDuckGo：POST 表单首屏（`q`+`b=""`，`kl` 由 locale 透传）；解析
  `#links .web-result`（剔 `result--ad`）+ `uddg` 解码；检测到验证页即记引擎
  失败、不尝试绕过。分页需 vqd token，本层只取首屏并记录为未支持项。
- Brave：GET `/search?q=&source=web`；从内嵌 `kit.start(...)` 以括号配平
  （字符串感知）提取 JSON，走 `data[1].data.body.response.web.results`。
- 合并：引擎声明顺序拼接、URL 规范化去重（同 URL 合并 `sources`、首见标题胜出）；
  单引擎失败记入 `errors` 不中断其余；全部失败抛 `search` 错误，绝不臆造结果。

## 阶段八：Filter 内容过滤

实现：`src/filter.ts` 纯函数层——`canonicalizeUrl`（去默认端口/fragment/跟踪参数、
query 稳定排序、尾斜杠归一）、域名允许/排除（精确或父域后缀）、关键词任一包含、
URL 与标题双去重、总量预算截断；每条规则的丢弃数独立计数。
验收：`tests/filter.test.mts` **26/26**（含确定性：相同输入逐字节相同输出、
保持输入顺序、不做相关性打分）。

## 阶段九：集成（根工具）

实现：`src/pfetch-core.ts`（根编排）+ `bin.ts`（唯一 Agent 入口，
`createPfetchTool(options?)`，与既有工具同款工厂契约）。
验收：`tests/integration.test.mts` **21/21**（本地综合服务：文章页/动态页/三引擎仿真）。

- fetch：轻路径（网络字节 + 无脚本解析提取）优先，置信度 low 时浏览器渲染兜底，
  并保留「渲染胜出才采用」的判定（不劣化于轻路径结果）；`mode` 五种
  （markdown/text/html/aria/meta）逐一验收，含渲染后动态 DOM 进 html 输出。
- search：根编排串 `searchWeb` → `applyResultFilter`，过滤统计随文本与 details 双呈现；
  域名过滤用例验证只留白名单来源。
- 呈现安全：一切网页文本以「不可信声明」包裹，details 含 source/confidence/via，
  供编排层审计；参数层错误（空 url/未知 op/非法 mode/maxChars 越界）以
  `invalid-params` 明确拒绝而非空转。
- 取消联动：根层 signal 贯通网络与浏览器层；来源区分 `aborted`（调用方）与
  `timeout`（页面截止）。
- 全量回归：七组测试 **181/181**（network 45、proxy 17、browser 30、extract 25、
  search 17、filter 26、integration 21）；tsc 严格模式仅剩与既有 read 工具同型的
  基线项（干净环境缺 pi-agent-core 包别名所致，非本工具代码问题）。

## 最终答复（对规格收尾问题逐项显式回答）

1. **九个阶段是否全部完成并有测试证据？** 是。逐阶段本地验收全部通过：
   阶段一审计（含双 DOM 探针、依赖审计）；阶段二 45/45；阶段三 17/17；
   阶段四 30/30；阶段五（随阶段四 H 段）；阶段六 25/25；阶段七 17/17；
   阶段八 26/26；阶段九 21/21。合计 181 例确定性测试全绿。
2. **真实互联网验证是否完成？** 否（环境不支持）。沙箱出网受限
   （example.com 连接被重置、api.github.com 证书校验失败），故无任何真实站点
   结果被引用；搜索引擎结论限于「本地仿真结构解析 + 合并逻辑」，真实站点
   可用性未经验证，不得外推。
3. **是否实现浏览器自动化（点击/输入/登录/多标签）？** 否，按定位不实现。
   jsdom 层是只读 DOM 渲染，非真实浏览器：无渲染树/布局、无页内 fetch、
   无 location 跳转、srcdoc iframe 为空（均已记录）。
4. **是否依赖仓库外新增运行时（浏览器二进制/子进程/服务）？** 否。全部为
   纯 JS npm 包（undici/jsdom/readability/turndown/dom-accessibility-api/aria-query，
   均无安装脚本，版本钉选见 COMPLIANCE.md），以软加载方式接入，无新增框架抽象。
   需在部署环境执行 README 所列 `npm install`；缺失时按能力报错，不静默降级
   （extract 的策略内回退除外且明示）。
5. **是否存在未实现能力？** 是，且均已如实列明：搜索引擎分页（Bing 需 JS、
   DDG 需 vqd）、SOCKS5（undici experimental）、二进制/PDF 正文通道、
   DNS rebinding 连接级防护。详情见 COMPLIANCE.md「未实现项与理由」。
6. **能否合并（PR）？** 代码、测试、研究记录、README/COMPLIANCE 齐全；
   合入后部署方须执行依赖安装命令（见 README）。框架装配未改动，
   工具经 `createPfetchTool` 换入既有工厂签名即可接入。

