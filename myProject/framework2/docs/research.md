# 协议研究报告（Phase 2 产出）

本文件记录 propmt-7 规格要求的研究事实：主流模型 API 的真实结构、工具调用规范、
硬件/计算机架构设计思想，以及"采纳 / 不采纳 / 不可归一"的判定。所有协议契约
（`framework2/kernel/*.ts`）中的每个重要决策都能在此找到依据。

来源标注：`[OAI-R]` OpenAI Responses API 文档、`[OAI-C]` OpenAI Chat Completions
参考、`[ANT]` Anthropic Messages 文档、`[GEM]` Gemini GenerateContent 文档、
`[DS]` DeepSeek 文档、`[MCP]` MCP Tool Specification。

---

## 1. Model Protocol 研究事实

### 1.1 OpenAI Chat Completions [OAI-C]

- 角色：`system` / `developer`（推理模型上取代 system）/ `user` / `assistant` / `tool`
  （`function` 已废弃，向后兼容）。assistant 消息的 content 为
  `string | content parts | null`，且"未提供 tool_calls 时必填"。
- 工具调用：assistant 消息携带 `tool_calls[]`，每项 `{id, function:{name, arguments 字符串}}`；
  **arguments 是 JSON 字符串**，官方明确要求"在你自己的代码里先校验参数再执行"
  （模型可能编造 schema 外参数）。
- 工具结果：`role: "tool"` 消息携带 `tool_call_id`。
- 终止原因：`stop | length | tool_calls | content_filter | function_call(废弃)`。
- 用量：`prompt_tokens / completion_tokens / total_tokens` +
  `prompt_tokens_details{cached_tokens, cache_write_tokens, audio_tokens, image_tokens, text_tokens}` +
  `completion_tokens_details{reasoning_tokens, ...}`。
- 结构化输出：`response_format: {type:"json_schema"}`；工具选择：`tool_choice: auto|none|required|{function:{name}}`。
- 流式：chunk 携带 delta（role/content/tool_calls 增量，带 index）；`stream_options:{include_usage:true}`
  时**仅最后一个 chunk** 带 usage。
- 并行工具调用：一条 assistant 消息可含多个 tool_calls。

### 1.2 OpenAI Responses API [OAI-R]

- 核心抽象差异：Chat Completions 用 Messages，Responses 用 **Items**（message、
  function_call、function_call_output、reasoning 等独立类型）——"Item 是模型上下文的
  原子单元，message 只是 Item 的一种"。
- 请求：`instructions`（取代 system 消息的位置）、`input[]`、`tools[]`、`tool_choice`、
  `max_output_tokens(最小 16)`；响应 `status: completed | failed | cancelled | incomplete`。
- 工具调用 id 前缀强制 `fc_`（Chat Completions 为 `call_`、Anthropic 为 `toolu_`——
  三家前缀互不兼容，属"不可安全归一"的实现细节）。
- 流式：**语义事件**（`response.created` / `output_item.added` / `content_part.added` /
  `output_text.delta|done` / `function_call_arguments.delta|done` / `response.completed` 等），
  增量按 sequence_number 排序；官方指引："usage 只在 response.completed 读，
  文本以 done 为准、delta 仅增量渲染，response.incomplete/failed 必须单独处理"。

### 1.3 Anthropic Messages [ANT]

- 角色：仅 `user` / `assistant`；系统指令是**顶层 system 参数**，不是消息。
- 内容块：`text` / `image(source: base64|url)` / `tool_use{id: toolu_…, name, input 对象}` /
  `tool_result{tool_use_id, content: string|块[], is_error}` / `thinking{thinking, signature}` /
  `redacted_thinking`。工具调用结果放在**下一条 user 消息**里。
- 工具定义：`{name, description(可选但强烈建议), input_schema(JSON Schema)}`。
- 终止原因：`end_turn | max_tokens | stop_sequence | tool_use | pause_turn | refusal |
  sensitive | model_context_window_exceeded | compaction`——注意 `pause_turn`/`compaction`
  是"可续传"语义（原样重发即可继续），`model_context_window_exceeded` 行为等同 max_tokens。
- 用量：`input_tokens / output_tokens` + `cache_creation_input_tokens / cache_read_input_tokens`。
- 流式：`message_start → content_block_start → content_block_delta(text_delta|input_json_delta|
  thinking_delta|signature_delta) → content_block_stop → message_delta(最终 stop_reason+累计 usage)
  → message_stop`；**工具参数是部分 JSON 字符串增量，content_block_stop 后才可安全解析**；
  官方指引"仅在 stop_reason == tool_use 时执行工具调用"。

