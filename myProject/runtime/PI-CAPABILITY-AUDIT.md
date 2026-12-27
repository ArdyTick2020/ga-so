# Pi Agent Core 能力对照审计（propmt-10）

> 参照系：`agent/vendor`（pi-agent-core = agent.ts / agent-loop.ts / types.ts / proxy.ts /
> stream-fn.ts，共 2603 行）+ pi-ai 工具相关类型。对照对象：framework2 四层、runtime、
> tools。全部结论以真实源码与调用链为准（agent-loop.ts 725–990 逐行核对 + 工具全量
> 字段扫描），未以名称推断。
>
> 本轮裁决执行情况：情况 A（架构缺失）只汇报不修改；情况 B（架构已具备、Runtime 未实现）
> 直接实现并全量回归。**framework2 / tools / shares 本轮零改动。**

## A. 架构缺失项（只汇报，未做任何修改，等待设计决策）

以下能力 Pi Agent Core 已具备，当前 framework2 四层架构无法承载——缺失的不是实现，
而是协议/职责层本身。实施工作在分析阶段即停止。

| # | 缺失能力 | Pi 的实现 | 缺哪一层/职责 | 为什么现有架构无法承载 | 影响范围 |
| --- | --- | --- | --- | --- | --- |
| A1 | **工具执行进度流**（`AgentToolUpdateCallback` 第 4 参 → `tool_execution_update` 事件；acceptingUpdates 防迟到回调） | execute() 第 4 参 onUpdate 回调；agent-loop 转发为事件流 | kernel 层无工具执行事件契约（fw2 事件体系只有模型侧 ModelStreamEvent） | fw2 Tool Protocol 只定义「定义/调用/结果」三件事，无「执行中」语义；结果只有终态 ToolResult | 当前 26 工具 0 使用（全量扫描确认）；长任务反馈类工具接入时需要 |
| A2 | **批次编排**（per-tool `executionMode` 串/并 + `terminate` 批早停：全部结果 terminate 才停） | `executeToolCalls` → Sequential/Parallel 分派；`shouldTerminateToolBatch` | orchestration 层（fw2 规格明确「未来职责」，propmt-7 仅 README） | 调度/终止是跨调用的编排事实，单次 ToolCall/ToolResult 无法表达；fw2 ToolResult 无 terminate 字段 | 无 Agent Loop 是规格明列排除项；编排层实现时需定义 |
| A3 | **调用钩子**（`beforeToolCall` 可 block/terminate；`afterToolCall` 可覆盖 content/details/usage/isError；`runToolCall` 供工具调工具复用同一钩子链） | AgentLoopConfig hooks + finalizeExecutedToolCall 覆盖逻辑 | access/orchestration 层（治理契约） | fw2 无钩子位；executeToolCall 是无钩子的直调边界 | 权限审批类治理（task_approval 等工具的宿主侧意义）当前无协议接入点 |
| A4 | **恢复策略**（`AgentTool.replay: "never"\|"safe"`——durable intent 已存在但结果未知的效果恢复） | AgentTool 可选字段；编排层消费 | orchestration 层 | fw2 ToolDefinition 无 replay 字段；恢复系统在规格禁建清单 | task 工具的 recovery 是工具内实现，与此无关；编排层实现时需决策 |
| A5 | **会话内 UI 附载**（vendor 消息含 details/usage/nestedCalls/timestamp/durationMs） | vendor ToolResultMessage 全量承载 | fw2 消息协议设计为「模型最小事实」（propmt-7 决策），无宿主附载通道 | 宿主从历史会话还原工具明细无通道；执行层 ToolResult.providerExtra 仅执行时瞬时可得 | 是否缺失取决于未来 UI/持久化需求；需决策「明细跟随会话 vs 执行层即时取」 |
| A6 | **Agent 编排全集**（AgentState/steer/followUp/queueMode/transformContext/工具声明广播/abort 生命周期） | agent.ts Agent 类 + PendingMessageQueue + runWithLifecycle | orchestration 层全部未实现 | propmt-7 只建契约与 README；规格排除 Agent Loop | 不影响本轮工具接入；编排层立项时逐项对照 |
| A7 | **模型调用重试**（RetryPolicy/maxRetryDelayMs） | Agent 选项 + pi-ai 传输层 | 规格明列排除「重试系统」 | runtime/model 失败直接映射 failed 响应/事件 | 失败语义已具备（ModelError 8 类），重试策略待规格解禁 |
| A8 | **argumentsError 协议表达**（模型发非 JSON args → `arguments:{}` + 强制校验失败） | pi-ai ToolCall.argumentsError；validateToolArguments 优先检查 | fw2 ToolCall 无该字段 | wire 适配器已用 providerExtra 注记 + Schema required 兜底承载主路径；协议字段缺失仅剩边缘差：全可选参数的工具会以 `{}` 执行而非校验失败（当前 26 工具均有必填参数，不触发） | 若未来出现全可选参数工具，需决策：fw2 加 argumentsError 或适配器层注入合成错误 |

**因架构缺失而停止的工作**：A1–A8 全部未写任何代码；工具进度流、钩子、批次编排、
恢复策略、会话附载、编排生命周期、重试、argumentsError 字段均未设计原型。

## B. Runtime 已完成项（架构已具备 → 直接实现）

判定依据：fw2 协议已有承载字段，缺的只是 runtime 映射/校验——不触碰 fw2。

