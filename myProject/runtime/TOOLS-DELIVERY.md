# propmt-9 交付说明 —— 工具接入 Runtime Protocol + 协议兼容 + 全功能测试

> 对应任务书 §16 七项交付要求。范围红线：不重新开发工具、不重设计 Protocol、
> 不修改原 framework/、不实现 Agent Loop/MCP/Plugin/Skill/Task 系统。
> **本轮 tools/ 38 个既有文件零改动**（`git status tools/` 干净）。

## 16.1 实际工具清单（8 包 / 26 个 AgentTool，全部已接入）

| 工具包 | bin.ts 工厂 | 工具名 | 公开功能 | 接入 | 测试 |
| --- | --- | --- | --- | --- | --- |
| read | `createReadTool(cwd, cache?, options?)` | `read` | 行号读取、offset/limit 分页、超限截断+续读 offset、图片附件、Office 文档、AbortSignal | ✅ | ✅ 6 例 |
| write | `createWriteTool(cwd, cache?)` | `write` | 整档覆盖写入、父目录自动创建、同文件串行队列 | ✅ | ✅ 3 例 |
| grep | `createGrepTool(cwd)` | `grep` | content/files/count 三输出模式、literal/ignoreCase/wholeWord/multiline/invertMatch、include/exclude、fileType、上下文行、maxResults/maxDepth/timeout（部分结果）、ignore 文件链、RE2 线性正则 | ✅ | ✅ 8 例 |
| glob | `createGlobTool(cwd)` | `glob` | pattern/patterns（否定）、ignore、onlyFiles/Directories、absolute、dot、followSymbolicLinks、caseSensitive、unique、maxDepth/maxResults/timeout | ✅ | ✅ 3 例 |
| listf | `createListfTool(cwd)` | `listf` | 层级树、depth、showHidden、limit 预算（unlisted 折叠标记）、6 种排序、sizes/counts/dates/permissions/git 元数据、pattern 子串/正则 | ✅ | ✅ 3 例 |
| pfetch | `createPfetchTool(options?)` | `pfetch` | op=fetch（5 种 mode、maxChars 截断）/search（多引擎、域名/关键词过滤）、SSRF 防护 | ✅ | ✅ 6 例（2 例真实联网显式跳过） |
| task | `createTaskTools(options)` + `createTaskStore` | `task_definition/status/todo/log/progress/dependency/delegate/schedule/branch/retry/timeout/cancellation/idempotency/checkpoint/context/artifact/approval/observability/ask`（20 个，action 驱动，共享 TaskStore） | 任务定义/状态机/待办/日志/进度/依赖/委派/调度/分支/重试/超时/协作取消/幂等/检查点/恢复/KV 上下文/工作区工件/审批/可观测性/用户询问 | ✅ | ✅ 24 例（20 工具逐一 + 错误路径 + 并行关联） |
| **合计** | 26 个 AgentTool | | | **26/26** | **69 新增用例全绿** |

接入路径（所有调用，含测试）：`executeToolCall(registry, ToolCall)` → `ToolRegistry` →
工具 bin.ts 工厂产物 `execute()` → 工具内部实现。Agent/Runtime 不接触任何工具内部文件。

## 16.2 协议兼容性分析

**原协议已支持、直接复用（未改动）**
- framework2 Tool Protocol 全部契约：`ToolDefinition`（name/title/description/inputSchema/outputSchema）、`ToolCall`（callId/name/arguments）、`ToolResult` 按 status 判别（failure⇒error 必填、structured 仅 success、moreAvailable/continuation 仅 success）、completion 正交维度（complete/truncated/partial）、`ToolErrorCode` 四值；
- Message Protocol `ToolResultMessage`（toolCallId 关联、isError、structured）；
- Model Protocol `ModelRequest.tools/toolChoice` 与工具结果回传消息——runtime/protocol 两个 wire 适配器（propmt-8）已消费，零改动。

**本轮补充的兼容能力（2 项，均有真实工具依据）**

1. **framework2 `JsonSchema.type` 扩展为类型数组联合**（`tool-protocol.ts` 一行，additive）：
   grep 的 include/exclude 参数 Schema 使用 `type: ["string","array"]`（JSON Schema 标准 type union）。
   原 `type?: "string"|...|"null"` 无法表达该真实参数——属任务书 §8.2「工具参数结构无法表达
   现有参数」的明列情形。扩展后旧调用方不受影响（原 6 个字面量仍合法）；framework2 44 项
   契约测试全部通过（零回归）。
