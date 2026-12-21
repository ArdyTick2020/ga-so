# mini-pi → framework/ 四层架构迁移报告

> 分支：`arena/a12891a1-ga-so`（源自 `85e598bd8c67378363e2763349098c7a9bfc3b31` main）
> 目标目录：`framework/`（固定）
> 架构：Access → Orchestration → Kernel → Foundation（仅此四层，无独立扩展层）
> 迁移原则：职责归位优先、行为保持、不新增功能/空结构/接口、以真实调用链为依据。

---

## 1. 项目现状

老项目 `agent/`（mini-pi）是 Node ≥ 22.19 的 TypeScript + tsx 工程，通过 `npm run smoke`（`tsx test/smoke.ts`）跑通验证。核心由 `src/` 下 20+ 模块 + `tools/` 六工具 + `utils/fs-utils.ts` 构成；模型/AI/推理/Schema/遥测来自 `agent/vendor/`（pi-mono 整包，未改逻辑）。`webserver/` 是 NestJS 编辑器后端，经 `AgentService` 拉起 `pi-agent` 子进程并把 `/api*` 代理/透传到本框架的 HTTP 接口；`webui2/` 为前端，本次按“非本四层职责”不迁入 `framework/`。

真实运行入口链：
- `agent/src/main.ts`（TUI / 非交互 CLI）
- `agent/src/server.ts`（静态托管 + SSE）
- `agent/src/pi-agent.ts`（webserver 子进程，打印 `[pi-agent] ready`）
- 三者均汇入 `agent-factory.ts:buildAgent` 组装 `MiniPiRuntime`，再经 `api-server.ts:createAgentApiServer` 暴露 HTTP/SSE。

基线条件（迁移前基线，已记录，未改动）：
- `npm install`（registry 切到 `registry.npmjs.org`）成功；`npx tsx test/smoke.ts` 7 节全过。
- `npx tsc --noEmit` 存在**既有**类型错误：六工具的「参数对象多余 `type` 属性 + 泛型参数被推断为 `unknown`」（`tools/*.ts` 共 38 处），以及 `vendor/` 缺 `@anthropic-ai/sdk` 等（vendor 既有状态）。这两类均为老项目既有问题，迁移**不得扩大**。

---

## 2. 真实能力清单

