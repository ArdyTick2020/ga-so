# propmt-10 交付报告 —— Research-Driven Gap Remediation（A1–A8）

研究驱动的差距补齐：行业研究（§A）→ 逐项定级（§B）→ 设计与层级证明（§C）→ 实现（§D）→ 测试（§E）。
前置输入：`runtime/PI-CAPABILITY-AUDIT.md`（propmt-10 审计轮，PR #17）。本轮新增全部代码位于
`framework2/`（契约）与 `runtime/`（实现）；26 个工具的 `tools/` 代码零改动（strict 基线逐字节一致）。

---

## A. 行业研究（真实源码/生命周期级，非文档名对照）

### A.1 Pi agent-core（本仓 vendor，审计轮已逐行核对）
- **批次**：单助手消息内多 ToolCall 按 `executionMode`（缺省 parallel）调度；批终止 =
  `shouldTerminateToolBatch` 的 **every 聚合**（全部已定案结果 `terminate === true` 才终止）；
  单调用失败是**结果**不是异常；任何调用不留空（取消/未执行以错误结果占位，#9986）。
- **工具事件**：`execute` 第 4 参 `onUpdate: AgentToolUpdateCallback`（部分结果形态，
  types.ts:462-465「scoped to the current execute() invocation; calls after settlement 必须丢弃」
  ——agent-loop 以 acceptingUpdates 门实现迟到防泼）。
- **钩子**：`beforeToolCall`（block → 不执行）/ `afterToolCall`（浅替换结果字段）；校验失败、
  中止占位等 immediate outcome **不进入 after**。
- **重试**：pi-ai `types.ts:210` 仅 `maxRetries?: number`（请求级）；传输层
  `utils/provider-retry.ts`：408/409/429/5xx + `x-should-retry` 头可重试；4xx 编程错误不重试；
  `maxRetryDelayMs` 封顶；abort signal 停止重试循环。
- **replay**：`AgentTool.replay?: "never" | "safe"`（types.ts:502「durable intent exists but
  outcome is unknown」）。

### A.2 OpenAI Agents SDK（openai.github.io/openai-agents-js，guides 源码级）
- **护栏**（对照 A3）：tool guardrails 在执行前（input）/执行后（output）运行；行为三值
  allow / rejectContent（附消息）/ throwException；RunHooks（全程）与 AgentHooks（单 agent）
  两作用域，`on_tool_start/end` 按 tool_call_id 关联；嵌套 `agent.asTool` 审批冒泡外层 run。
- **批次**：Runner 内部管理批内调用，**无独立可配置批次策略**——批调度不是协议事实。

### A.3 LangGraph（docs.langchain.com fault-tolerance + RetryPolicy API + deepwiki error-handling）
- **重试**（对照 A7）：`RetryPolicy{maxAttempts=3, initialInterval=500ms, backoffFactor=2,
  maxInterval=128s, jitter, retryOn 谓词}`；**opt-in**（无 policy 不重试）；缺省 retryOn 重试
  408/5xx/超时、排除 4xx；**控制流（GraphInterrupt/Command）永不重试**且绕过 errorHandler；
  abort signal 停止循环；重试前清空 partial writes（at-least-once，幂等性由应用保证）。
- **恢复**（对照 A4）：interrupt 需 checkpointer；恢复时节点**从头重跑**——副作用安全依赖
  工具幂等声明/应用层保证，不依赖协议字段。

### A.4 Microsoft Agent Framework（learn.microsoft.com workflows/orchestrations/tools）
- **审批**（对照 A3）：`ApprovalRequiredAIFunction` 包装工具 → 工作流暂停发
  RequestInfoEvent → `SendResponseAsync` 恢复；检查点保存 pending requests、恢复时重发；
  AG-UI 须清理历史保持 tool_calls 配对——**暂停-恢复是编排层机制**，审批拦截本身是
  访问边界行为。
- **批次**：编排级 executor，无协议级批次词汇。

**研究结论**：批次终止聚合、审批/护栏生命周期、重试策略形状在三家均存在稳定语义；但
「批次如何调度」「重试如何执行」都是**执行层职责**，协议只保留**声明与词汇**。