2. **runtime/protocol 工具执行边界**（新增 `tools.ts` + `agent-tools.ts`）：原 runtime/protocol
   只有 Model wire 适配与结构守卫，无工具注册/校验/执行/结果映射。新增：
   - `ToolRegistry`（register/get/names/definitions/resolve；重复注册抛 `TOOL_DUPLICATE_NAME`）；
   - `executeToolCall`：未知工具 → `TOOL_UNKNOWN_TOOL`（AgentError，协议层拒绝、不产生
     ToolResult——沿用 fw2/MCP 分层）；参数校验（复用 vendored pi-schema compile+coerce+formats
     管线，与 vendor agent-loop 完全一致的仓库既有约定）→ 失败产生
     `ToolResultFailure(invalid_arguments)`（fw2 契约明列「参数校验失败 → failure + invalid_arguments」）；
     执行 → AgentToolResult → ToolResult 映射（content 块 1:1、label→title、
     ImageContent.mimeType→ToolImageContent.mediaType、details 经 JsonValue 守卫进
     providerExtra、isError→failure、completion 由注册方 CompletionPolicy 裁决）；
   - `toolResultToMessage`：ToolResult → ToolResultMessage（isError/structured/图片 source 映射）。

**协议语义变化**：仅 `JsonSchema.type` 类型放宽（additive union 成员）；无破坏性变化，无既有
调用方受影响（framework2 44/44 回归通过）。

**明确不扩展的能力（按 §8.2 不预设计）**：onUpdate 进度流、terminate、usage、
structuredContent/outputSchema——扫描确认当前 26 个工具均未使用（仅 read 使用 AbortSignal，
已透传支持）；结构类型保留可选通道，未来工具可零改动接入。

## 16.3 Framework 迁移清单

- **从旧 `framework/` 迁移：0 项。** 逐文件核查（foundation: ai-logger/retry；kernel:
  modes/mcp/cache-layers/compaction/prompt-template/reasonix/task-checkpoint；index.ts 导出面）
  ——旧框架不含任何工具公共规范；工具真实公共规范在 vendored `pi-agent-core`
  （Tool/AgentTool/AgentToolResult 契约）与 `pi-ai`/`pi-schema`（coerce 校验管线），保持
  vendor 原位。framework2 已有协议层等价物（ToolDefinition/ToolCall/ToolResult），未重复定义。
- **被 fw2 现有能力替代**：参数 Schema 表达（fw2 JsonSchema）、调用关联（fw2 ToolCallId）、
  结果完整性（fw2 ToolResultCompletion）——均直接复用。
- **未迁移的旧模块**：任务书 §6.2 全部禁迁项（Agent Loop/Context/MCP/Plugin/Skill/Task/调度/
  重试/超时治理/日志等）在旧框架中存在与否均未触碰；原 `framework/` 零修改（本轮无任何
  framework/ 路径写入）。

## 16.4 Runtime Protocol 接入说明

- **注册/识别**：`createAgentToolRegistry({ cwd, readCache?, readOptions?, pfetchOptions?, taskOptions? })`
  一次性装配全部 26 个工具（bin.ts 工厂产物）；`register()` 重复名抛阻断错误。
  工具特有语义（截断/续取标记在 details 中的位置）以 `CompletionPolicy` 在注册点声明：
  read（truncated+next→partial+continuation）、grep/glob（truncated→truncated、timedOut→partial）、
  pfetch（truncated→truncated），其余缺省 complete——协议核心不做跨工具硬编码。
- **获取定义**：`registry.definitions(): ToolDefinition[]` 直接可作 `ModelRequest.tools`。
- **bin.ts 调用**：`executeToolCall(registry, { callId, name, arguments }, { signal? })`——
  校验（coerce）→ `entrypoint.execute(callId, params, signal)`；callId 全程透传到结果。
- **参数处理**：不删改任何参数名/类型/默认值/约束；coerce 仅做模型常见的字符串数字/单值
  数组纠正（vendor 既定约定）；工具 Schema 之外的未知属性不拦截（按原样透传，工具既有
  行为——未建立任何新约束）。
- **结果处理**：content 1:1、details→providerExtra.details（JsonValue 守卫 + JSON 往返剥除
  undefined 键 + 字符串降级——三级保全）、structuredContent→structured、isError/throw→failure。