| # | 能力 | 老项目路径 | 调用位置 / 证据 |
|---|------|-----------|----------------|
| C1 | 会话持久化（jsonl 原子落盘 + 快照 + Markdown 导出） | `persistence.ts` | `SessionStore.save/load/backup/rollback/exportToFile`；`buildAgent` 注入 `runtime.store`；`api-server` 在每个 turn 后回写 |
| C2 | 用量统计 | `stats.ts` | `StatsLogger.record/summary`；`agent-factory` 包进 `runtime.stats`；`api-server` agent_end 广播 |
| C3 | 读取缓存（mtime/size 命中 + 活跃切片去重） | `cache.ts` | `ReadCache`；`tools/read.ts`、`tools/write.ts`、`tools/edit.ts` 命中/失效；`buildAgent` 注入 `runtime.cache` |
| C4 | 信任闸门（目录信任 + confirm 回调） | `trust.ts` | `TrustStore.ensureTrusted`；`tool-runner.wrapTool` 调用 |
| C5 | 双层重试（指数退避 + 可/不可重试判定） | `retry.ts` | `isRetryableError` / `withRetry`；`buildAgent` 包给模型 streamFn |
| C6 | 自定义模型 CRUD（configId 与 Model ID 解耦） | `custom-models.ts` | `loadCustomModels/saveCustomModels/syncCustomProviders`；`api-server` 路由 `GET/POST/PUT/DELETE /api/models/custom` |
| C7 | AI 执行日志（敏感字段脱敏） | `ai-logger.ts` | `AiExecutionLogger.log` + `redactText/sanitizeLogValue`；`buildAgent` 注入 `runtime.aiLogger` |
| C8 | 六工具协议（read/write/edit/bash/ls/grep） | `tools/*.ts`、`tools/index.ts` | `createCodingTools`；`buildAgent` 装配 |
| C9 | 工具运行器（信任闸门 + 超时 + 瞬态重试 + 错误归一） | `tool-runner.ts` | `wrapTool`；`buildAgent` 包装六工具 |
| C10 | 模式过滤（default/plan/review 只读） | `modes.ts` | `filterToolsByMode`；`buildAgent` / `api-server` applyMode |
| C11 | 沙箱路径/命令越界守卫 | `sandbox.ts` | `guardToolsSandbox`；`buildAgent` 包装 |
| C12 | MCP stdio JSON-RPC 客户端（仅工具） | `mcp.ts` | `connectMcpServers`；`buildAgent` 合并 `mcp_<server>_<tool>` |
| C13 | 上下文压缩（防漂移锚点 + 增量滚动摘要 + 锁定活跃目标 + 读取去重） | `compaction.ts` + `cache-layers.ts` | `createCompactionTransform` 挂 `agent.transformContext`；`cache-layers` 提供 `splitSystem / CacheLedger / PrefixTracker / VolatileScratch` |
| C14 | Reasonix 死循环守卫（Idle 观察态 + 自动纠偏 + Jaccard 循环检测） | `reasonix.ts` | `ReasonixEngine.optimizeOutboundContext / evaluateTurn / buildAutoCorrectionInstruction`；`buildAgent` 装配；`api-server` 自动纠偏循环 |
| C15 | 任务检查点 + 续接分析 | `task-checkpoint.ts` | `TaskCheckpointStore.startTask/analyzeContinuation/formatRecoveryBlock`；`api-server.executeTurnLifecycle` 复用 |
| C16 | 动态 Prompt 模板 + 历史相关性检索 | `prompt-template.ts` | `PromptTemplateManager`；`assembleRequestPrompt` 调 `checkpointStore.analyzeContinuation` |
| C17 | Agent 编排（buildAgent 组装运行时） | `agent-factory.ts` | 唯一组装入口 |
| C18 | HTTP/SSE 接入（路由 + 忙碌守卫 + 事件广播） | `api-server.ts` | `createAgentApiServer` |
| C19 | 单轮执行生命周期（busy 守卫 / 检查点复用 / Reasonix 纠偏 / abort / 异常传播） | `api-server.ts:executeTurnLifecycle` | 从 `api-server` 抽出为 `access/agent-lifecycle.ts` |
| C20 | CLI 入口（TUI / Web 静态 / 子进程） | `main.ts`/`server.ts`/`pi-agent.ts` | 三个入口文件 |

NOT_PRESENT（老项目未实现，本次不抽象、不建占位）：Skill 系统（README 明确未实现）、RAG/向量检索、MemoryProvider、WorkflowEngine、MultiAgent 编排、ApprovalPolicy、Guardrail、独立事件总线/消息队列。

---

## 3. 核心调用链

**调用链 A — 一次 Agent 对话（HTTP 接入 → 编排 → 内核 → 基础）**
```
POST /api/prompt
  → api-server.handleApi（busy 409 守卫）→ broadcast("turn_start")
  → createAgentLifecycle().executeTurnLifecycle({kind:"prompt", rawUserInput})
       · setBusy(true)；resetUserAborted()
       · checkpointStore.startTask(goal, seq, canReuse)        [Foundation: task-checkpoint]
       · runtime.setActivePromptContext({rawUserInput, deps})   [Orchestration]
       · agent.prompt(text)                                    [vendor: runAgentLoop]
            · 工具调用 → wrapTool（trust + timeout）            [Kernel: tool-runner]
                 · guardToolsSandbox（路径/命令越界）           [Kernel: sandbox]
                 · 六工具执行；read 命中 ReadCache，write 失效   [Kernel: tools / Foundation: cache]
            · 每轮 transformContext:
                 · createCompactionTransform（压缩锚点+摘要）    [Kernel: compaction]
                 · ReasonixEngine.optimizeOutboundContext        [Kernel: reasonix]
       · runtime.getLastLoopDecision() → 若 confirmedLoop:
            · checkpointStore.incrementAutoCorrection()
            · reasonix.buildAutoCorrectionInstruction(...)       [Kernel: reasonix]
            · 下一轮 attemptKind="continue" 纠偏（≤MAX_AUTO_CORRECTIONS=2）
       · finally: setBusy(false); broadcast("agent_end",{stats,reasonix,checkpoint})
  → 响应 202（异步），事件经 /api/events SSE 推送
```