| # | Pi 能力 | 原本缺什么 | 本轮实现 | 承载字段（fw2 已有） |
| --- | --- | --- | --- | --- |
| B1 | `AgentTool.outputSchema`（成功结果结构化输出 Schema） | ToolEntrypoint 无该字段，definitions() 静默丢弃 | ToolEntrypoint 增可选 `outputSchema`；definitions() 透传到 `ToolDefinition.outputSchema` | `ToolDefinition.outputSchema?: JsonSchema` |
| B2 | isError 结果的 details 保留（vendor：「details and structuredContent are kept for the UI」） | isError 自声明路径丢弃 details | 失败结果经 `ToolResultFailure.providerExtra` 保全 details（structuredContent 仍不进失败结果——fw2/MCP 更严规则胜出，文档化） | `ToolResultFailure.providerExtra` |
| B3 | 装配期 fail-fast（vendor 惯例：schema 在使用前编译） | 注册期只查 name/execute 存在性；坏 Schema/坏工具名延迟到首次调用才暴露 | register() 三重前置校验：① 工具名符合 fw2 ToolName 文档化规范（首字符 [A-Za-z_]，其余 [A-Za-z0-9._-]，1–64）② 参数 Schema pi-schema 试编译（TOOL_SCHEMA_INVALID 提前到装配期）③ 重复注册（既有） | ToolName 规范 = fw2 kernel/tool-protocol.ts 注释级约束；pi-schema 既有管线 |
| B4 | `AgentToolCallOutcome.durationMs`（执行耗时，工具未运行时缺省） | executeToolCall 无计时 | performance.now() 计时，全部执行路径写入 `providerExtra.durationMs`；参数校验失败不计时（工具未运行，与 vendor 语义一致） | `ToolResult.providerExtra` |

**旧接口替换**：无公共接口被替换/删除——`failureResult` 为内部函数扩展可选参数；
`ToolEntrypoint` 增可选字段（26 个既有工具产物天然满足，无需改动）；`register()` 校验增强
为纯新增前置（全部既有合法注册通过）。

**工具接入调整**：零调整——`agent-tools.ts` 装配代码一字未改，26 个工具经 bin.ts 的接入
路径、参数语义、默认行为全部保持。

**修改文件与调用链**
- `runtime/protocol/tools.ts`：ToolEntrypoint.outputSchema（B1）/ register 校验（B3）/
  failureResult providerExtra（B2）/ executeToolCall 计时与失败保全（B2+B4）。
- `runtime/tests/tools/protocol.test.ts`：+5 用例（20/20）。
- `runtime/PI-CAPABILITY-AUDIT.md`：本报告。

## C. 测试与交付结果

**新增/调整能力的独立测试（protocol.test.ts，20/20）**
- 注册期 fail-fast：4 类坏工具名（数字开头/含空格/中文/超 64）→ TOOL_INVALID_ENTRYPOINT；
  合法边界（点号/连字符/下划线/64 字符）通过；`parameters: 42` 注册即抛 TOOL_SCHEMA_INVALID。
- outputSchema：声明 → definitions 携带；未声明 → 无字段（不虚构）。
- 失败 details 保全：isError 自声明 + details → `providerExtra.details` 原值保留；
  `"structured" in result === false`（fw2/MCP 规则）。
- durationMs：sleep 25ms 工具 → ≥20ms 数值；throw 路径同样记录；校验失败路径
  providerExtra 缺省（工具未运行）。

**全部工具注册/调用/校验/结果/异常回归（既有 69 例 + propmt-8 套件）**
- runtime/tests/tools：fs-tools 24/24、pfetch 6（4 pass + 2 显式 skip）、task-tools 24/24。
- runtime propmt-8 套件：model 13/13、protocol 17/17、configuration 16/16、integration skip。
- framework2 契约回归：44/44（本轮 fw2 零改动确认）。
- shares：7/7。

**真实入口调用（§三.4）**：全部用例经 `executeToolCall → ToolRegistry → tools/*/bin.ts
工厂产物 → 内部实现`，无绕过 bin.ts 的路径；跨模块链路（definitions → ModelRequest.tools →
openai/anthropic wire 适配 → ToolResult → ToolResultMessage → 两方言 tool 消息关联）有专测。

**编译/类型检查/构建**
- strict 探针（tsconfig.probe.json，strict:true）：runtime/shares/framework2 **0 错误**；
  tools/ 13 处既有基线错误（本轮 tools 零修改，未恶化）。
- 全仓回归（34 测试文件）：**220 tests，213 pass / 4 fail / 3 skip**。4 fail 全部为
  pfetch 既有套件的 e2b 沙箱限制（本地回环代理/渲染，propmt-8 时期已存在，与本轮
  零导入交集）；3 skip 为无外网出口/凭证的真实联网用例（显式说明原因）。
- 依赖残留检查：failureResult/ToolEntrypoint/register 全部调用点核对，无旧签名残留；
  agent-tools.ts 未改即通过（结构化相容生效）。

**Agent 整体运行流程**：编排层未实现（A6，规格排除）。本轮验证到的最完整链路为：
模型调用（runtime/model FauxTransport）→ 协议适配（两方言）→ 工具定义下发 →
工具执行（bin.ts）→ ToolResult → 消息回传 → wire 侧 callId 关联——各段均有测试；
Agent Loop 本身属情况 A，待架构决策。

**未通过项**：仅 pfetch 4 例环境性失败（既有，非本轮回归）。**未解决问题**：A1–A8
等待设计决策；pfetch 环境限制待有真实网络环境复验。
