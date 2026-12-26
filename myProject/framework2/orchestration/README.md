# framework2 / Orchestration —— 职责说明（仅文档，本任务不实现）

> 规格（propmt-7 §2.3/§3/§15）明确：本层在本任务中**只写 Markdown**，不得创建
> TypeScript 接口、抽象类、实现、占位模块或投机 API。

## 层职责

Orchestration 负责**协调 Agent 的内部执行过程**：把 Model/Message/Tool 三协议
组织成一个持续运转的执行循环，并管理会话上下文在多轮间的演化。它位于
Kernel（协议契约）之上、Access（外部边界）之下，只消费协议契约，不修改协议定义。

## 未来职责范围（讨论性文档，均为未来工作）

**Agent Loop Controller（循环控制器）**
- 协调模型请求、消息处理与工具执行；控制执行周期；
- 管理"模型响应 → 工具调用 → 结果回传 → 下一次模型请求"的转换
  （对应 cross-protocol.test.ts 验证过的会话续传契约）；
- 处理续传与终止条件（依据 Model Protocol 的 finishReason：tool_call → 继续；
  stop → 结束；continued → 续传；interrupted/failed → 恢复或退出）。

**Context Management（上下文管理）**
- 管理多轮会话上下文；跟踪上下文增长与模型 contextWindowTokens 的逼近；
- 决定何时需要压缩、摘要或重组；长会话中保持重要信息。

**Context Compression（上下文压缩）**
- 压缩策略：虚拟裁剪 / 滚动摘要 / 头部折叠（myProject/framework、other/kernel
  已有实现先例可参照）；token 阈值与可配置参数（CompactionOptions 形态）；
- 信息保留与防丢失：锚点锁定、文件账本；可复用的压缩模板与稳定结构。

**Protocol Template Assembly（协议模板组装）**
- 管理可复用的消息模板、工具相关模板与会话模板；
- 提供稳定结构以提升一致性与缓存命中（前缀稳定性）。

**Token and Context Statistics（用量与上下文统计）**
- 跟踪 token 消耗与上下文使用（数据源：ModelResponse.usage 的统一用量结构）；
- 支持可配置阈值；向其他内部能力提供可复用统计与参数。

**Caching and Deduplication（缓存与去重）**
- 减少重复提示内容；前缀缓存与重复上下文优化；
- 稳定模板结构提升缓存命中（依据：Message/Tool 定义的确定性结构使前缀可指纹化）。

## 与现有实现的关系

myProject/framework 与 myProject/other 中已有上述部分职责的历史实现
（compaction、reasonix、cache-layers、agent-factory 等，见
FRAMEWORK-RESPONSIBILITY-AUDIT.md）。framework2 的 Orchestration 未来建设时
应基于协议契约重新审视这些实现，而不是直接复制——本任务不做任何迁移或重写
（规格 §15.12：不做无关重构）。

## 明确不在本任务范围

以上全部能力的 TypeScript 抽象与实现、循环依赖管理、任务治理、安全治理、
调度与委派（规格 §3 禁止清单）。