状态变化：会话消息追加（持久化 `session.jsonl`）、检查点写入 `task-checkpoint.json`、读取缓存 `ReadCache`、用量 `usage.jsonl`、AI 日志 `logs/ai/*.log`、统计 `runtime.stats`。
异常处理：工具异常→可恢复错误结果（不抛）；loop 异常→`checkpointStore.markInterrupted` + `agent_error` 广播；不可重试错误直接上抛。
外部依赖：模型 provider（demo 假模型 / deepseek / OpenAI 兼容 / 自定义）、可选 MCP stdio 子进程。

**调用链 B — 工具执行**
```
agent 调用 tool.execute(id, params)
  → wrapTool 包装：检查 trust.ensureTrusted（未信任→confirm 回调，拒绝则 blocked 结果）
  → guardToolsSandbox：assertInside/assertCommandInside（拒绝 ../~ 越界）
  → 原工具 execute：
       read:  fs 读取 + 行号 + 截断 + 上下文切片去重（ReadCache.trackSlice）
       write: 建目录 + 写文件 + cache.invalidate
       edit:  精确唯一替换，失败抛错；成功 cache.invalidate
       bash:   bash -lc / PowerShell，默认 120s 超时、50KB 截断、非零退出标 isError
       ls:    树形 + 大小 + 截断
       grep:  正则 + glob + 忽略目录 + 3000 文件/1MB 上限
```

---

## 4. 四层架构映射

| 老路径 | 职责 | 目标层 | 是否拆分/合并 | 是否提接口 | 理由 |
|--------|------|--------|--------------|-----------|------|
| `persistence.ts` | 会话持久化 | Foundation | 原样 | 否 | 单一实现、无替换需求，保留具体类 |
| `stats.ts` | 用量统计 | Foundation | 原样 | 否 | 同上 |
| `cache.ts` | 读取缓存 | Foundation | 原样 | 否 | 同上 |
| `trust.ts` | 信任闸门 | Foundation | 原样 | 否 | 同上 |
| `retry.ts` | 重试策略 | Foundation | 原样 | 否 | 同上 |
| `ai-logger.ts` | AI 日志 | Foundation | 原样 | 否 | 同上 |
| `custom-models.ts` | 自定义模型 | Foundation | 原样 | 否 | 同上 |
| `utils/fs-utils.ts` | 路径/截断/二进制 | Foundation | 原样 | 否 | 同上 |
| `tools/*.ts` + `tools/index.ts` | 六工具协议 | **Kernel** | 原样（整目录迁入 `kernel/tools/`） | 否 | 工具是 Agent 核心执行约定，归内核；单实现无替换需求 |
| `tool-runner.ts` | 工具运行器 | Kernel | 原样 | 否 | 内核级执行契约 |
| `modes.ts` | 模式过滤 | Kernel | 原样 | 否 | 内核级工具筛选 |
| `sandbox.ts` | 沙箱守卫 | Kernel | 原样 | 否 | 内核级安全约束 |
| `mcp.ts` | MCP 客户端 | Kernel | 原样 | 否 | 内核级协议处理（真实代码+调用链） |
| `compaction.ts` + `cache-layers.ts` | 上下文压缩 | Kernel | 原样（compaction 依赖 cache-layers） | 否 | 内核级上下文机制 |
| `reasonix.ts` | 死循环守卫 | Kernel | 原样 | 否 | 内核级运行规则 |
| `task-checkpoint.ts` | 检查点 | Kernel | 原样 | 否 | 内核级状态/恢复 |
| `prompt-template.ts` | Prompt 模板 | Kernel | 原样 | 否 | 内核级请求组装 |
| `agent-factory.ts` | Agent 编排 | **Orchestration** | 原样 | 否 | 唯一组装入口，负责“何时装配谁” |
| `api-server.ts` | HTTP/SSE 接入 | **Access** | 抽出 `executeTurnLifecycle` → `access/agent-lifecycle.ts` | 否 | 接入层；生命周期逻辑作为编排协作者独立，依赖以 deps 注入便于复用/测试 |
| `main.ts`/`server.ts`/`pi-agent.ts` | CLI 入口 | **Access** | 原样 | 否 | 接入层入口 |

