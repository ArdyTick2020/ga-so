# Framework 职责审计与实现隔离报告（FRAMEWORK-RESPONSIBILITY-AUDIT）

> 任务：`propmt-6.txt` — 职责审计与物理拆分（非架构重构）。
> 范围：`myProject/framework/`（四层：access / foundation / kernel / orchestration）。
> 结果：所有确认越界的具体实现隔离至 `myProject/other/`（镜像四层目录），Framework 仅保留真实存在的规范与契约类型。`runtime/` 未提前建设（本次不创建）。
> 本报告先输出审计结论（第一阶段），再记录拆分清单与验证结果（第二至四阶段）。

---

## 一、第一阶段：全量审计结论

审计方式：逐文件完整阅读 `framework/` 全部 32 个 TS 文件（约 5,700 行），并用 grep 核对每个模块的真实调用方（framework 内部、`myProject/tools/*`、`agent/`、`webserver/`、`package.json` scripts）。

### 1.0 审计总览

| 层 | 文件数 | 全部具体实现 | 含可保留规范 | Framework 保留 |
|---|---|---|---|---|
| access | 5 | 5 | 0（契约类型与具体运行时类型 MiniPiRuntime 不可分离） | 无（目录以 README 说明保留骨架） |
| foundation | 8 | 8（其中 2 个文件含独立规范类型可拆出） | ai-logger / retry | 2 个规范类型文件 |
| kernel | 9 + tools/7 | 全部含实现 | 6 个文件含独立规范类型可拆出 | 7 个规范文件 |
| orchestration | 1 | 1（组装根） | 0（MiniPiRuntime 与具体类耦合） | 无（目录以 README 说明保留骨架） |
| index.ts | 1 | — | — | 重写为仅导出规范类型 |

### 1.1 Access 层（定位：对外接入协议与生命周期规范）

| 文件 | 行数 | 当前职责 | 实际调用方 | 是否含抽象 | 判定 | 目标路径 |
|---|---|---|---|---|---|---|
| access/agent-lifecycle.ts | 214 | 单轮执行生命周期编排（prompt/continue、检查点复用、Reasonix 死循环自动纠偏、abort/忙碌守卫） | api-server.ts | 有接口（AgentLifecycle/AgentLifecycleDeps）但依赖具体类型 MiniPiRuntime/ReasonixEngine/TaskCheckpointStore | **整体迁移**：接口与具体运行时类型不可分离，单独保留即空壳/反向依赖 | other/access/agent-lifecycle.ts |
| access/api-server.ts | 917 | HTTP API 服务：全部路由、SSE 广播/心跳、自定义模型 CRUD、模板读写、确认通道、服务监听/关闭 | pi-agent.ts、server.ts、main.ts 之外无 | 接口 AgentApiServer(Options) 中 `runtime: MiniPiRuntime` 为具体类型 | **整体迁移**（HTTP 服务实现属 §2.1 明列越界项） | other/access/api-server.ts |
| access/main.ts | 256 | TUI/非交互 CLI 应用入口（pi-tui 渲染、斜杠命令、stdin 处理） | package.json `start` | 无 | **整体迁移**（应用入口/启动） | other/access/main.ts |
| access/pi-agent.ts | 82 | 子进程入口（webserver 以子进程拉起，参数解析、就绪信号） | webserver 经构建产物拉起（见 1.5） | 无 | **整体迁移** | other/access/pi-agent.ts |
| access/server.ts | 112 | Web UI 静态托管 + 入口（MIME、路径防护） | package.json `web` | 无 | **整体迁移** | other/access/server.ts |

**Access 层结论**：五个文件全部为「应用入口 + HTTP 服务 + 生命周期执行」的具体实现。唯一候选契约 `AgentApiServer`/`AgentApiServerOptions` 的类型定义与具体运行时聚合类型 `MiniPiRuntime` 直接耦合——若留在 Framework 必然形成 Framework→Other 反向依赖或需要改写类型（违反 §3.3）。按 §4.1「如果整个文件都是具体实现，直接迁出，不要人为保留空壳」整体迁出。Framework 的 `access/` 目录保留（README 说明），以维持四层架构骨架。

### 1.2 Foundation 层（定位：框架基础能力抽象与公共规范）