---

## B. 差距定级（A1–A8 → Category 1–4）

| # | 差距 | 定级 | 依据（证据→类别规则） |
|---|------|------|----------------------|
| A1 | 工具执行进度事件 | **Cat3**（架构契约缺失→最小新增） | fw2 Tool Protocol 无任何执行期观察词汇；vendor onUpdate/acceptingUpdates + MCP progress notification 是稳定行业语义；最小契约 = 瞬态更新类型，不扩 Message Protocol（会话保持模型最小事实） |
| A2 | 批次编排 | **Cat3 + runtime 实现** | fw2 无批次词汇；行业（Pi/OpenAI/LangGraph）证明批调度属执行环境职责、终止聚合属可契约化规则；契约=类型（orchestration），实现=runtime 执行器（不含 Agent Loop） |
| A3 | 执行钩子（护栏/审批） | **Cat3**（契约）+ runtime 承载 | Access 层职责在本仓是治理边界；OpenAI 护栏三值行为 + Pi before/after 生命周期是稳定语义；本仓 task_ask/approval 已是宿主受信通道，故取**同步拦截最小形态**，暂停-恢复不做（避免平行机制） |
| A4 | replay 恢复 | **Cat3**（声明契约）+ Cat4（消费方） | 声明词汇（never/safe）是工具对恢复编排的承诺，属 ToolDefinition；恢复编排本身（checkpointer/重放执行）规格禁 Agent Loop，且 LangGraph 证明恢复=编排职责——只补声明通道，行为保持 |
| A5 | 会话历史明细 | **Cat4**（有意不同，保持） | fw2 消息=模型最小事实是既定设计（审计轮已证）：宿主明细经 providerExtra/工具 details 承载，与 vendor ToolResultMessage 的 details/usage/nestedCalls 字段差异是**有意的最小化**，不复制 vendor 字段面 |
| A6 | Agent 编排全集 | **Cat4**（规格禁 Agent Loop）+ A2 局部 Cat3 | 完整编排（多 agent/循环/恢复）依赖 Agent Loop——规格明令禁止引入第二 Agent Loop；唯一可落地的非 Loop 子集 = 批次编排（见 A2） |
| A7 | 模型请求重试 | **Cat3**（策略契约）+ **runtime 传输实现**（规格 §A7 提问的回答：**重试是 Runtime 传输职责**） | pi-ai 先例（请求级 maxRetries）+ LangGraph RetryPolicy 形状 → 策略词汇挂请求（kernel）；执行归 runtime/model 传输层（opt-in、瞬时故障分类、流式仅连接阶段） |
| A8 | argumentsError | **Cat1**（已具备，零改动） | 畸形参数路径已存在：JSON 不可解析/校验失败 → `ToolResultFailure(invalid_arguments)` + 逐字段 path + 「收到参数」回显（protocol.test.ts:201 已测）；wire 层畸形 arguments 经 providerExtra 承载——fw2 规则（failure MUST NOT 含 structured）比 vendor ToolCall.argumentsError 更严，**不扩协议** |

---

## C. 我们的设计（每项新增含层级证明）

### C.1 kernel/tool-protocol.ts —— A1 + A4
- `ToolExecutionUpdate { callId, seq, content?, progress?, providerExtra? }`：**瞬态观察**
  类型。层级证明：callId 复用 ToolCallId 标识空间（§8.3 关联规则的事实）、content 与
  ToolResultContent 同构——是 Tool Protocol 既有词汇的最小组合，属 Kernel；不进 Message
  Protocol 的边界写在契约注释里。
- `ToolDefinition.replay?: "never" | "safe"`：缺省未声明=保守（视为 never）。层级证明：
  工具对自身副作用的声明，与 inputSchema/outputSchema 同类的**定义词汇**，消费方是
  未来恢复/编排层——Kernel 持有声明，不放行为。

### C.2 orchestration/tool-batch.ts —— A2（纯类型契约）
- `ToolBatchMode / ToolBatchPolicy / ToolBatchOutcome`：批次执行方式、并发上限、终止谓词、
  全总性结果（results 与请求一一对应 + cancelledCallIds）。