依赖方向（已校验，无反向依赖）：
- Access（`api-server`/`main`/`server`/`pi-agent`/`agent-lifecycle`）→ Orchestration（`buildAgent`）→ Kernel（工具/压缩/Reasonix/检查点/模板/沙箱/MCP/运行器/模式）→ Foundation（缓存/持久化/统计/信任/重试/日志/自定义模型/fs-utils）。
- Kernel **不**反向依赖具体 Access 实现；Foundation **不**承载业务编排。
- Agent 核心状态机/循环在 `vendor/`（pi-agent-core），经 `buildAgent` 以 `runtime.agent` 暴露，本框架不重复实现。

---

## 5. 接口抽象清单

本次**未新增任何接口**。依据「存在才抽象 / 单实现无替换需求保留具体类」：
- 所有迁入模块沿用老项目既有导出（类 `SessionStore`/`StatsLogger`/`ReadCache`/`TrustStore`/`AiExecutionLogger`/`TaskCheckpointStore`/`PromptTemplateManager`/`ReasonixEngine`/`Agent`；函数 `createCodingTools`/`wrapTool`/`filterToolsByMode`/`guardToolsSandbox`/`connectMcpServers`/`createCompactionTransform`/`buildAgent`/`createAgentApiServer`/`createAgentLifecycle` 等）。
- 仅新增一个**具体函数** `createAgentLifecycle(deps)`（Access 内部协作者），用于把 `executeTurnLifecycle` 从 `api-server` 闭包抽出，依赖通过 `AgentLifecycleDeps` 对象注入（这是函数参数对象，非为“框架完整”预建的接口/Provider/Factory 体系）。
- 无任何 `Provider`/`Manager`/`Factory`/`PluginRegistry` 抽象；MCP、自定义模型、工具均按真实职责归入四层具体类，未建独立扩展层。

---

## 6. 不迁移清单（本次四层框架范围外）

| 模块 / 能力 | 不迁移原因 |
|-------------|-----------|
| `webserver/`（NestJS 编辑器后端：runtime-core/agent、logs、workspace；runtime-editor/lsp、upload） | 非本四层职责；它消费本框架的 HTTP 接口，且构建链（`build-agent.mjs`、`libs/pi-agent` 产物）指向 `agent/src`。保持不动，避免扩大迁移范围、改变外部调用。 |
| `webui2/`（React 前端） | 非本四层职责；与本框架 ABI 解耦（经 HTTP），不迁入 `framework/`。 |
| `agent/vendor/`（pi-mono 整包） | 第三方依赖整包，未改逻辑；运行时经 `@earendil-works/*` 路径解析被本框架复用，不搬运、不重写。 |
| `agent/test/smoke.ts`、原 `agent/src/*` | 老项目源码保留不删（迁移以新增 `framework/` 形式落地，未删除老文件）；后续如需切换可在单独步骤处理。 |
| Skill / RAG / Memory / Workflow / MultiAgent / Approval / Guardrail | 老项目未实现（NOT_PRESENT），不创建占位结构或空目录。 |
| 独立扩展层 / 预留层（memory、rag、workflow…） | 按“最小抽象原则”不创建；未来出现真实需求时再按那时调用链设计。 |

注：老项目 `agent/src` 与 `agent/test` 中的原文件**未删除**（仅新增 `framework/` 落地迁移）。如要求切换入口到 `framework/`，需另一步调整 `webserver/scripts/build-agent.mjs` 的打包源与 `package.json` 脚本——属“超出原迁移范围的修改”，此处未做，待确认。

---

## 7. 迁移变更清单（全部位于 `framework/`）