- **错误处理**：工具 throw → 分类映射（TaskError/PFetchError 鸭子类型按 `kind` 识别：
  `invalid-params`→invalid_arguments，其余→execution_failed；非 Error 抛出→internal_error；
  Abort→execution_failed+details.aborted）；绝不吞错、绝不把失败伪装成成功。
- **调用标识关联**：callId 由 ToolCall 唯一确定、结果 1:1 回填；并行调用实测互不混淆。
- **Agent 不访问工具内部源码**：宿主结构类型 `ToolEntrypoint`（与 vendored AgentTool 结构
  相容，TS 结构化类型）使运行时不 import vendor 类型、不 import 任何 `tools/*/src/*`；
  装配层仅 import 各 `tools/*/bin.ts`。

## 16.5 完整测试报告（69 例新增，全绿；既有测试 0 改动保留）

**机制层（runtime/tests/tools/protocol.test.ts，15/15）**

| 测试 | 验证内容 |
| --- | --- |
| 注册表映射 | name/查找/列表/definitions（label→title、Schema 透传、无 label 不虚构） |
| 重复/非法注册 | TOOL_DUPLICATE_NAME（fatal）、TOOL_INVALID_ENTRYPOINT |
| 默认装配 | 26 工具全注册；read path Schema 在位；grep include 的 `type:["string","array"]` 经扩展后真实承载 |
| 未知工具 | TOOL_UNKNOWN_TOOL（recoverable，不产生 ToolResult） |
| 缺失 callId | TOOL_CALL_ID_MISSING（fatal） |
| 参数校验 | 必填缺失/不可纠正类型/枚举违规 → invalid_arguments + 逐字段路径 |
| coerce | "42"→42（vendor 既有约定，语义保持） |
| 错误分类 | Error→execution_failed（原因保留）、invalid-params→invalid_arguments、非 Error→internal_error |
| 中止信号 | AbortSignal 透传；Abort→failure+details.aborted |
| isError 自声明 | → failure + content 保留 |
| completion 策略 | partial+moreAvailable+continuation / 缺省 complete |
| 信息保全 | details→providerExtra、structuredContent→structured |
| 标识关联 | 并行 3 调用 callId 各自正确 |
| 消息转换 | ToolResult→ToolResultMessage（isError/structured/图片 mediaType→source base64/toolName） |
| 跨模块 | definitions→ModelRequest.tools→openai wire；结果消息→两方言 tool 消息（openai tool_call_id / anthropic tool_result tool_use_id+is_error 关联） |

**read（6）**：中文行号正文（totalLines/shown 断言）、offset/limit 分页（显示区间+续读提示
保留+显式分页≠截断）、2500 行超限→partial+continuation="2001" 且续取可用、空文件
success+complete、缺 path/对象类型→invalid_arguments（逐字段）、PNG→图片块（mediaType）。

**write（3）**：新建+父目录自动创建（真实落盘字节断言）、整档覆盖、缺 content→invalid_arguments
+ write→read 组合回读。

**grep（8）**：content 模式（path:line: 内容+matches 明细）、files/count 模式、
literal/ignoreCase/wholeWord/invertMatch/include、上下文行、maxResults→truncated（stats.truncated
保全）、无匹配 success / lookahead 明确报错 / 路径不存在 failure、中文关键词+paths 多目标。