| 文件 | 行数 | 当前职责 | 实际调用方 | 判定 | Framework 保留 / 迁移 |
|---|---|---|---|---|---|
| foundation/ai-logger.ts | 80 | 日志级别类型 + 通用脱敏纯函数 + 按日期落盘的执行日志记录器 | agent-factory、api-server、agent-lifecycle | **拆分** | 保留 `AiLogLevel`（日志级别契约，spec 4.2 表）→ framework；`redactText`/`sanitizeLogValue`/`AiExecutionLogger`（文件写入与记录器）→ other |
| foundation/cache.ts | 92 | ReadCache：mtime/size 命中缓存 + 活跃切片去重 | agent-factory、kernel/tools/read/write/edit、**tools/read、tools/write（type-only，4 处 import）** | **整体迁移**（具体缓存结构与算法，spec 4.2 表） | 无；tools/read、tools/write 的 import 路径同步调整（§八允许的必需依赖调整） |
| foundation/custom-models.ts | 184 | 自定义模型配置文件读写 + 生成 provider（绑定 pi-ai SDK `createProvider`/`openAICompletionsApi`） | agent-factory、api-server | **整体迁移**（配置加载/模型注册实现 + 具体模型 SDK 绑定） | 无（`CustomModelEntry` 的全部消费方均随迁，单独保留即空壳） |
| foundation/fs-utils.ts | 55 | 路径解析/截断/二进制判定等文件操作工具函数 | kernel/tools/*（旧六工具） | **整体迁移**（文件系统操作实现，spec 4.2 表） | 无。与 `shares/fs-utils.ts` 的重叠仅记录（见 11.4），不合并、不改 Shares 定位 |
| foundation/persistence.ts | 168 | SessionStore：会话 jsonl 落盘/快照/回滚/Markdown 导出 | agent-factory、api-server、main.ts | **整体迁移**（文件持久化，§2.1 明列） | 无 |
| foundation/retry.ts | 42 | RetryOptions + 可重试判定 + streamFn 指数退避包装 | agent-factory | **拆分** | 保留 `RetryOptions`（重试策略配置规范）→ framework；`isRetryableError`/`withRetry`（执行/等待/退避实现）→ other |
| foundation/stats.ts | 74 | StatsLogger：usage.jsonl 记录/汇总 | agent-factory、api-server、main.ts | **整体迁移**（统计计算/存储/记录，spec 4.2 表） | 无（`UsageRecord` 消费方均随迁） |
| foundation/trust.ts | 47 | TrustStore：目录信任存储/读取/确认执行 | agent-factory、tool-runner | **整体迁移**（信任存储/确认执行实现，spec 4.2 表） | 无 |

### 1.3 Kernel 层（定位：Agent 核心能力抽象与扩展协议）

| 文件 | 行数 | 当前职责 | 实际调用方 | 判定 | Framework 保留 / 迁移 |
|---|---|---|---|---|---|
| kernel/cache-layers.ts | 147 | 缓存三层状态、前缀指纹（sha256）、缓存账本、草稿区、system 切分 | reasonix、agent-factory、stats | **拆分**（spec 4.3.1：保留缓存协议与数据规范） | 保留 `CacheBreakReason`、`TurnCacheRecord` → framework；`PrefixTracker`/`CacheLedger`/`VolatileScratch`/`prefixFingerprint`/`splitSystem`（指纹计算/账本统计/状态维护实现）→ other |
| kernel/compaction.ts | 425 | 上下文压缩：CJK token 估算、安全尾部选择、增量滚动摘要、工具结果收缩 | reasonix、prompt-template、agent-factory | **拆分**（spec 4.3.2：保留真实压缩契约） | 保留 `CompactionOptions`/`CompactionController`/`ViewBreakInfo` → framework；估算/裁剪/摘要/收缩算法与 `createCompactionTransform` → other |
| kernel/mcp.ts | 126 | 最小 MCP stdio 客户端：spawn 子进程、JSON-RPC、工具发现/调用、批量连接 | agent-factory、main.ts | **拆分**（spec 4.3.3：保留 MCP 接入规范） | 保留 `McpServerConfig`（接入配置规范）→ framework；`McpClient`/`connectMcpServers`（SDK 调用/连接管理/Transport 实现）→ other |
| kernel/modes.ts | 34 | Mode 类型 + 三个具体模式配置（含中文 system prompt）+ 按模式过滤 | agent-factory、api-server、main/pi-agent/server | **拆分**（spec 4.3.4：区分模式协议与具体模式配置） | 保留 `Mode` 类型（模式协议）→ framework；`MODES` 具体配置与 `filterToolsByMode` → other（具体模式配置不作为 Framework 强制标准） |
| kernel/prompt-template.ts | 488 | 占位符规范 + 默认模板 + PromptTemplateManager（文件读取/历史检索/动态组装/持久化） | agent-factory、api-server、agent-lifecycle | **拆分**（spec 4.3.5：保留必要模板协议） | 保留 `PromptPlaceholderSpec`/`PROMPT_PLACEHOLDERS`（占位符协议）/`PromptTemplateConfig`/`ExternalFileAttachment`/`ExternalSelectionAttachment`/`ExternalDependenciesInput`（输入输出规范）→ framework；`DEFAULT_PROMPT_TEMPLATE`（具体模板内容）与 Manager（组装/检索/持久化实现）→ other |
| kernel/reasonix.ts | 545 | Reasonix 优化引擎：token 渐进优化、空转/死循环检测、指标 | agent-factory、api-server、agent-lifecycle | **拆分**（spec 4.3.6：Reasonix 具体算法全部迁出） | 保留 `ReasonixMode`/`ReasonixStepRecord`/`ReasonixLoopDecision`/`ReasonixOptimizationMetrics`（优化策略契约、结果结构与事件规范）→ framework；`ReasonixEngine`/`sortAgentTools`/`targetLogarithmicSavingsRatio` 及全部算法 → other |
| kernel/sandbox.ts | 100 | 路径越界守卫：isInside/assertInside（含 realpath 软链复核）/assertCommandInside/guardToolsSandbox | agent-factory | **整体迁移**（具体路径解析/权限检查/执行拦截实现，spec 4.3.7；文件中不存在独立协议类型，按 §3.1 不制造）。工作区既有未提交的安全加固（realpath 复核）随迁保留，安全约束不削弱 | 无 |
| kernel/task-checkpoint.ts | 342 | 检查点数据结构 + TaskCheckpointStore（文件持久化、状态流转、续接判定） | agent-factory、api-server、agent-lifecycle、prompt-template | **拆分**（spec 4.3.8：保留检查点与状态流转规范） | 保留 `TaskStatus`/`TaskStepRecord`/`TaskCheckpoint`/`ContinuationAnalysis` → framework；`TaskCheckpointStore`/`isContinuationInstruction`/续接正则 → other。与独立 `tools/task/` 工具群无任何依赖关系（已核实），不混淆 |
| kernel/tool-runner.ts | 114 | 工具执行器：信任闸门 + 60s 超时 + 瞬态重试 + 错误归一 | agent-factory | **整体迁移**（具体执行器/拦截器/超时/授权执行实现，spec 4.3.9；`ToolRunnerOptions` 依赖具体 `TrustStore` 无法独立保留） | 无（工具契约 `AgentTool` 由 vendor `@earendil-works/pi-agent-core` 提供，本就是外部规范） |
| kernel/tools/*（bash/edit/grep/ls/read/write/index） | 610 | 旧版六工具实现 + createCodingTools 装配 | agent-factory（`createCodingTools`、`createReadTool`）；framework/index.ts 重导出 | **整体迁移**（具体工具实现不得留在 Framework，spec 4.3.10） | 无。审计结论：仍被 agent-factory 实际调用（运行链路依赖）→ 迁入 other 并保持兼容；read/write 与 `myProject/tools/read|write` 新实现功能重叠、grep/ls 与 `tools/grep` 等存在新旧两套 → 在 11.4 标记「已被独立 tools/ 替代/重叠」，不删除、不重新注册、不覆盖新实现 |

### 1.4 Orchestration 层（定位：组装、编排与依赖交互规范）

| 文件 | 行数 | 当前职责 | 判定 |
|---|---|---|---|
| orchestration/agent-factory.ts | 441 | 创建 Agent 实例、初始化 DeepSeek/faux Provider（绑定 pi-ai SDK）、注册六工具+MCP、初始化缓存/日志/会话存储/TrustStore/Reasonix/Compaction/模板/检查点、绑定重试与生命周期监听、组装 MiniPiRuntime | **整体迁移**至 other/orchestration/。§4.4：具体实例化与组装属运行时实现；`MiniPiRuntime` 字段全部为具体类（SessionStore/StatsLogger/ReasonixEngine…），保留接口必然空壳或反向依赖——§4.4 明示「不得强行制造空工厂接口」 |

### 1.5 外部调用关系核实（决定哪些调用方必须调整）

| 调用方 | 引用 | 影响 |
|---|---|---|
| `myProject/package.json` scripts（start/web/pi-agent） | `tsx framework/access/{main,server,pi-agent}.ts` | 入口迁 other 后脚本改为 `tsx other/access/...`（§六：现有应用入口可暂时依赖 Other） |
| `myProject/tools/read`（bin.ts、src/read-core.ts、tests）与 `myProject/tools/write`（bin.ts、src/write-core.ts） | **type-only** `import type { ReadCache } from ".../framework/foundation/cache.ts"` | cache 迁移后同步改 4 处 import 路径（§八允许的必需依赖调整；不改任何逻辑） |
| `webserver/`（NestJS） | 以**子进程**拉起构建产物 `dist/libs/pi-agent/index.js`（`webserver/src/config/app.config.ts`），不直接 import framework 源码 | 不受本次拆分影响，无需修改 |
| `agent/`（mini-pi 老项目） | 自带 `agent/src/agent-factory.ts` 等独立副本，不 import framework | 不受影响 |
| `framework/index.ts` | 聚合导出全部四层 | 无外部消费者（已 grep 核实）；重写为仅导出 Framework 规范类型 |
| `framework/package.json`、`framework/tsconfig.json`、`agent.build.mts`、`runtime/` | spec 提及 | **实际不存在**（已核实），报告中如实记录；本次不创建 |

### 1.6 依赖方向规范落实

拆分后的合法依赖：`other/** → framework/**`（公开契约类型）、`other/** → @earendil-works/*`（vendor SDK）、`other/** → node:*`；`framework/** →` 仅 node 内置（保留文件均为纯类型，实际零导入）与 vendor 的**纯类型**导入（`AgentMessage`/`AgentTool`，属输入输出规范）。禁止：framework → other、framework → runtime、framework → 具体工具实现、framework 绑定具体模型 SDK（`createProvider`/`openAICompletionsApi` 等 SDK 绑定全部位于 other）。

---

## 二、第二阶段：逐层拆分（执行记录）

按规格顺序逐层执行，每层迁移后立即做模块解析检查（`Cannot find module` 必须为 0），
strict 基线对比与全量验证在第四阶段汇总（§四 / 11.5）。

### 2.1 Layer 1 — Access

- `git mv framework/access/{agent-lifecycle,api-server,main,pi-agent,server}.ts → other/access/`（5 文件整体迁移，`git mv` 保留重命名追踪）。
- 5 处 `Mode` / `ExternalDependenciesInput` type-only import 改指 `framework/kernel/{modes,prompt-template}.ts`（Other→Framework 规范方向）。
- `framework/access/` 置 README：说明契约 `AgentApiServer` 与 `MiniPiRuntime` 直接耦合、无独立抽象价值，本层留空骨架（§4.1 判定）。
- 验证：模块解析 0 错；access 自身对 kernel 的兄弟路径引用（`../kernel/...`）在镜像目录下天然成立，无需改动。

### 2.2 Layer 2 — Foundation

- `git mv framework/foundation/{ai-logger,cache,custom-models,fs-utils,persistence,retry,stats,trust}.ts → other/foundation/`（8 文件）。
- 规范拆分 2 件：`AiLogLevel` 留 framework（新建 `framework/foundation/ai-logger.ts`）；`RetryOptions` 留 framework（新建 `framework/foundation/retry.ts`）；实现侧删除原定义并 `import type` 指回 framework。
- 引用重定向 26 处：`kernel/tool-runner.ts`（trust）1、`kernel/tools/*` 8、`orchestration/agent-factory.ts` 7、`framework/index.ts` barrel 10。
- 验证：strict 错误集与拆分前逐条相等（45 == 45，零新增）。

### 2.3 Layer 3 — Kernel

- 整体迁移：`git mv framework/kernel/tools → other/kernel/tools`（7 文件，镜像路径使工具群内部相对 import 与 foundation 引用深度同时成立）、`git mv framework/kernel/{sandbox,tool-runner}.ts → other/kernel/`（sandbox 含未提交加固，随迁保留）。
- 规范拆分 7 件（逐行区间切割，切点断言校验，行数守恒核对通过）：

| 文件 | framework 保留 | other 实现 | 行数守恒 |
|---|---|---|---|
| mcp.ts | `McpServerConfig` | JsonRpcMessage/McpClient/connectMcpServers | 126 = 6+120 ✓ |
| cache-layers.ts | `CacheBreakReason`+`TurnCacheRecord` | PrefixTracker/CacheLedger/VolatileScratch/splitSystem | 147 = 15+132 ✓ |
| compaction.ts | `CompactionOptions`/`ViewBreakInfo`/`CompactionController` | 估算/裁剪/摘要/createCompactionTransform | 425 = 24+401 ✓ |
| modes.ts | `Mode` | MODES/filterToolsByMode | 34 = 1+33 ✓ |
| reasonix.ts | `ReasonixMode`/`StepRecord`/`LoopDecision`/`OptimizationMetrics` | 引擎与全部算法 | 545 = 36+509 ✓ |
| prompt-template.ts | 占位符规范 + 模板/附件/外部依赖契约 | DEFAULT_PROMPT_TEMPLATE/Manager/特征提取 | 488 = 60+428 ✓ |
| task-checkpoint.ts | `TaskStatus`/`TaskStepRecord`/`TaskCheckpoint`/`ContinuationAnalysis` | isContinuationInstruction/TaskCheckpointStore | 342 = 36+306 ✓ |

- 拆分中发现的片段内依赖：`ViewBreakInfo.breakReason: CacheBreakReason` → framework 规范文件新增层内规范引用 `./cache-layers.ts`（Framework→Framework，合法方向）；other 侧 `CacheBreakReason` 同步改指规范源。
- `agent-factory.ts` 11 处 kernel import 改写为拆分后路径（实现值→`other`，规范类型→`framework`，双位置深度均成立）。
- `framework/index.ts` 重写为纯规范导出（10 个规范文件的 19 个符号）。
- 验证：模块解析 0 错；错误集仍为预存在 45 处。

### 2.4 Layer 4 — Orchestration

- `git mv framework/orchestration/agent-factory.ts → other/orchestration/`（组装根整体迁移）。
- `framework/orchestration/` 置 README：`MiniPiOptions`/`MiniPiRuntime` 与具体实现类型直接耦合，不单独保留空壳接口。
- 验证：framework-only strict tsc **0 错误**；边界扫描 B1–B7 全过（见 11.5）。

## 三、第三阶段：依赖修复清单（实际执行）

| 调整 | 数量 | 说明 |
|---|---|---|
| other 内 23 个整体迁移文件相互 import | 0 处改动 | 镜像目录使 intra-layer 相对路径（`../foundation/...`、`../kernel/tools/...`、`./xxx.ts`）天然成立 |
| 规范类型 import（other→framework） | 20 处 | 13 个实现文件 `import type { ... } from "../../framework/..."` 显式声明契约依赖；另 1 处值导入 `PROMPT_PLACEHOLDERS`（规范常量，方向合法）；无 re-export 掩盖 |
| 层内规范引用（framework→framework） | 2 处 | compaction 规范→cache-layers 规范（`CacheBreakReason`）；index.ts barrel |
| `tools/read`（bin.ts、src/read-core.ts、tests/read.test.mts） | 3 处 import + 1 注释 | `ReadCache`（type×2、值×1）路径 → `other/foundation/cache.ts` |
| `tools/write`（bin.ts、src/write-core.ts、tests/write.test.mts） | 3 处 import | 同上 |
| `myProject/tsconfig.json` | 1 处 | `include` 增加 `"other"` |
| `myProject/package.json` | 3 个 scripts | `start`/`web`/`pi-agent` → `other/access/*` |
| `framework/index.ts` | 重写 | 仅 19 个规范符号（10 个规范文件），实现导出全部移除 |
| README | 4 个 | framework/{access,foundation,kernel,orchestration}/README.md |

**未改动**：tools/** 七工具群实现与 abc/bin 规范、既有 Runtime 模块、三方依赖版本、业务行为、测试断言。

## 四、第四阶段验证结果（汇总）

| # | 验证 | 命令 | 结果 |
|---|---|---|---|
| 1 | framework 独立编译（strict） | `tsc -p tsconfig.fw.json`（framework/**） | **0 error** |
| 2 | strict 零新增证明 | 拆分前后 strict 错误集 diff | **逐条相等（45==45）** |
| 3 | 全量编译（项目原配置） | `tsc -p tsconfig.json --noEmit` | 904 vs 基线 903，唯一差异 = sandbox.ts 加固的 `node:fs` import（236f048 不含加固，预存在工作区差异，非拆分引入） |
| 4 | 边界扫描 B1–B7 | grep 静态扫描（见 11.5） | **全过** |
| 5 | 测试套件 | 逐文件直跑 harness | **412/412**（task 8 套 331 + read 47 + write 34），与基线逐数一致 |
| 6 | 入口冒烟 | `server.ts --help`、`main.ts --help` | mini-pi 帮助正常，exit 0 |
| 7 | npm scripts | `npm start/web/pi-agent -- --help` | 三者正常；`pi-agent` 完整启动（运行链路组装成功） |
| 8 | pfetch 套件 | 同上 | 6 失败 = 环境缺 `undici`，**基线复跑同样失败**（非回归，见 11.5） |

详细测试报告见 11.5；历史遗留问题见 11.4；后续 Runtime 迁移建议见 11.6。

## 五、拆分清单与历史遗留问题

见下文 11.x 章节。

## 11.1 Framework 保留清单（职责 + 原因）

| 文件 | 保留内容 | 职责 | 保留原因 |
|---|---|---|---|
| foundation/ai-logger.ts | `AiLogLevel` | 日志级别契约 | 纯枚举类型，无执行逻辑；实现（写入/脱敏）已迁出 |
| foundation/retry.ts | `RetryOptions` | 重试策略配置规范 | 纯配置接口；退避执行已迁出 |
| kernel/modes.ts | `Mode` | 交互模式契约 | 纯字符串联合类型；模式表与过滤实现已迁出 |
| kernel/mcp.ts | `McpServerConfig` | MCP 连接配置契约 | 纯配置接口；子进程连接器已迁出 |
| kernel/cache-layers.ts | `CacheBreakReason`、`TurnCacheRecord` | 缓存分层事件/记录契约 | 纯类型（记录结构）；指纹/记账实现已迁出 |
| kernel/compaction.ts | `CompactionOptions`、`ViewBreakInfo`、`CompactionController` | 压缩策略配置与回调契约 | 配置接口 + 回调签名；压缩算法已迁出 |
| kernel/prompt-template.ts | `PromptPlaceholderSpec`、`PROMPT_PLACEHOLDERS`、`PromptTemplateConfig`、`ExternalFileAttachment`、`ExternalSelectionAttachment`、`ExternalDependenciesInput` | 提示词占位符规范与输入契约 | 占位符清单是稳定规范（行为面）；模板文本/特征提取/Manager 已迁出 |
| kernel/reasonix.ts | `ReasonixMode`、`ReasonixStepRecord`、`ReasonixLoopDecision`、`ReasonixOptimizationMetrics` | 防死循环引擎的观测契约 | 纯观测记录类型；引擎算法已迁出 |
| kernel/task-checkpoint.ts | `TaskStatus`、`TaskStepRecord`、`TaskCheckpoint`、`ContinuationAnalysis` | 任务检查点数据契约 | 纯数据结构；识别与持久化实现已迁出 |
| index.ts | 上述 19 个符号 | Framework 公共规范导出面 | 仅规范导出，无实现导出 |

保留原则复核：以上全部为**已存在并被消费**的接口/类型/规范常量，无空接口、无 Factory/Manager、无预先抽象；均不含存储、算法、I/O 执行。Framework 层对 vendor 仅 1 处 `import type`（`AgentMessage`，纯类型）。

## 11.2 Other 迁移清单（原/新路径、越界原因、调用方、Runtime 归属建议）

共 30 个文件（23 个整体迁移 + 7 个规范拆分的实现侧），镜像四层目录，功能/逻辑/算法/行为零改动（仅 import 调整与文件头迁出注释）。

| # | 原路径（framework/ 下） | 新路径（other/ 下） | 越界类别 | 迁移前调用方 → 迁移后调用方 | Runtime 归属建议 |
|---|---|---|---|---|---|
| 1 | access/agent-lifecycle.ts | access/agent-lifecycle.ts | 应用入口执行（含启动时回放检查点） | framework/index.ts → other/access/*、package.json | runtime/session（生命周期执行） |
| 2 | access/api-server.ts | access/api-server.ts | HTTP API 服务 | framework/index.ts → other/access/server | runtime/gateway（HTTP 接入） |
| 3 | access/main.ts | access/main.ts | CLI 入口 | package.json `start` →（不变） | app/cli |
| 4 | access/pi-agent.ts | access/pi-agent.ts | 子进程入口 | package.json `pi-agent` →（不变） | app/cli（task 工具宿主） |
| 5 | access/server.ts | access/server.ts | Web 服务入口 | package.json `web` →（不变） | app/cli |
| 6 | foundation/ai-logger.ts | foundation/ai-logger.ts | 日志写入（文件 I/O + 脱敏执行） | agent-factory → agent-factory（不变） | runtime/logging |
| 7 | foundation/cache.ts | foundation/cache.ts | 结果缓存（内存态 + 去重执行） | agent-factory、kernel/tools/*、tools/read+write | runtime/cache |
| 8 | foundation/custom-models.ts | foundation/custom-models.ts | Provider/模型注册（配置装配 + SDK 调用） | agent-factory、api-server | runtime/provider |
| 9 | foundation/fs-utils.ts | foundation/fs-utils.ts | 文件系统工具函数（I/O 执行） | kernel/tools/*、prompt-template、modes、sandbox | runtime/fs |
| 10 | foundation/persistence.ts | foundation/persistence.ts | 会话持久化（JSONL 文件 I/O） | agent-factory、agent-lifecycle | runtime/storage |
| 11 | foundation/retry.ts | foundation/retry.ts | 重试执行（退避算法） | agent-factory | runtime/retry（策略归 provider 侧） |
| 12 | foundation/stats.ts | foundation/stats.ts | 用量统计（记账 + 日志写入） | agent-factory | runtime/telemetry |
| 13 | foundation/trust.ts | foundation/trust.ts | 信任存储（目录授权持久化） | agent-factory、tool-runner | runtime/security |
| 14 | kernel/sandbox.ts | kernel/sandbox.ts | 沙箱拦截（路径校验执行） | agent-factory、index.ts | runtime/security |
| 15 | kernel/tool-runner.ts | kernel/tool-runner.ts | 工具执行包装（trust 校验 + 执行） | agent-factory、index.ts | runtime/tools |
| 16–22 | kernel/tools/{index,read,write,edit,bash,ls,grep}.ts | kernel/tools/* | 七工具实现（与根 tools/ 七工具群身份重叠，见 11.4） | agent-factory | 与根 tools/ 群合并归 runtime/tools |
| 23 | orchestration/agent-factory.ts | orchestration/agent-factory.ts | 组装根（Agent 创建、Provider/MCP/压缩/检查点装配执行） | framework/index.ts、外部调用方 → other/access/* | app/composition（组装根偏应用层） |
| 24 | kernel/mcp.ts（实现部分） | kernel/mcp.ts | MCP 子进程连接（JSON-RPC 执行） | agent-factory | runtime/mcp |
| 25 | kernel/modes.ts（实现部分） | kernel/modes.ts | 模式表与工具过滤（行为执行） | agent-factory、api-server | runtime/session |
| 26 | kernel/cache-layers.ts（实现部分） | kernel/cache-layers.ts | 前缀指纹/记账算法 | agent-factory、reasonix | runtime/cache |
| 27 | kernel/compaction.ts（实现部分） | kernel/compaction.ts | token 估算/裁剪/摘要算法 | agent-factory、reasonix、prompt-template | runtime/compaction |
| 28 | kernel/prompt-template.ts（实现部分） | kernel/prompt-template.ts | 模板装配与特征提取（含文件 I/O） | agent-factory | runtime/prompt |
| 29 | kernel/reasonix.ts（实现部分） | kernel/reasonix.ts | 防死循环引擎（算法执行） | agent-factory、api-server、agent-lifecycle | runtime/guard |
| 30 | kernel/task-checkpoint.ts（实现部分） | kernel/task-checkpoint.ts | 检查点持久化与续作识别（算法 + 文件 I/O） | agent-factory、agent-lifecycle、api-server | runtime/session |

## 11.3 拆分清单（留/迁内容 + 原因 + 兼容影响）

| 文件 | framework 留 | other 迁 | 原因 | 兼容影响 |
|---|---|---|---|---|
| foundation/ai-logger.ts | `AiLogLevel` | 其余全部 | 级别契约是行为面；写入是执行 | 无：`framework/index.ts` 新 barrel 仍导出 `AiLogLevel`；`AiExecutionLogger`/`redactText`/`sanitizeLogValue` 改经 `other` 路径（原 barrel 导出者仅 framework/index.ts 自身，无外部消费者——审计 §1.5 已核实） |
| foundation/retry.ts | `RetryOptions` | 其余全部 | 策略配置是规范；退避执行是算法 | 同上（barrel 仍导出 `RetryOptions`；`isRetryableError`/`withRetry` 移至 other） |
| kernel/mcp.ts | `McpServerConfig` | 其余全部 | 配置契约 vs 子进程执行 | `McpClient`/`connectMcpServers` 消费方仅 agent-factory 与 barrel，同步调整 |
| kernel/modes.ts | `Mode` | 其余全部 | 模式名是契约；过滤是行为 | 同上 |
| kernel/cache-layers.ts | `CacheBreakReason`、`TurnCacheRecord` | 其余全部 | 事件/记录结构是契约；记账是算法 | `TurnCacheRecord` 被 stats.ts 消费（type-only，改指 framework 规范源） |
| kernel/compaction.ts | `CompactionOptions`、`ViewBreakInfo`、`CompactionController` | 其余全部 | 配置与回调签名是规范；算法是执行 | `createCompactionTransform`/`estimate*` 消费方仅 agent-factory/reasonix/prompt-template |
| kernel/prompt-template.ts | 占位符规范 + 4 契约接口 | 其余全部 | 占位符清单与输入结构是行为面；装配是执行 | `PromptTemplateManager`/`DEFAULT_PROMPT_TEMPLATE` 消费方仅 agent-factory/barrel；规范常量 `PROMPT_PLACEHOLDERS` 由 other 实现经显式 import 引用（合法方向） |
| kernel/reasonix.ts | 4 观测类型 | 其余全部 | 观测记录是契约；引擎是算法 | `ReasonixEngine`/`sortAgentTools` 消费方 agent-factory/api-server/agent-lifecycle 同步调整 |
| kernel/task-checkpoint.ts | 4 数据契约 | 其余全部 | 数据结构是契约；识别与持久化是执行 | `TaskCheckpointStore`/`isContinuationInstruction` 消费方 agent-factory/lifecycle/api-server 同步调整 |

**导出面兼容性**：framework/index.ts 从 55 行实现混合导出收口为 26 行纯规范导出；被移除的实现符号在审计 §1.5 核实过全部消费者（均在本仓库内并已同步改 import），无仓库外 API 依赖。

## 11.4 历史遗留问题（只记录，不处理）

1. **双重工具群身份**：`framework/kernel/tools/*`（agent-factory 内建工具）与仓库根 `tools/` 七工具群（bin/src/tests 三段式）名称重叠（read/write/edit/bash/ls/grep）。两者实现不同、独立演化，属历史并行设计；本次按规格仅镜像迁移、不合并（合并属行为变更）。
2. **无消费方的导出**：`redactText`/`sanitizeLogValue`（other/foundation/ai-logger.ts）在框架外无消费者（审计 §1.6 grep 核实），随实现保留。
3. **原 framework/index.ts 夹带实现导出**：`export *` 式 barrel 曾同时导出 27 个实现符号，属历史设计问题；本次收口为纯规范导出解决。
4. **agent-factory 内 demo 设施**：`fauxProvider`/`fauxAssistantMessage`/`fauxText`/`fauxToolCall` 假模型设施与生产装配同文件（demo 模式），属历史共存设计，未拆分。
5. **pfetch 测试环境依赖**：`tools/pfetch/tests/*` 依赖 `undici` 包，本沙箱未安装导致 6 套失败；基线同样失败，为环境遗留，非本次引入。
6. **sandbox.ts 未提交加固**：`realpath` 加固为工作区未提交改动（236f048 不含），本次随迁移原样保留，其 1 条 `node:fs` import 是全量 tsc 904 vs 903 的唯一差异来源。
7. **循环依赖**：未发现（framework 内部仅 compaction 规范→cache-layers 规范单向引用；other→framework 全为 type-only + 1 规范常量；无 any 环）。

## 11.5 测试报告

**命令与结果**

| 套件 | 命令 | 范围 | 结果 |
|---|---|---|---|
| task 工具群 8 套 | `tsx tools/task/tests/{control,integration,interact,isolation,orchestrate,persist,stability,state}.test.mts`（逐文件直跑 harness） | task 20 子工具域 | **331/331** |
| read 套件 | `tsx tools/read/tests/read.test.mts` | read 工具 + ReadCache 集成 | **47/47** |
| write 套件 | `tsx tools/write/tests/write.test.mts` | write 工具 | **34/34** |
| 合计 | — | — | **412/412，与拆分前基线（basetree 236f048 复跑）逐数一致** |
| 其余套件 | `tsx --test tools/{glob,grep,ls,listf}/tests/*.test.mts` | glob/grep/ls/listf | 文件级全过 |
| pfetch 套件 | `tsx --test tools/pfetch/tests/*.test.mts` | pfetch 七套 | 6 失败（browser/extract/integration/network/proxy/search） |
| pfetch 基线复跑 | basetree 同命令 | 同上 | **同样 6 失败** → 环境缺 `undici`，非回归 |
| framework 独立编译 | `tsc -p tsconfig.fw.json`（strict，framework/**） | 10 规范文件 | **0 error** |
| 全量编译 | `tsc -p tsconfig.json --noEmit` | framework+other+tools+shares | 904 errors；基线（236f048）903；唯一新增 = sandbox 加固 `node:fs`（预存在工作区差异）；`Cannot find module` 为 0 |
| strict 零新增 | 拆分前后 strict 错误集 diff（框架范围） | — | 45 == 45 逐条相等 |
| 边界 B1 | framework 内 other/runtime 引用 | grep | 0 |
| 边界 B2 | framework 内 vendor 值导入 | grep | 0（仅 1 处 import type） |
| 边界 B3 | 动态 `import()` | grep framework+other | 0 |
| 边界 B4 | `@ts-ignore`/`@ts-expect-error`/`as any` | grep framework | 0 |
| 边界 B5 | framework import 方向清单 | grep | 仅 2 条：vendor 纯类型 ×1 + 层内规范 ×1 |
| 边界 B6 | `require()` | grep framework+other | 0 |
| 边界 B7 | globalThis 单例写入 | grep framework+other | 0 |
| 入口冒烟 | `tsx other/access/server.ts --help`、`main.ts --help` | 接入层 | mini-pi 帮助正常 |
| scripts 冒烟 | `npm start/web/pi-agent -- --help`（tsx PATH 注入） | package.json 三 scripts | 全过；`pi-agent` 完整启动输出 ready |

**未执行项与原因**

- 极端场景 19 项：仓库中不存在独立的"极端场景"测试文件（task 套件内已含 timeout/isolation/stability/cancellation 等极端域，随 331 项一并执行）；未新建测试（禁借机加测试）。
- pfetch 6 套：`undici` 不在沙箱可安装清单内（npm 网络受限），基线与拆分后行为一致，不构成风险差异。
- `npm run pi-agent` 长驻会话联调：仅做启动冒烟（ready 输出），不做模型真实调用（无 API key，属环境限制，非行为验证缺口——demo 模式链路由 task/read/write 套件覆盖）。

**风险声明**

- 全量 tsc 的 904 条错误为仓库基线状态（vendor 源码展开 + 既有测试文件 strict 噪音），非本次引入；拆分相关目录（framework/other）在项目配置下无新增错误。
- `framework/index.ts` 导出面收口会破坏任何**仓库外**对实现符号（如 `ReasonixEngine`、`SessionStore`）经 framework barrel 的引用；本仓库内已全部同步（审计 §1.5 消费方清单），仓库外无已知消费者。

## 11.6 后续 Runtime 迁移建议（基于真实代码）

按"存在才抽象、由被依赖最多者先走"原则，建议顺序（依赖编号见 11.2 表）：

1. **runtime/security**（#13 trust、#14 sandbox）：被 tool-runner/agent-factory 依赖，边界清晰、无状态交叉，最易先行。
2. **runtime/fs + runtime/storage**（#9 fs-utils、#10 persistence、#30 task-checkpoint 持久化部分）：文件 I/O 聚类；task-checkpoint 迁移时建议连同 11.2#30 的识别函数整体走，避免契约/实现再次分离到两树。
3. **runtime/cache + runtime/compaction**（#7 cache、#26 cache-layers、#27 compaction）：三者有内部耦合（stats→cache-layers、reasonix→compaction+cache-layers），应成组迁移并保持相对路径。
4. **runtime/mcp + runtime/provider**（#24 mcp、#8 custom-models、#11 retry）：连接器与供应商装配聚类。
5. **runtime/session + runtime/guard + runtime/telemetry**（#1/#25 lifecycle+modes、#29 reasonix、#12 stats、#6 ai-logger）。
6. **app/composition + app/cli**（#23 agent-factory、#3/#4/#5 入口、#2/#15/#16–22 API 服务与工具执行）：组装根与入口属应用层，最后收口。

**迁移时注意事项**（基于本次拆分的实际经验）：

- `other/` 是临时隔离区：Runtime 建设时应整体挪走对应文件（含文件头迁出注释一并更新），不要在 framework 侧再留镜像 README 之外的残留。
- 迁移前必须先建目标目录的真实消费者，再移动文件（本次 Layer-2 教训：路径深度在多级目录下易错，`git mv` + 编译验证逐层做）。
- `tools/read`/`tools/write` 的测试与 src 都引用 ReadCache（共 6 处 import + 1 处注释），runtime/cache 迁移时需同步第 7 次（本次第 3 次）调整。
- runtime/ 内**不要**复制 framework 规范文件的类型定义；一律 `import type ... from "../framework/..."`，保持单一事实源。