- 层级证明：跨调用协调 = Orchestration「coordinating execution / cross-component behavior」；
  单次调用事实全部引用 Kernel 类型（不重复定义）；依赖方向 = orchestration → kernel only
  （layer-contracts.test.ts 断言）。终止聚合规则（every）固定在契约注释，防止实现分叉。

### C.3 access/tool-gate.ts —— A3（契约）
- `ToolCallGateDecision { action: allow|block, reason? }` + `ToolExecutionHooks
  { beforeToolCall?, afterToolCall? }`：生命周期（校验后、执行前；实际执行后的定案才进
  after；钩子异常降级语义）写入契约。
- 层级证明：准入拦截=「controlled external interaction and access-related boundaries」；
  与批次正交（gate 决定能不能过、batch 决定怎么跑）；依赖方向 = access → kernel only。
- 有意不做：暂停-恢复审批（MS Agent Framework 式 RequestInfoEvent 通道）——本仓已有
  task ask/approval 受信通道，再做一套即平行机制（§7 禁）。

### C.4 kernel/model-protocol.ts —— A7（契约）
- `ModelRetryPolicy { maxAttempts?, initialDelayMs?, backoffFactor?, maxDelayMs?, jitter?,
  retryOn?(ModelError) }` + `ModelRequest.retry?`。
- 层级证明：与 generation/toolChoice 同类的**请求级执行词汇**（vendor 先例：pi-ai 把
  maxRetries 放请求选项）；语义是传输职责、契约只声明形状。与既有 task/plan retry（宿主
  工作流机制）显式区分（注释声明），不重复既有机制。

---

## D. 实现（架构新增 vs runtime-only 区分）

### D.1 架构新增（fw2 契约层）
| 文件 | 内容 |
|------|------|
| `framework2/kernel/tool-protocol.ts` | +ToolExecutionUpdate；ToolDefinition+replay |
| `framework2/kernel/model-protocol.ts` | +ModelRetryPolicy；ModelRequest+retry |
| `framework2/orchestration/tool-batch.ts` | 新目录新文件（批次编排契约，纯类型） |
| `framework2/access/tool-gate.ts` | 新目录新文件（门禁钩子契约，纯类型） |
| `framework2/index.ts` | 导出上述全部新词汇 |

注：orchestration/ 与 access/ 目录此前不存在（各有一张 README 占位）；本轮按 §5 层级论证
落位，目录内只有可证明归属的契约文件，无空占位。

### D.2 runtime 实现（runtime-only）
| 文件 | 内容 |
|------|------|
| `runtime/protocol/tools.ts` | executeToolCall 扩展：before 门禁（block→不执行不计时；钩子异常=阻止）、after 浅替换（仅实际执行过的定案；钩子异常保留原结果）、onUpdate 盖戳通道（seq 单调、空载荷过滤、终态后迟到丢弃）、ToolEntrypoint+replay/第 4 参 onUpdate、protocolErrorPlaceholder 导出；definitions()+replay 透传 |
| `runtime/protocol/tool-batch.ts` | runToolBatch：sequential/parallel(+maxConcurrency worker pool)、协议拒绝占位（全总性 #9986）、预中止占位+cancelledCallIds、every 终止聚合（缺省谓词=providerExtra.terminate 约定）、hooks/onUpdate 透传 |
| `runtime/protocol/index.ts` | 导出 runToolBatch/protocolErrorPlaceholder/ToolUpdateEmit |
| `runtime/model/call.ts` | A7 传输执行：resolveRetry（opt-in；缺省 1 次）、缺省分类（rate_limit/provider_error/network 可重试；invalid_request 仅 408/409；authentication/quota/aborted 永不）、指数退避+封顶+jitter、call() 全程重试（无部分结果）、stream() 仅连接阶段（首事件后不重试——重复发送风险） |

### D.3 工具（tools/）——零改动
26 个工具经 bin.ts 产物自动获得新能力（门禁/更新通道为注册执行行为，无需工具改码；
`replay`/更新发射为可选通道，缺省行为不变）。strict 基线 13 处既有错误逐字节一致（diff 为空）。

---

## E. 测试交付

