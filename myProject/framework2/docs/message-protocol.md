# Message Protocol 规格（framework2/kernel/message-protocol.ts）

## 1. 职责与边界

- 定义 Agent 会话与模型交互数据的**统一内部表示**，能承载主流 Provider 的消息结构
  而不丢关键信息（规格 §8）。
- 只定义**完整消息**。流式增量事件不是消息——由 Model Protocol 的 ModelStreamEvent
  定义（规格 §8.4 明确区分；依据：研究 §2，四家 Provider 的流式形态互异，
  但共同语义是"增量 + 终态权威"）。
- 工具调用/结果在本协议只做**会话表示**（谁调了什么、结果是什么、是否失败）；
  执行层事实由 Tool Protocol 承载（规格 §2.2：协议职责不互相吸收）。
- 依赖方向：本协议 import Tool Protocol 的 ToolCall/ToolCallId/ToolName
  （关联所需的共享身份键，research §7.2）；不被其反向依赖。

## 2. 角色归一表（规格 §8.1）

| 内部角色 | OpenAI Chat Completions | OpenAI Responses | Anthropic | Gemini | 说明 |
|---|---|---|---|---|---|
| system | system | instructions/系统项 | 顶层 system 参数 | systemInstruction | 环境/产品层指令；内部表示为消息，适配器负责"落位"到 Provider 的位置 |
| developer | developer | developer | （无——降级并入 system，保留 providerExtra） | （无——降级并入 system） | OpenAI 推理模型上的指令分层；其余 Provider 无此概念，适配器降级映射 |
| user | user | user/message item | user | user(role:user) | 终端用户 |
| assistant | assistant | assistant message item | assistant | model | 模型输出 |
| tool | tool(+tool_call_id) | function_call_output item | user 消息内 tool_result 块 | 下一轮 user 消息内 functionResponse part | 内部统一为独立角色；Anthropic/Gemini 的"嵌在 user 轮"由适配器转换 |

不可归一差异：指令分层（developer）与指令位置（顶层 vs 消息）——内部统一表示 +
适配器落位 + providerExtra 保留原始位置信息。

## 3. 内容部件（规格 §8.2）

- `TextPart {type:"text", text}`——公共最小单元。
- `ImagePart {type:"image", source: {kind:"base64", mediaType, data} | {kind:"url", url}}`
  ——唯一纳入的多模态类型（三家原生支持且形态可归一：
  Anthropic source{base64|url} / Gemini inlineData|fileData / OpenAI image_url）。
- 不纳入：audio/video/file/文档（三家形态与支持面差异大，Anthropic 音频缺位）——
  经 providerExtra 保留，避免投机多模态（规格 §8.2"不加无参照的媒体类型"）。
- 会话语义：system/developer 消息的 content 仅 TextPart（研究：系统指令位仅文本；
  编译期类型约束 enforced——见 types.test.ts 负例）。

## 4. 工具调用关联（规格 §8.3）

关联链（研究：三家均用"调用标识回指"）：

```
AssistantMessage.toolCalls[] ──(callId)──► ToolResultMessage.toolCallId
        │                                        │
        └── ToolCall（Tool Protocol 执行契约）     └── ToolResult（Tool Protocol 执行事实）
```

- 一次助手输出可含多个并行调用（各自独立 callId）——研究：OpenAI tool_calls 数组 /
  Anthropic 多 tool_use 块；
- 语义规则（跨协议测试覆盖，规格 §12.5）：每条 tool 消息的 toolCallId 必须能回指
  之前某条 assistant 消息中的调用；tool 消息紧跟相应 assistant 消息；
- Gemini 仅凭 name 关联（id 可选）是 Provider 细节，内部一律要求 id。

## 5. 助手消息与响应级信息的分界（规格 §7 四级区分）

AssistantMessage 携带：content（可见输出）、toolCalls、reasoning（统一推理文本）。
**不携带**：stop reason、usage——它们是 Model Protocol 响应层事实；
会话回放所需的 Provider 私有状态（如 DeepSeek 工具链必须回传 reasoning_content、
Anthropic thinking 签名）经 providerExtra 保留（研究 §1.3/§1.5 实证）。

## 6. 顺序、标识与元数据（规格 §6.5 正交性）

- 顺序 = 会话数组位置（三家均为有序数组）；id 用于引用/关联，不承担排序职责；
- metadata（编排层所有：时间戳/轮次号）与 providerExtra（Provider 原始信息保全）
  是两个独立命名空间，职责单一不混用；
- Conversation = readonly Message[]（类型层面表达只读纪律）。

## 7. 序列化与兼容

- 全部结构 JSON 可序列化；判别键 role/type/part type 是稳定契约位，只追加；
- providerExtra/metadata 键空间归实现层与编排层，协议不解释其内容；
- 未来新增消息变体：追加 role 判别成员 + 映射表条目，不修改既有成员。
