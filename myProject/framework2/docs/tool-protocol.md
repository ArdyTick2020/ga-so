# Tool Protocol 规格（framework2/kernel/tool-protocol.ts）

## 1. 职责与边界

- 定义 Agent 内部工具契约：工具如何被描述（ToolDefinition）、被调用（ToolCall）、
  执行结果如何表示（ToolResult）。
- 独立于任何工具实现与外部集成标准：MCP 等外部生态经适配器映射进本协议
  （规格 §9.4），协议本身不依赖 MCP。
- 与 Message Protocol 的关系：ToolCall/ToolCallId 被 Message Protocol 导入，
  用于在助手消息上承载调用、在工具结果消息上建立关联（消息协议是"工具交互的
  会话表示"）。
- 语义分层（规格 §6.6/§9.3）：结构合法 ≠ 操作有效 ≠ 执行成功 ≠ 任务完成。
  ToolResult 只报告执行层事实；任务级判定属未来编排层。

## 2. ToolDefinition 字段规格

| 字段 | 必填 | 类型/取值域 | 缺省行为 | 依据 |
|---|---|---|---|---|
| name | 是 | `^[A-Za-z_][A-Za-z0-9._-]{0,63}$`（三家交集，见 research §3.1） | 无 | OpenAI≤64 / Gemini 首字母字母或下划线 / MCP 字符集 |
| title | 否 | string | 不参与调用，仅展示 | MCP title |
| description | 是 | string | 无 | Anthropic 强烈建议 + OpenAI 实践必备 → 本协议收紧为必填（结构保证质量） |
| inputSchema | 是 | JsonSchema（根 type:"object"） | 无 | MCP MUST object；OpenAI/Gemini 同 |
| outputSchema | 否 | JsonSchema | 无 = 不声明结构化输出 | MCP outputSchema；Gemini response Schema |
| providerExtra | 否 | {provider: JsonValue} | 无透传 | OpenAI strict 等专有扩展 |

无参数工具：`{type:"object", additionalProperties:false}`（MCP 推荐写法，只接受空对象）。

## 3. ToolCall 字段规格

| 字段 | 必填 | 说明 |
|---|---|---|
| callId | 是 | 调用关联标识；ToolResult.callId 必须与之相等。一次助手输出可含多个并行调用，各自独立 callId（OpenAI/Anthropic 均支持并行） |
| name | 是 | 目标工具名。结构合法 ≠ 语义有效：未注册工具名同样可构造合法 ToolCall；拒绝属适配器/执行边界（MCP：未知工具=协议错误，不进执行结果） |
| arguments | 是 | 已解析 JSON 对象（Anthropic/Gemini 原生对象；OpenAI 字符串由适配器解析）。形态合法 ≠ 符合 inputSchema；参数校验属执行边界（OpenAI 官方同样要求） |

## 4. ToolResult：两维正交 + 判别联合不变量

两个正交维度（规格 §6.5）：

- `status`：success / failure —— 执行结果；
- `completion`：complete / truncated / partial —— 输出完整性（partial 时
  moreAvailable 指示可续取，continuation 携带不透明续取令牌；
  先例：Gemini CONTINUATION + continuationToken）。

判别联合（按 status）把以下规则编码为编译期不变量（规格 §6.3）：

1. failure ⇒ error 必填（禁止歧义的失败表示）；
2. structured 仅 success 可承载（MCP：执行错误 MUST NOT 含 structuredContent）；
3. 续取通道（moreAvailable/continuation）仅 success 可承载（MCP：错误结果只有非结构化内容）。

语义矩阵（规格 §9.3 全覆盖）：

| 情形 | 表示 |
|---|---|
| 成功 | success + complete |
| 失败 | failure（error 必填） |
| 部分执行 | completion partial（+ moreAvailable/continuation） |
| 空结果 | success + complete + content: []（空结果不推断任务成功） |
| 截断 | completion truncated（不可续取） |
| 不支持的操作 | failure + unsupported_operation |
| 参数校验失败 | failure + invalid_arguments |
| 执行错误 | failure + execution_failed / internal_error |

ToolError.message 面向模型书写：应包含可自纠正信息（字段名、合法取值）——
MCP execution error 语义（模型可据此重试）。

## 5. Provider 映射表（适配器职责，非协议内容）

| 内部 | OpenAI | Anthropic | Gemini | MCP |
|---|---|---|---|---|
| ToolDefinition | tools[]{function:{name,description,parameters}} | tools[]{name,description,input_schema} | functionDeclarations[]{name,description,parameters} | Tool{name,title?,description,inputSchema,outputSchema?} |
| ToolCall | assistant.tool_calls[]{id,function{name,arguments:string}} | tool_use 块{id,name,input} | functionCall part{name,args,id?} | CallToolRequest.params |
| ToolResult→消息 | tool 消息{tool_call_id,content} | user 消息内 tool_result{tool_use_id,is_error} | functionResponse part{name,response} | CallToolResult |
| status↔Provider | — | is_error | response.error 键 | isError |
| arguments 解析 | JSON 字符串→对象（校验后） | 已是对象 | 已是对象 | 已是对象 |
| id 翻译 | call_ ↔ 内部 | toolu_ ↔ 内部 | name(+id?) ↔ 内部 | 不需要 |

不可归一差异（保留）：id 前缀互译属适配器；Gemini 可仅凭 name 关联（内部仍要求 id）。

## 6. 兼容与演化（ABI 原则）

- 判别键（status/type/kind）是稳定契约位，只追加枚举成员、不复用既有成员语义；
- 新扩展一律经 providerExtra 命名空间，不占用公共字段；
- 未来如需分页/续取标准化，扩展 completion 语义而非新增并列字段。
