# mini-pi — 最小可组装 pi-agent

从 `earendil-works/pi-mono` 裁出的可运行工程：**agent 内核 + ai(模型 provider) + schema + tui** 四个整包源码，加自实现的四工具与一组精简增强模块，一个自写 glue 入口。不依赖 coding-agent 那套重型装配层。

## 目录结构

```
mini-pi/
├── package.json          依赖（get-east-asian-width / marked / partial-json / openai + tsx）
├── tsconfig.json         paths 把 @earendil-works/* 映射到 vendor 源码
├── vendor/               整包原始源码（未改逻辑）
│   ├── agent/src         内核：agent-loop + agent + types + proxy
│   ├── ai/src            模型层：provider / api / 流式请求
│   ├── schema/src        类型 + JSON Schema 校验
│   ├── tui/src           终端控件
│   └── telemetry/src     ai 运行时依赖（noop span）
├── src/
│   ├── main.ts              入口：TUI / 非交互、斜杠命令、信任确认 overlay
│   ├── agent-factory.ts     glue：异步组装运行时（模型+工具+MCP+缓存+信任+超时+重试+压缩+持久化钩子）
│   ├── tools/               read / write / edit / bash 四工具
│   ├── persistence.ts       会话 jsonl 持久化 + 快照备份/回滚 + Markdown 导出
│   ├── cache.ts             文件读缓存（key=路径+mtime+size；写/改失效）
│   ├── stats.ts             本地用量日志 usage.jsonl + 汇总
│   ├── retry.ts             指数退避重试 + 可重试/不可重试错误分类
│   ├── trust.ts             目录信任确认（trust.json 持久化）
│   ├── tool-runner.ts       工具包装：信任闸门 + AbortController 超时
│   ├── modes.ts             default / plan / review 模式 + 只读过滤
│   ├── mcp.ts               最小 MCP stdio 客户端（initialize/tools-list/tools-call）
│   ├── compaction.ts        上下文压缩：token 估算 → 超阈值摘要旧消息 → 保留最近 N 条
│   └── utils/fs-utils.ts    路径解析 / 截断 / 二进制判定
└── test/smoke.ts            冒烟测试
```

## 安装与运行

```bash
npm install                       # node >= 22.19.0

# 真实模式（DeepSeek，需 key）
export DEEPSEEK_API_KEY=sk-xxxx
npm start

# demo：内置假模型，不联网、不要 key，自检整条链路
npx tsx src/main.ts --demo

# 指定模型 / 模式 / 工作目录 / 数据目录 / MCP 配置
npx tsx src/main.ts --model deepseek-reasoner --mode plan \
  --cwd /path/to/project --data-dir ./data --mcp mcp.json
```

### 命令行参数

| 参数 | 说明 |
|---|---|
| `--demo` | 内置假模型脚本化响应，不联网 |
| `--model <id>` | `deepseek-chat`（默认）/ `deepseek-reasoner` |
| `--mode <m>` | `default` / `plan` / `review` |
| `--cwd <dir>` | 工作目录，默认当前目录 |
| `--data-dir <dir>` | 会话/快照/统计/信任目录，默认 `<cwd>/.mini-pi` |
| `--mcp <file.json>` | MCP server 配置：`{"servers":[{"name","command","args","env"}]}` |

### TUI 斜杠命令

| 命令 | 作用 |
|---|---|
| `/exit` `/quit` | 退出 |
| `/backup [tag]` | 把当前会话存为快照 |
| `/export [路径]` | 导出 Markdown 会话记录 |
| `/stats` | 本地用量汇总（轮次/输入/输出/工具/错误） |
| `/rollback <序号>` | 回滚到指定快照（序号见 `snapshots/`，0 为最新） |

## 冒烟测试

```bash
npm run smoke
```

覆盖：四工具直调、Agent 闭环（write→read→最终答复回灌）、持久化落盘与恢复、快照备份/回滚、Markdown 导出、缓存命中与失效、压缩摘要、重试错误分类、信任拦截/放行、工具超时中止、plan/review 只读过滤。

## 已支持清单

- 四核心工具：`read`（带行号/分页/截断）、`write`、`edit`（精确替换）、`bash`
- Agent 多轮闭环 + 流式渲染 + 工具调用回灌
- **会话持久化**：每轮结束写 `session.jsonl`，启动自动恢复历史
- **备份 + 回滚**：快照存 `snapshots/`，可按序号回滚消息列表
- **会话导出**：导出 Markdown（含角色/工具调用/结果）
- **文件缓存层**：读结果按 路径+mtime+size 缓存；write/edit 后自动失效
- **重试策略**：连接/首请求阶段指数退避重试（默认 3 次，500ms 起）；429/5xx/过载/网络错误重试，401/403/配额/参数错误不重试
- **工具执行超时**：`AbortController` 中止，默认 60s，超时标记错误
- **目录信任确认**：写/改/bash 前未信任目录需确认；放行后持久化到 `trust.json`，子目录命中
- **MCP 扩展**：stdio JSON-RPC 接入远端工具，工具名前缀 `mcp_<server>_<tool>`；连接失败跳过并告警
- **本地用量统计**：记录模型/provider/模式/token/耗时/工具/错误，支持汇总
- **多模式**：`default` 全工具；`plan`/`review` 只读（仅 read），各自 system prompt
- **上下文压缩**：超窗口 75% 触发，旧消息摘要、最近 N 条保留
- demo 假模型自检；真实 OpenAI 兼容链路错误透传

## 刻意不支持 / 已知限制

| 项 | 说明 |
|---|---|
| 会话云端同步 | 仅本地 jsonl，无账号/云端 |
| 重试范围 | 只覆盖 streamFn 建连/首请求抛错；已完成消息内的上游错误不重试 |
| 压缩轮次 | 单次运行只压缩一轮；摘要失败不阻断主流程 |
| MCP 能力 | 仅工具（tools/list + tools/call），无 resources / prompts；未用真实 server 联调 |
| 模式切换 | 模式在启动时 `--mode` 指定，TUI 内不热切换 |
| 遥测 | 只本地落地 usage.jsonl，不上报远端 |
| 工具集 | 仅 4 核心工具，无 grep / find / ls / powershell |
| 配置界面 | 无模型切换菜单/设置页，走命令行参数与配置文件 |
| 插件/skills 系统 | 未实现 |

## 扩展点

- 加工具：`src/tools/` 新建文件实现 `AgentTool` 接口，在 `tools/index.ts` 注册。
- 换模型：改 `agent-factory.ts` 的 `createProvider(...)`，OpenAI 兼容接口换 baseUrl 即可接 Kimi / 通义 / 本地 vLLM。
- 加 MCP server：在 `--mcp` 配置文件里追加 servers 条目。
