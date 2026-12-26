# Model Protocol 规格（framework2/kernel/model-protocol.ts）

## 1. 职责与边界

- 定义与不同 LLM Provider / 模型实现交互的稳定抽象（规格 §7）：请求、响应、
  流式事件、用量、终止原因、错误、能力发现、Provider 扩展边界。
- 不实现任何 Provider；适配器把本协议映射到各 Provider 格式（IR 分层，research §5）。
- 依赖方向：import Message Protocol（输入/输出用统一消息表示）+ Tool Protocol
  （工具定义/名称）；Foundation（标识符/JSON 值）。无反向依赖、无循环。
- 四级区分（规格 §7）：Provider 级能力 / 模型级能力（ModelCapabilities）/
  请求级配置（ModelRequest）/ 响应级信息（ModelResponse）——本协议字段均归属明确层级。

## 2. 能力发现（HAL / CPUID 式，规格 §7）

ModelCapabilities 布尔字段**必填显式**：supportsToolCalling / supportsStreaming /
supportsStructuredOutput / supportsImageInput——不支持的能力必须声明为 false，
禁止"缺省即支持"（编译期 enforced，types.test.ts 负例）。数值字段
（contextWindowTokens / maxOutputTokens）未知则省略，禁止虚构。
可选布尔：supportsReasoningControl；reasoningOutput: none|inline|separate。
能力是**模型级**声明；Provider 级差异（协议族、认证、区域）属适配器实现域，
不进本契约。

## 3. 请求（ModelRequest）

| 字段 | 必填 | 缺省行为 | 说明 |
|---|---|---|---|
| requestId | 是 | — | 关联键；响应回显以建立 request↔response 关联（总线事务 ID 语义） |
| model | 是 | — | {provider, id} 双段引用 |
| input | 是 | — | Conversation（Message Protocol 统一表示）；系统指令以 system/developer 消息进入 input——**不设独立 instructions 字段**（避免同一事实两个来源，规格 §6.5；Responses instructions 的落位由适配器处理） |
| tools | 否 | 不提供 | ToolDefinition 数组；语义规则：仅当模型 supportsToolCalling 时携带 |
| toolChoice | 否 | auto（与 Provider 缺省一致） | auto/none/required/{name}（三家公共交集） |
| generation | 否 | 全省略 = Provider 缺省 | temperature[0,2] / topP(0,1] / maxOutputTokens≥1 / stopSequences≤4；Provider 域差异（Anthropic temperature [0,1]）由适配器映射，文档化、不静默钳制 |
| structuredOutput | 否 | 无结构化约束 | JsonObject Schema；语义规则：仅当 supportsStructuredOutput 时携带 |
| reasoningEffort | 否 | Provider 缺省 | minimal/low/medium/high（OpenAI 与 DeepSeek 公共交集；DeepSeek max 的映射归适配器） |
| stream | 否 | false（确定性缺省） | true 时响应以 ModelStreamEvent 序列交付 |
| providerExtra | 否 | — | Provider 特定参数（DeepSeek thinking 开关、OpenAI seed 等） |

## 4. 响应（ModelResponse，判别联合）

- `ModelResponseFinished`（status: completed|incomplete）：responseId、requestId?、
  finishReason、output（Message[]，通常一条 assistant 消息——保留数组以承载
  Responses 式多输出项）、usage?、structuredOutput?、providerExtra?。
- `ModelResponseFailed`（status: failed）：error 必填（编译期不变量）、
  finishReason 恒为 "other"（失败原因由 error 表达，两者不得混用，规格 §6.5）、
  output?（失败前的部分输出）。
- structuredOutput：请求声明且解析成功时的结构化结果；解析失败时结果以文本留在
  output，原始载荷经 providerExtra 保留。

## 5. 终止原因统一映射表（FinishReason）

| 统一值 | OpenAI CC | Responses | Anthropic | Gemini |
|---|---|---|---|---|
| stop | stop | status=completed | end_turn / stop_sequence | STOP |
| max_output_tokens | length | incomplete(max_output_tokens) | max_tokens / model_context_window_exceeded | MAX_TOKENS |
| tool_call | tool_calls | function_call item | tool_use | （functionCall 输出轮） |
| content_filter | content_filter | — | refusal / sensitive | SAFETY / RECITATION / LANGUAGE / BLOCKLIST / PROHIBITED_CONTENT / SPII / IMAGE_SAFETY |
| continued | — | — | pause_turn / compaction | CONTINUATION（+ continuationToken，providerExtra 保留） |
| interrupted | 流中断/取消 | cancelled / incomplete | 流中断 | 流中断 |
| other | function_call(废弃) | MALFORMED_FUNCTION_CALL 等 | — | TOO_MANY_TOOL_CALLS / UNEXPECTED_TOOL_CALL / OTHER（原值经 providerExtra 保留） |

映射规则：未列原因一律映射 other 并在 providerExtra 保留原始值（归一不丢信息）；
continued vs interrupted 的区分 = Provider 是否提供续传通道（研究 §1.3/§1.4）。

## 6. 用量（TokenUsage，性能计数器语义）

inputTokens / outputTokens 必填；reasoningTokens / cacheReadTokens / cacheWriteTokens
可选明细。**不设 totalTokens 字段**（可推导，避免重复事实源，规格 §6.5）。
口径警告（不可归一，如实转发）：OpenAI cached_tokens ⊆ prompt_tokens；
Gemini promptTokenCount 是含缓存的总有效提示量（cachedContentTokenCount 是其子集
概念）；Anthropic cache_* 与 input_tokens 的关系以其文档为准。
适配器不得二次推算或重排口径。流式 usage 只在终态事件出现（研究：不累计 delta）。

## 7. 流式事件（ModelStreamEvent，与完整消息明确区分，规格 §8.4）

10 种事件、三段生命周期（RISC 式最小正交词汇表）：

```
response_started → output_started* ─┬─ text_delta / reasoning_delta /（tool_call_started →
                                     │   tool_call_arguments_delta* → tool_call_arguments_done）
                                     └─ 终态三选一：response_completed / response_incomplete
                                        （携带完整权威 ModelResponse）/ response_failed（携带 error）
```

- 关联键：responseId（全程）+ outputIndex（响应内输出项下标）+ callId（工具调用）；
  事件顺序即流位置，不设序号字段（研究：sequence_number/content index 属传输细节）；
- 工具参数增量是**原始 JSON 文本切片**（Anthropic input_json_delta 先例），
  完成前不可解析；tool_call_arguments_done 给出唯一可信参数对象；
- 终态事件携带完整响应（含权威 output 与 usage）——研究：OpenAI/Anthropic 均以
  终态为准，delta 仅增量渲染。

## 8. 错误（ModelError）

code 枚举：authentication / quota / rate_limit / invalid_request /
unsupported_capability / provider_error / network / aborted——HTTP 语义与各家
错误分类的公共交集（研究 §1；细分归 details/providerExtra）。是否可重试等治理
判断属未来编排层，本协议只表示事实。

## 9. Provider 扩展边界（规格 §10）

- 统一而不同一：公共语义归公共字段；Provider 差异经三条通道保留——
  providerExtra（请求/响应/消息/定义/结果全链路统一命名空间）、能力位（能力差异）、
  适配器映射（语法差异）；
- 未来实现可共享接口、组合能力或提供 Provider 专有方法（规格 §10 列举的机制），
  但不得为单一 Provider 设计公共契约，也不得为表面统一抹平真实差异；
- 版本兼容（ABI 原则）：判别键只追加；扩展走命名空间；缺省值显式且不回填语义。