### 1.4 Gemini GenerateContent [GEM]

- 结构：`contents[]{role: user|model, parts[]}`；Part 只能填一个数据字段：
  `text / inlineData{mimeType,data} / fileData{mimeType,fileUri} / functionCall / functionResponse`，
  另有修饰字段 `thought / thoughtSignature / videoMetadata`。系统指令是顶层
  `systemInstruction`（角色 system 仅在此出现）。
- 工具：`functionDeclarations[]{name(^[A-Za-z_][A-Za-z0-9_.-]{0,63}$), description,
  parameters(OpenAPI 3.0 Schema 子集), response(Schema)}`；调用返回 `functionCall{name, args, 可选 id}`；
  结果以下一轮 user 消息里的 `functionResponse{name, response 对象, 可选 id}` 回传
  （响应对象可含 `error` 键向模型表达失败）。
- 终止原因：`STOP | MAX_TOKENS | SAFETY | RECITATION | LANGUAGE | BLOCKLIST |
  PROHIBITED_CONTENT | SPII | MALFORMED_FUNCTION_CALL | IMAGE_SAFETY |
  CONTINUATION(携带 continuationToken，可显式续传) | TOO_MANY_TOOL_CALLS |
  UNEXPECTED_TOOL_CALL | OTHER`——数量远多于其他家，是"归一映射表"的主要压力来源。
- 用量：`usageMetadata{promptTokenCount, candidatesTokenCount, thoughtsTokenCount,
  cachedContentTokenCount, totalTokenCount}`——注意 promptTokenCount 是"含缓存的总有效
  提示量"（与 OpenAI cached_tokens 是 prompt_tokens 的子集这一口径不同）。

### 1.5 DeepSeek [DS]

- Chat Completions 兼容层：协议结构与 OpenAI 相同；关键差异字段
  `choices[].message.reasoning_content`（推理文本与 content 平级）。
- **工具链回传约束**：使用工具时，中间轮的 reasoning_content 必须回传，否则 API 返回 400；
  普通多轮对话不需要。这是"响应级/Provider 私有状态必须能进入会话表示"的直接证据。
- 推理控制：`thinking:{type: enabled|disabled}` + `reasoning_effort: low|high|max`
  （low/medium→high、xhigh/ultra→max 的映射）；思考模式下 temperature/top_p 等被静默忽略
  ——Provider 会静默忽略公共参数，是"参数生效性必须按 Provider 文档核对"的证据。

### 1.6 Model 层结论（进入 docs/model-protocol.md 的决策）

- **采纳为公共契约**：模型引用（provider+id）、能力声明、消息数组输入、工具定义数组、
  工具选择、公共生成参数（temperature/topP/maxOutputTokens/stopSequences）、结构化输出
  Schema、推理力度、统一终止原因、统一用量、语义流事件、错误分类、providerExtra 透传。
- **不采纳**：previous_response_id / conversations（服务端会话状态——与本地会话所有权
  冲突）；服务端工具（web_search 等——超出三协议范围）；候选数 n>1（本项目单候选）。
- **不可安全归一的语义差异**（保留并文档化，经 providerExtra 不丢信息）：
  - 工具调用 id 前缀（call_/fc_/toolu_）——适配器翻译，内部协议不依赖前缀；
  - 系统指令位置（消息 vs 顶层参数）——内部统一为消息，适配器落位；
  - 缓存 token 口径（子集关系 vs 总量关系）——如实转发 Provider 口径；
  - 工具参数形态（字符串 vs 对象）——内部统一为已解析对象，解析归适配器；
  - 参数生效性差异（DeepSeek 思考模式忽略采样参数）——文档说明，不做运行时探测。

---

## 2. Message Protocol 研究事实

见 §1 各家消息结构；补充要点：

- **工具调用/结果的关联机制**：OpenAI `tool_call_id`、Anthropic `tool_use_id`、
  Gemini `functionResponse.name(+可选 id)`——三家都用"调用标识回指"模型，Gemini 是
  唯一可仅凭名字关联的（id 可选），内部协议取"必填 id + 可选 name"的并集。
- **多模态**：图片三家原生支持且形态可归一（base64 内联 / URL 引用）；音频三家形态
  差异大（OpenAI input_audio / Anthropic 无 / Gemini inlineData audio）且 Anthropic
  缺位——不纳入公共部件，经 providerExtra 保留。
