# framework2 / Access —— 职责说明（仅文档，本任务不实现）

> 规格（propmt-7 §2.4/§3/§15）明确：本层在本任务中**只写 Markdown**，不得创建
> TypeScript 接口、抽象类、实现、占位模块或投机 API。

## 层职责

Access 是**外部访问边界与公共入口**：把外部世界的请求转成内部 Agent 表示，
把内部结果转成外部响应。它是协议契约（Kernel）与具体应用形态（CLI/Web/服务集成）
之间的边界层。

## 未来职责范围（讨论性文档）

- **外部 Agent 入口**：CLI、Web 服务、嵌入式调用等公共入口的定义与装配；
- **公共 API / 服务契约**：对外暴露的请求/响应结构（独立于 Kernel 内部协议，
  避免"内部契约泄漏为外部 API"）；
- **请求与响应边界**：外部请求的接收、校验（输入验证在边界完成，非法请求不进入
  内部——规格 §2.4"Input validation at external boundaries"）；
- **会话访问**：会话的创建、恢复、列举等入口语义；
- **外部通信接口**：HTTP/SSE/WebSocket 等传输形态（含流式传输到外部消费方的映射，
  依据 ModelStreamEvent 的语义事件结构）；
- **传输与协议适配**：外部 wire 格式 ↔ 内部 Message/Model 协议的转换；
- **与外部应用/服务集成**：第三方系统经此接入；
- **边界转换**：外部请求 ↔ 内部 Agent 表示（Conversation/ModelRequest）的映射，
  与未来 Orchestration 的装配（buildAgent 类职责）衔接。

## 设计原则（继承自协议层研究）

- HAL 思想：对内提供稳定边界，对外允许多种入口形态并存；
- 边界校验与内部语义分离：结构校验在边界，语义判定在内部（规格 §6.6 的分层
  在边界层的镜像）；
- 不把内部协议类型直接当作外部 API 类型暴露——经 Access 转换层隔离演化。

## 与现有实现的关系

myProject/other/access 中已有历史实现（api-server、server、main、pi-agent、
agent-lifecycle，见 FRAMEWORK-RESPONSIBILITY-AUDIT.md §11.2）。framework2 的
Access 未来建设时应基于三协议契约重新设计边界，而非直接迁移旧实现——本任务
不做任何迁移或重写。

## 明确不在本任务范围

以上全部能力的 TypeScript 抽象与实现（规格 §3 禁止清单）。
