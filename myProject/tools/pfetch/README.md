# PFetch 工具（myProject/tools/pfetch）

面向 Agent 的微型互联网获取工具（纯 Node/TS）：只读获取网页并提取正文、
输出 ARIA 结构快照、多搜索引擎检索与确定性过滤。不是浏览器自动化
（无点击/输入/登录/多标签），也不是爬虫平台。

## Agent 入口

`bin.ts` 是唯一对外入口：`createPfetchTool(options?)` 返回 AgentTool
`{ name: "pfetch", ... }`，与既有工具同款工厂签名。Agent 不得 import
`src/*` 内部模块。类型与跨域契约在 `abc.ts`，实现在 `src/`：

- `src/network.ts`：HTTP/HTTPS 只读请求（手动重定向逐跳 SSRF 复检、
  流式限长、选择性重试、并发限流）、内部表单 POST（仅供搜索适配器）
- `src/browser.ts`：jsdom 页面渲染（子资源经请求拦截器回网络层）
- `src/accessibility.ts`：DOM 推导的 ARIA 近似快照
- `src/extract.ts`：Readability 正文提取 + DOM 回退 + Turndown Markdown
- `src/search.ts`：Bing / DuckDuckGo / Brave 适配器（首屏合并去重）
- `src/filter.ts`：URL 规范化、域名/关键词过滤、去重与预算截断（纯函数）
- `src/pfetch-core.ts`：根编排（fetch 轻路径优先 / 渲染兜底、search 编排）
- `src/deps.ts`：第三方依赖软加载（未安装时给明确错误与安装指引）

## 参数

工具参数为判别联合（单 schema 按 op 使用）：

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `op` | string | 是 | `fetch` 获取页面 / `search` 检索 |
| `url` | string | fetch | 目标 URL（仅 http/https public 地址） |
| `mode` | string | 否 | `markdown`（默认）/`text`/`html`/`aria`/`meta` |
| `maxChars` | number | 否 | 输出字符上限 100..200000，默认 20000（截断标记） |
| `query` | string | search | 检索词 |
| `engines` | string[] | 否 | `bing`/`duckduckgo`/`brave` 子集，默认全部 |
| `locale` | string | 否 | 如 `en-US`、`zh-TW` |
| `maxResults` | number | 否 | 1..100，默认 20 |
| `allowDomains`/`blockDomains` | string[] | 否 | 域名允许/排除（精确或父域后缀如 `.example.com`） |
| `requireInclude` | string[] | 否 | 标题/摘要须包含的关键词（任一命中，不区分大小写） |

输出文本统一以「网页内容·不可信」声明包裹（防提示注入）；机器可读信息在
`details`（fetch: 来源方式/置信度/字符数；search: 过滤统计/引擎失败明细）。

## 安全与资源边界（均经测试锁定）

- SSRF：默认拦截回环/私网/链路本地/保留段（含 IPv4-mapped IPv6）；
  域名解析任一记录落入阻断段即整请求拒绝；重定向逐跳复检。
- 响应体流式上限（默认 5MiB，解压后计量）与单子资源/子资源总数上限；
  页面级超时、加载沉降上限 5000ms。
- 重试仅 GET/HEAD 可重试故障与 429/502/503/504（尊重 Retry-After），POST 不重试。
- 密码不出现在代理错误信息中；页面脚本在 jsdom VM 沙箱内执行，
  页面日志不外泄宿主 stderr。

## 软依赖（需另行安装，见 COMPLIANCE.md 钉选版本）

在 `myProject` 根目录执行（纯 JS 包、无安装脚本）：

```
npm install undici@8.14.1 jsdom@31.3.0 @mozilla/readability@0.6.0 turndown@7.2.2 dom-accessibility-api@0.7.1 aria-query@5.3.2
```

未安装依赖时对应能力报 `missing-dep`（extract 的策略内降级除外，见
`abc.ts` 与 `RESEARCH.md`）：

## 测试

全部测试为本地确定性服务（不依赖真实互联网）：

```
# 依赖定位：把已安装包目录设为环境变量（与仓库既有惯例一致）
PFETCH_TEST_UNDICI=$PWD/node_modules/undici PFETCH_TEST_DEPS=$PWD/node_modules \
  node --experimental-strip-types myProject/tools/pfetch/tests/integration.test.mts
```

各阶段本地验收：network 45 例、proxy 17 例、browser 30 例、extract 25 例、
search 17 例、filter 26 例、integration 21 例（共 181 例，2026-12-23 实测全绿）。
研究记录与逐阶段结论见 `RESEARCH.md`，合规与已知限制见 `COMPLIANCE.md`。