- **流式**：Chat Completions 是 delta 块、Responses 是语义事件、Anthropic 是块生命周期
  事件、Gemini 是分块响应——形态互异但共同语义是"增量 + 终态权威"。结论：完整消息与
  增量事件必须分开建模（规格 §8.4），事件归 Model Protocol（它们是模型响应事件），
  Message Protocol 只承载完整消息。
- **推理文本**：DeepSeek reasoning_content（独立字段）/ Anthropic thinking 块（含签名）/
  Gemini thought 部分（含 thoughtSignature）——统一为 assistant 消息的独立 reasoning
  字段；签名等完整性机制经 providerExtra 保留（DeepSeek 回传约束的实证）。

## 3. Tool Protocol 研究事实

### 3.1 定义结构对比

| 维度 | OpenAI Function Calling | Anthropic Tool Use | Gemini Function Calling | MCP Tool Spec |
|---|---|---|---|---|
| 名称 | `function.name`，[a-zA-Z0-9_-]{1,64} | `name`（必填） | `^[A-Za-z_][A-Za-z0-9_.-]{0,63}$`（≤64） | `name`（必填），建议 1–128、[A-Za-z0-9._-] |
| 描述 | 可选（实践必备） | 可选，强烈建议 | 可选 | 可选 |
| 参数 Schema | `parameters`（对象 Schema） | `input_schema` | `parameters`（OpenAPI 3.0 子集） | `inputSchema`（MUST 对象、非 null；缺省 2020-12） |
| 输出 Schema | response_format 侧 | 无 | `response` Schema | `outputSchema`（2025-06-18 起；2026-07 起任意 Schema） |
| 行为注记 | 无 | 无 | 无 | `annotations`（advisory、不可信、default destructive=true） |

### 3.2 调用与结果对比

| 维度 | OpenAI | Anthropic | Gemini | MCP |
|---|---|---|---|---|
| 调用表示 | assistant.tool_calls[]{id, function} | tool_use 块{id, name, input} | functionCall part{name, args, id?} | tools/call{name, arguments} |
| 参数形态 | JSON 字符串 | 已解析对象 | 对象 | 对象 |
| 结果表示 | tool 消息{tool_call_id, content} | user 消息内 tool_result{tool_use_id, is_error} | functionResponse part{name, response} | CallToolResult{content, structuredContent?, isError?} |
| 失败表示 | 无专用字段（文本承载） | `is_error: true` | response 对象内 error 键 | `isError: true`（仅非结构化内容） |

### 3.3 MCP 关键规则（采纳/不采纳判定）

- **采纳**：inputSchema MUST 为对象 Schema；无参数工具推荐
  `{type:"object", additionalProperties:false}`；执行错误 vs 协议错误二分
  （执行错误=模型可自纠正、进结果；协议错误=JSON-RPC 层、不进结果）；
  structuredContent 仅成功结果承载（执行错误 MUST NOT 含 structuredContent）；
  outputSchema 存在时结构化输出应符合它。
- **不采纳**：annotations（信任治理范畴，规格 §3 明确禁止实现信任管理；其
  "untrusted by default"语义也使其在内部协议中无消费方）；icons / title 的 UI 扩展
  （title 保留为可选展示字段，icons 不纳入）；resultType 等传输层字段。
- **内部协议 ≠ MCP ≠ Provider 格式**（规格 §4.3）：三者是"内部契约 / 外部集成标准 /
  供应商语法"的关系；MCP 适配器把 MCP Tool 映射为 ToolDefinition、CallToolResult
  映射为 ToolResult，但内部协议不依赖 MCP 存在。

### 3.4 JSON Schema Draft 2020-12

工具参数 Schema 的事实标准（MCP 显式缺省 2020-12）。协议以结构化子集表达
协议实际依赖的关键字（type/properties/required/items/enum/const/additionalProperties/
anyOf/oneOf/allOf/数值与长度边界/$defs/$ref），其余关键字经索引签名透传不丢弃。

## 4. 不可归一差异清单（协议必须保留的）