### E.1 新增套件（本轮 +37 项）
| 套件 | 项数 | 覆盖 |
|------|------|------|
| `framework2/tests/layer-contracts.test.ts` | 8 | A1/A2/A3/A4/A7 类型面可构造性；依赖方向（access/orchestration→kernel only、互不依赖、kernel 不反向、fw2 不依赖 runtime、index 导出面） |
| `runtime/tests/tools/tool-hooks-updates.test.ts` | 12 | A3：allow/block/异常降级/浅替换/生命周期（校验失败与门禁阻止不进 after）/definition 注入；A1：盖戳顺序转发、空载荷过滤、迟到丢弃、无观察者缺省、抛错路径更新、A4 replay 透传 |
| `runtime/tests/tools/tool-batch.test.ts` | 9 | A2：sequential 顺序、parallel 并发重叠、maxConcurrency=1 退化、every 终止聚合（全真/混合/单例/空批）、缺省谓词约定、预中止占位、协议拒绝全总性、单点失败不传染、钩子/更新透传 |
| `runtime/tests/model-retry.test.ts` | 11 | A7：opt-in、缺省分类矩阵（429/503/500/401/402/400/408/409 + aborted/network）、maxAttempts 上限、请求体逐次一致、退避指数+封顶、jitter、自定义 retryOn、流式连接阶段重试/穷尽/流中不重试 |

### E.2 全量回归
- **213 项 = 210 pass / 0 fail / 3 skip**（`tsx --test framework2/tests/*.test.ts
  runtime/tests/*.test.ts runtime/tests/tools/*.test.ts shares/tests/*.test.ts`）。
- 3 skip 全部为**既有环境限制**（非本轮引入、禁静默跳过之如实披露）：pfetch 沙箱网络注入
  ×2（需 PFETCH_TEST_UNDICI/PFETCH_TEST_DEPS）、model.integration 凭证 ×1。
- 与上轮基线（220=213/4/3）差异说明：pfetch 的 4 项网络失败在本重建沙箱表现为测试早跳过
  （环境限制同一根因的两种呈现；pfetch.test.ts 自 d18b515 未改动，可 diff 验证）；上轮计数
  含子测试展开差异。本轮**零失败、零新增失败**。
- strict 探针：`framework2/ + runtime/ + shares/ = 0` 错误；`tools/ = 13` 处既有错误，与
  本轮改动前**逐字节一致**（stash 对照 diff 为空）。

### E.3 失败四分类结论
- 本轮引入：0；
- 既有：tools/ strict 13 处（上轮已审计的既有零改动基线）；
- 环境限制：3 skip（同上）；
- 未解决：0。

---

## §7 十条最小修复对照
1. 只修确认缺失——A1/A2/A3/A4/A7 五项均有 vendor+行业双证据，A5/A6/A8 定级不动。
2. 复用既有契约——Update 内容复用 ToolResultContent、callId 复用 ToolCallId、门禁错误复用
   ToolErrorCode/failureResult、重试分类复用 ModelError 8 类。
3. 禁投机抽象——RetryPolicy 只挂请求；无 RetryPolicy 接口复制 vendor；无 batch 执行器
   上移 fw2（fw2 只有类型）。
4. 禁平行机制——审批不做暂停-恢复第二通道（task ask/approval 保留）；重试与 task/plan
   retry 显式区分。
5. 禁空目录——orchestration/access 各落一个可证明归属的契约文件。
6. 不改无关模块——tools/ 26 工具零改动；fw2 既有 44 项测试全绿。
7. 保留工具行为——执行边界新增全部为 opt-in（无 hooks/onUpdate/retry 时行为逐字节等价，
   既有 116 项 runtime 测试未改一行仍全绿）。
8. Bug/设计/历史约束区分——A5/A8 为设计意图（最小事实），A2/A4/A6 的编排面为规格约束
   （禁 Agent Loop），A7 为历史缺失（本次补齐）。
9. 工具测试走 bin.ts——fs-tools/pfetch/task-tools 套件全部经 bin.ts 入口（既有，未变）。
10. 层级证明入码——每个新文件的头部注释 + layer-contracts.test.ts 断言双重固定。