**glob（3）**：单模式/** 递归/brace、ignore/onlyDirectories/dot/absolute、maxResults→truncated、
不存在根→failure、空结果 success。

**listf（3）**：层级树+depth+showSizes/showDates、sort=size 排序验证/pattern 子串与正则/
onlyDirs、limit 预算（trimRoot 语义：根直接子项默认不限）→ 受预算限制标记+条目折叠、
不存在路径 failure。

**pfetch（6，其中 2 skip）**：op 必填/未知 op/未知 mode、fetch 缺 url/maxChars 越界/search
缺 query/maxResults 越界、SSRF 四类拒绝（回环/10.x/169.254.169.254/file://，安全约束不被协议
弱化）、无效 URL 显式报错、真实 fetch github.com（沙箱无外网出口→显式跳过）、真实 search
（引擎不在出口白名单→显式跳过，既有本地确定性测试 17 例保留覆盖）。

**task 工具群（24）**：20 个子工具逐一（definition create/get/list/update(patch)、status
get/transition(pending→ready)/history、todo create/list/setStatus、log append(type)/query(level)、
progress set(value)/get/history、dependency add/check/环依赖报错、delegate create/run 无 runner
unsupported、schedule queue/next/claim/release、branch validate(branches[].when 条件)、retry
plan(policy)/history、timeout set/status/clear、cancellation request/status、idempotency
begin/complete/check、checkpoint create/list、recovery candidates/plan、artifact register(工作区
内)/get/工作区外拒绝、context set(patch)/get/deleteField、ask create(questions[].text+options[])/
list/cancel、approval create(params 指纹绑定)/list、observability summary）+ 缺 title→
invalid_arguments、非法状态转换不伪装成功、未知 action/缺 action→invalid_arguments、
并行 3 调用共享存储且 callId 关联正确。

**回归（§14.4 原有测试全保留）**：framework2 44/44、runtime propmt-8 套件 47/47+1 skip、
shares 7/7、工具既有 *.test.mts 全部保留。全仓 `tsx --test`（34 文件）：**208 pass /
4 fail / 3 skip**——4 fail 均为 pfetch 既有套件（browser/extract/integration/proxy）的 e2b 沙箱
本地回环代理/渲染限制（propmt-8 时期已存在，依赖注入补齐后仍受环境限制；与本轮新增文件
零导入交集），非本轮回归。类型检查：tsconfig.probe.json（strict）runtime/shares/framework2
0 错误；tools/ 13 处 strict 基线错误全部位于本轮零修改的既有文件（parameters 字面量 vs
vendor 泛型等历史问题），未恶化。

**未覆盖项与原因**：① 三类真实联网用例（pfetch fetch/search、model 真实 API）——沙箱出口
白名单限制，已实现并在环境可用时运行；② task ask/approval 的 wait 长轮询动作——受信通道
属宿主职责（bin.ts 明确不导出 decide/submit），既有 interact 测试覆盖；③ Office 文档解析、
grep 超时路径（timeout 参数需 >200ms 真实扫描）——依赖可选组件/计时不确定性，保留既有
测试覆盖。

## 16.6 修改文件清单

**新增（4）**
- `runtime/protocol/tools.ts`：工具执行边界（注册表/校验/执行/结果映射/消息转换）——接入机制本体。
- `runtime/protocol/agent-tools.ts`：26 工具默认装配 + 各工具 CompletionPolicy——bin.ts 唯一入口的宿主装配点。
- `runtime/tests/tools/{protocol,fs-tools,pfetch,task-tools}.test.ts`：69 例协议接入测试（§9.1 真实调用路径）。
- `tsconfig.probe.json`：strict 类型检查探针（extends 主配置并补 `strict:true`——主配置为兼容
  旧代码未开 strict；runtime/shares/framework2 在此口径下 0 错误）。

**修改（2）**
- `framework2/kernel/tool-protocol.ts`：JsonSchema.type 增加类型数组成员（一行，additive）——
  grep 真实参数 Schema 的表达缺口（§8.2 唯一必要协议扩展）。
- `runtime/protocol/index.ts`：导出工具执行边界公共面（getWireAdapter 之外追加 6 个导出段）。

**迁移（0）**：旧 framework/ 无工具规范可迁（§16.3）；无文件复制。

**工具本身修改：0**。全部通过协议兼容解决，无需动任何 bin.ts/内部文件（§3.4 六问不适用）。

**测试命令注**：全仓回归须在 `myProject/` 目录下运行 `tsx --test`（tsx 按 cwd 取
tsconfig paths 解析 `@earendil-works/*` → `../agent/vendor`）；pfetch 既有套件需
`PFETCH_TEST_DEPS`/`PFETCH_TEST_UNDICI` 指向已装依赖目录。

## 16.7 最终目录结构（仅本轮相关部分）

```
myProject/
├── framework2/kernel/tool-protocol.ts   # [改] JsonSchema.type + 类型数组（唯一协议扩展）
├── runtime/protocol/
│   ├── index.ts                          # [改] 导出工具执行边界
│   ├── tools.ts                          # [新] ToolRegistry + executeToolCall + toolResultToMessage
│   ├── agent-tools.ts                    # [新] 26 工具默认装配（bin.ts 唯一入口）
│   ├── adapter.ts / validate.ts          # [未动]
│   └── adapters/{openai-chat,anthropic-messages}.ts  # [未动]
├── runtime/tests/tools/                  # [新] protocol/fs-tools/pfetch/task-tools（69 例）
├── tsconfig.probe.json                   # [新] strict 探针
├── tools/**                              # [零改动] 8 包 38 文件 + 既有测试全保留
├── shares/                               # [未动] errors/fs-utils 复用
└── framework/                            # [零改动] 旧框架（无工具规范可迁）
```