1. 工具调用 id 前缀与形态（call_/fc_/toolu_/名字优先）；
2. 系统指令位置（消息 vs 顶层参数）与指令分层（system vs developer）；
3. 缓存 token 归属口径（OpenAI cached ⊆ prompt vs Gemini prompt=含缓存总量）；
4. 工具参数传输形态（JSON 字符串 vs 对象）；
5. 终止原因粒度（Gemini 14 种 vs OpenAI 5 种）——映射到统一枚举 + providerExtra 保留原值；
6. 推理文本的承载（独立字段 / 内容块 / 不可见仅计数）；
7. 参数生效性（Provider 可静默忽略公共参数）。

以上差异一律"统一公共语义 + 原始信息经 providerExtra 保留 + 映射表文档化"。

## 5. 硬件与计算机架构设计思想的映射（规格 §5）

| 思想 | 来源 | 在三协议中的应用 |
|---|---|---|
| RISC 指令集设计（规整、正交、可预测、低解码成本） | RISC-V ISA 设计哲学 | 事件词汇表最小化（10 种事件、统一 responseId/outputIndex/callId 关联键）；判别联合替代自由形态；禁冗余参数（§6.2）。但保持表达力：不从"一切皆原子操作"削减工具调用的一次性表达 |
| HAL / CPUID 能力发现 | x86 CPUID 特性位、HAL 稳定接口 | ModelCapabilities 显式布尔特性位（必填、禁止缺省假定）；数值能力未知则省略不虚构；Provider 特有能力经 providerExtra 与适配器暴露，不追求表面统一 |
| 编译器 IR（前后端解耦） | LLVM IR 分层 | 本协议即 IR：内部表示 ↔ Provider 请求/响应格式 ↔ 外部工具格式，全部经适配器（前端/后端）转换；无价值的转换层不设（内部契约直接复用三家同构概念，不叠加包装） |
| 总线协议设计（帧、关联、有序、完整、差错） | 事务 ID / split transaction / 完成信号 | callId/requestId/responseId 关联键体系；消息有序数组即总线帧序；completion 三态 + moreAvailable/continuation 即"完成与续传信号"；错误码即差错信号 |
| ABI 稳定性（只追加、保留域、显式调用约定） | POSIX/平台 ABI 演化规则 | 判别联合的 type/status/role 字段是稳定判别键；扩展一律走 providerExtra/metadata 命名空间（不占用公共字段位）；缺省值显式文档化（stream 缺省 false） |
| 中断与精确异常（状态一致地报告中断点） | 精确异常语义 | interrupted/continued/incomplete 三种"未完成"表示严格区分（可续传 vs 不可续传 vs 失败）；失败响应 error 必填（编译期不变量） |
| 确定性接口设计（字段九要素文档化） | 硬件数据手册惯例 | 每个公共字段的含义/类型/必填/缺省/取值域/省略行为/无效行为在协议注释与协议文档中显式定义 |

## 6. 研究来源

- OpenAI：Streaming API responses（developers.openai.com/api/docs/guides/streaming-responses）、
  Migrate to the Responses API（developers.openai.com/api/docs/guides/migrate-to-responses）、
  Chat Completions create/retrieve/streaming-events 参考（developers.openai.com/api/reference/...）。
- Anthropic：Streaming messages（docs.anthropic.com/en/api/messages-streaming）、
  Create a Message（platform.claude.com/docs/en/api/messages/create）。
- Gemini：Generating content（ai.google.dev/api/generate-content）、
  GenerateContentResponse 参考（docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1/GenerateContentResponse）。
- DeepSeek：thinking 模式与模型名迁移说明（api-docs.deepseek.com 及迁移指引）。
- MCP：Tools 规范（modelcontextprotocol.io/specification/draft/server/tools、
  2025-06-18 server/tools.mdx、2026-07-28 修订的 structuredContent/任意 Schema 扩展）。
- JSON Schema：Draft 2020-12 核心规范关键字集。

## 7. Foundation 引入依据（规格 §2.1 的"真实复用"证明）

- `json.ts`（JsonValue/JsonObject/JsonArray/isJsonValue）：Tool（arguments/structured/
  inputSchema 取值域）、Message（metadata/providerExtra）、Model（providerExtra/error.details）
  三协议同时需要的取值域——不收敛则三处重复定义且口径漂移。isJsonValue 是唯一运行时
  守卫：外部数据反序列化入口的契约校验（§12.1 运行时测试所需）。
- `identifier.ts`（MessageId/ToolCallId/RequestId/ResponseId）：四个跨协议关联键
  （ToolCallId 被 Tool+Message 同时消费；MessageId/RequestId/ResponseId 被
  Model+Message 共同引用）。只定别名与规则，不含生成逻辑——生成属实现层。