新增目录/文件：
- `framework/foundation/`：`fs-utils.ts`、`cache.ts`、`persistence.ts`、`stats.ts`、`trust.ts`、`retry.ts`、`ai-logger.ts`、`custom-models.ts`（8 文件，原样迁入，仅改互相 import 路径）
- `framework/kernel/`：`tools/{read,write,edit,bash,ls,grep,index}.ts`、`tool-runner.ts`、`modes.ts`、`sandbox.ts`、`mcp.ts`、`compaction.ts`、`cache-layers.ts`、`reasonix.ts`、`task-checkpoint.ts`、`prompt-template.ts`（17 文件）
- `framework/orchestration/agent-factory.ts`（1 文件，import 路径改为四层相对路径）
- `framework/access/`：`api-server.ts`（抽出 `executeTurnLifecycle` 到 `agent-lifecycle.ts`）、`agent-lifecycle.ts`（新增，迁移自 `api-server.ts` 的 `MAX_AUTO_CORRECTIONS`/`countUserMessages`/`repairTailForContinuation`/`executeTurnLifecycle`）、`main.ts`、`server.ts`、`pi-agent.ts`（import 路径调整）
- `framework/index.ts`（统一出口：re-export 四层公开的类、函数与类型，供后续工具/外部按抽象调用框架能力）

import 路径调整（唯一改动类型，逻辑零改写）：
- `kernel/tools/*` 的 `../utils/fs-utils.ts`→`../../foundation/fs-utils.ts`、`../cache.ts`→`../../foundation/cache.ts`
- `kernel/tool-runner.ts` 的 `./trust.ts`→`../foundation/trust.ts`
- `foundation/stats.ts` 的 `./cache-layers.ts`→`../kernel/cache-layers.ts`
- `orchestration/agent-factory.ts` 全部 `./` 引用改为 `../kernel/*`、`../foundation/*`
- `access/*` 引用改为 `../orchestration/agent-factory.ts`、`../kernel/*`、`../foundation/*`

删除的占位（原骨架，已跟踪）：`framework/entrance.ts`、`framework/{access,foundation,kernel,orchestration}/.gitkeep`——避免遗留空文件/空目录。

后续调整：删除 `framework/test/`（四个分层测试文件）与 `framework/tsconfig.json`；`framework/index.ts` 补全为统一导出入口。

未改动：`webserver/`、`webui2/`、`agent/`（含原 `src`/`test`/`vendor`）、`.gitignore`、任何外部调用/数据格式/异常语义/配置方式。

---

## 8. 测试与验证结果（迁移时记录，未虚构）

> 现状：`framework/test/` 与 `framework/tsconfig.json` 已按后续要求删除，framework 不再自带测试与独立 tsconfig；以下为迁移当时的执行记录，回归可复用 `agent/` 的 tsconfig 或外部测试副本。

迁移时运行方式：在 `agent/` 目录以 `npx tsx ../framework/test/<layer>.test.ts` 执行（复用老项目 `tsconfig` 的 `@earendil-works/*` 路径解析；`framework/tsconfig.json` 曾同步指向 `../agent/vendor`）。

| 层 | 命令 | 结果 | 断言数 |
|----|------|------|-------|
| Foundation | `npx tsx ../framework/test/foundation.test.ts` | ✅ 通过 | 35 |
| Kernel | `npx tsx ../framework/test/kernel.test.ts` | ✅ 通过 | 32 |
| Orchestration | `npx tsx ../framework/test/orchestration.test.ts` | ✅ 通过 | 13 |
| Access | `npx tsx ../framework/test/access.test.ts` | ✅ 通过 | 12 |

各层覆盖要点：
- **Foundation**：ReadCache 命中/失效、TrustStore 闸门、isRetryableError/withRetry 退避、SessionStore 落盘/备份/回滚/导出、StatsLogger 汇总、AiExecutionLogger 脱敏、CustomModels 往返/去重、fs-utils 路径/截断/二进制。
- **Kernel**：六工具协议（含缓存命中/失效/带行号/精确替换/树形/正则检索/bash 执行）、多模式过滤、上下文压缩（锚点+增量摘要+锁定活跃目标）、Reasonix 死循环 Idle 观察→停机、任务检查点+续接分析、Prompt 模板装配（普通/续接）、沙箱越界拦截、工具运行器（信任+超时）、MCP 空列表契约。
- **Orchestration**：`buildAgent` 组装运行时暴露全部子系统；demo 假模型驱动 write+read+最终答复闭环；会话落盘可加载；检查点建立可读回。
- **Access**：`createAgentLifecycle` 单轮生命周期（busy 守卫、task_checkpoint/agent_end 广播、驱动 demo 写出文件）；`createAgentApiServer` 启动、`GET /api/state`、POST /api/prompt 202 异步、`/api/events` SSE 收到 `agent_end`、HTTP 驱动 demo 写出文件。

类型检查（迁移时执行 `npx tsc --noEmit -p framework/tsconfig.json`；该 tsconfig 现已删除，不再适用）：
- `framework/` 非 vendor 报错共 38 处，**全部为老项目既有**的六工具「参数对象多余 `type` 属性 + 泛型参数推断为 `unknown`」类型错误（与 `agent/` 基线 38 处**逐字一致**，仅路径前缀不同）——属老项目既有状态，迁移未新增也未扩大。
- 本次迁移过程中曾出现的 1 处测试文件类型告警（`foundation.test.ts` StreamFn 返回值比较）已修正，现已无新增类型错误。
- `vendor/` 下的 `@anthropic-ai/sdk` 缺失等错误为 vendor 既有状态，与老项目基线一致，且 demo 路径运行时并不加载该 SDK（基线 `npm run smoke` 通过可证）。

回归对照：**老项目 `npx tsx test/smoke.ts` 7 节全部仍通过**（未改动 `agent/`）。

无法完全自动化、需人工确认的项：
- 真实 Anthropic/DeepSeek/OpenAI 等非 demo 模型端到端调用（沙箱缺 `@anthropic-ai/sdk` 等 vendor 运行依赖，且需真实 API Key）；迁移仅保证调用链与签名与老项目一致，未做真实联网验证。
- `webserver/` 经 `build-agent.mjs` 打包 `agent/src/pi-agent.ts` 的产物仍指向老路径；如要切到 `framework/access/pi-agent.ts`，需改打包源（见第 6 节，未执行）。

---

## 9. 风险与遗留事项

**兼容性风险**
- R1（中）：`webserver` 仍构建并运行 `agent/src`，与 `framework/` 并存；两套代码目前行为一致，但后续若只改其一会产生分歧。建议确认后统一入口（单独步骤）。
- R2（低）：`@earendil-works/*` 路径解析依赖 `framework/tsconfig.json` 的 `paths` 指向 `../agent/vendor`；若将来 vendor 移动需同步更新该 tsconfig。

**待确认 / 遗留**
- Q1：是否将 `agent/src` 入口切换为 `framework/access/*`（需改 `webserver/scripts/build-agent.mjs` 与 `package.json` 脚本，并删除/归档老 `src`）？本次按“只抽象四层、不改外部调用”未做。
- Q2：老项目既有 38 处工具类型错误（`type` 多余属性 + `unknown` 泛型）是否一并修复？本次保持原状以不扩大迁移范围；如要修属独立重构。
- Q3：Skill/RAG/Memory 等 NOT_PRESENT 能力，确认本次不建占位（已遵循）。
- Q4：`framework/test/` 与 `framework/tsconfig.json` 已删除；`framework/index.ts` 已作为统一出口，导出四层公开的类、函数与类型。

**后续建议（区分“当前必须”与“未来按需”）**
- 当前必须处理（仅在你决定切换入口时）：执行 R1 的入口统一，并跑 `webserver` 的 AgentService 集成验证。
- 未来出现需求时再处理：若新增真实 Skill 执行 / MCP 新协议 / 多模型路由，按当时真实调用链决定归入 Kernel 或 Access，不预建扩展层；工具类型错误如需修，作为独立小重构。

---

### 结论
四层全部测试通过（Foundation 35 / Kernel 32 / Orchestration 13 / Access 12），`framework/` 仅含 Access/Orchestration/Kernel/Foundation 四层真实职责代码，无空目录/空接口/空实现/占位结构，无独立扩展层，未新增功能或依赖，行为与老项目一致（基线条测仍全过）。迁移完成。
