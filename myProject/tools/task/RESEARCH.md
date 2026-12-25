# Task 工具群 源码研究与阶段验收记录

依据 propmt-5（Task Tools Group）。代码位于 `myProject/tools/task/`。

## 阶段一：现有项目审查（审计完成，未改代码）

### 架构与可复用能力（实测）

- **工具契约**：`AgentTool`（`@earendil-works/pi-agent-core`），工厂
  `createXxxTool(...)` 返回 `{name, label, description, parameters, execute(id, params, signal?, onUpdate?)}`；
  模型层注册点 `framework/kernel/tools/index.ts:createCodingTools`，
  编排层 `orchestration/agent-factory.ts`（agent/ 应用镜像同款）。
- **执行链**：`kernel/tool-runner.ts wrapTool` 包裹全部工具——默认 60s 超时并以
  独立 AbortController 联动调用方 signal；`write/edit/bash` 为 mutating（信任闸门，
  无瞬态重试），其余工具失败时对瞬态错误正则命中者最多再试 2 次。
  → 约束：ask/approval 的等待型操作必须在 60s 内收口（默认 30s、上限 55s），
  错误文本避免误命中瞬态正则（`ETIMEDOUT/ECONNRESET` 等）除非确实瞬态。
- **沙箱**：`kernel/sandbox.ts guardToolsSandbox`（sandboxRoot 启用时生效）只检
  params 的 `path/file/cwd` 三个键：解析后必须位于工作区根内，`~` 与 `..` 片段、
  bash 命令绝对路径一并拦截。本工具群 params 不使用这三个键名（artifact 的文件
  引用例外：命名 `path` 正为借沙箱天然强制工作区内引用，见阶段三）。
- **取消机制**：全链路 `AbortSignal` 传递（wrapTool 每调用 an 独立 controller，
  超时/调用方取消都汇入之）；无既有"按任务取消注册表"，本工具群在工具内建线
  （§5.14 要求），不改框架。
- **持久化既有模式**：`foundation/persistence.ts SessionStore`（会话 JSONL，
  tmp+rename 原子写、快照修剪）与 `kernel/task-checkpoint.ts TaskCheckpointStore`
  （单任务检查点 JSON，tmp+rename 原子写；**重启时 running→interrupted**）。
  本工具群存储沿用同一原子写模式，但为多任务多集合文档存储（SessionStore 是会话
  消息专用，不可直复用作任务记录存储）；单任务检查点机制与本工具群的
  checkpoint/recovery 分工共存、不互相改写（见 COMPLIANCE.md）。
- **日志/统计既有**：`foundation/ai-logger.ts`（宿主 AI 执行日志）与
  `foundation/stats.ts StatsLogger`（每轮 token 用量 jsonl）。本工具群 log 是
  任务域结构化事件日志（不同所有权），observability 聚合任务域记录；
  token 指标任务域无真实数据来源（StatsLogger 属轮次维度、不与 taskId 关联），
  故 observability 中 token 类指标如实 unavailable。
- **委派机制缺口（实测）**：全仓无 subagent/delegate/spawn agent 机制
  （grep 仅命中主 `new Agent({...})` 装配点）。按 §5.8「必须复用现有机制、
  不支持须明示」：delegate 的实际执行经宿主注入的 `subagentRunner` 回调；
  未注入时返回明确的 unsupported 错误，绝不模拟成功。任务记录/深度/循环防护
  与工具限制校验仍在 delegate 内真实实现。

### 隔离设计前提（服务 §3.2/§12）

数据目录默认置于工作区之外（`<homedir>/.task-tools/<rootHash>/` 或宿主显式
`dataDir`），使沙箱的 path 校验天然阻断 Agent 经 read/write 触达内部数据文件；
skills 之外再以参数名纪律（不用 `path/file/cwd` 暴露存储路径）与"可信通道"
设计（ask 回答 / approval 裁决只能经宿主 API 写入，Agent 无对应工具）构成
三层隔离。隔离测试见 `tests/isolation.test.mts`（用真实 guardToolsSandbox + read/write 工具验证）。

## 阶段二：开源源码研究（实测 clone，按 commit 钉选）

| 来源 | Commit | 许可证 | 研究的真实文件 | 结论（可移植/不可移植） |
|---|---|---|---|---|
| sindresorhus/p-retry | ac3c4cd (v9.0.0) | MIT | `index.js`, `index.d.ts` | 延迟公式 `minTimeout*factor^(attempt-1)`、`randomize`、`AbortError` 解包纪律（调用方取消原因优先于操作错误）、`onFailedAttempt` 上下文。无状态库，公式与分类纪律可移植；其"对任意 fn 执行"的形态落为本工具宿主 API `executeWithRetry`（非 Agent 参数面） |
| sindresorhus/p-queue | 7f272ab (v10.0.0) | MIT | `source/index.ts` | 并发上限 + 按操作 timeout（超时以 signal 通知 fn；fn 不理 signal 时底层仍在跑——与 §5.13 诚实性要求一致）。调度（pick next/claim/lease）逻辑可移植为规则；不引入队列运行时作为 Agent 主循环（§5.10 禁接管主循环） |
| langchain-ai/langgraphjs | 3adc741 | MIT | `libs/checkpoint/src/base.ts`、`libs/langgraph/src/**` | 检查点三元组 `(thread_id, checkpoint_id, parent_checkpoint_id)`、状态通道值快照 + metadata（source/step）、serde 与存储分离。可移植：三元组谱系 + 任意 JSON 状态快照；不移植 Pregel 图引擎 |
| temporalio/sdk-typescript | 6f35fd2 | MIT | `packages/common/src/retry-policy.ts`, `failure.ts` | RetryPolicy 字段（initialInterval/backoffCoefficient/maximumInterval/maximumAttempts/nonRetryableErrorTypes）及校验规则（系数>0、次数有限）；超时/取消作用域语义（deadline 传播）。字段与校验可移植；服务端/Worker 运行时不引入 |
| mastra-ai/mastra | 7217233 | MIT (Apache-2.0 混用以各包 LICENSE 为准，本工具不引代码) | `mastracode/factory/src/tools/approval-tools.ts`、ask-user/task-tools 参考页 | 审批"认领权"语义：决定权先认领、两答案不可双重恢复（「Takes the right to answer a paused call」）；gate/resume 双通道区分。认领-单次语义可移植；其 suspension 注册表/Runtime 不引入 |
| anomalyco/opencode | 09ff3e1 (core) | MIT | `packages/core/src/tool/plugin/{todo,question}.ts`、`packages/core/src/permission.ts` | todowrite：整表替换语义 + 状态枚举 + permission 前置校验；question：多问、`multiple` 多选、自动自定义回答、取消异常类型；permission reply once/always/reject → 本工具只取 once 等价（单次+失效），不移植 always 持久授权（安全面收敛，见 COMPLIANCE） |
| vercel/ai | b8fbc9d | Apache-2.0 | `packages/ai/src/types/`（tool 定义与执行选项） | 工具 execute 选项含 `abortSignal` 的贯穿模式（与本仓 wrapTool 一致）；无任务域状态机可移植，如实仅作交互约定参考 |
| inngest/inngest-js | 7f6f22e | MIT（SDK） | `packages/inngest/src/components/*`（step memoization） | step 结果按 id 备忘、重放直接返回已存结果（执行去重的心智模型）；服务端编排/事件注入不引入。幂等实现落为本地记录 + 指纹 + 结果引用 |

## 阶段三：实现映射（OSS 概念 → 本工具群落点）

| 子工具 | 参考来源（真实 commit 见上表） | 采纳的概念 | 落点与调整 |
|---|---|---|---|
| retry | p-retry ac3c4cd / temporal 6f35fd2 | 退避公式 `min(initial*coeff^(attempt-1), maxDelay)`、jitter none/full/equal、nonRetryableKinds、attempt 含首次 | `src/control.ts` `computeRetryDelay/planRetry`；jitter 用可注入 rand（测试确定性）；无 onFailedAttempt 钩子（记录面替代） |
| schedule | p-queue 7f272ab | 并发上限、超时作用域、任务可重入性 | `runSchedule` next/claim/release/queue；claim=租约+并发帽，不接管主循环 |
| checkpoint | langgraphjs 3adc741 | (checkpoint_id, parent_checkpoint_id) 谱系 + 任意 JSON 状态快照 + 完整性 | `src/persist.ts` 检查点链、sha256 完整性、恢复还原上下文/待办 |
| recovery | temporal 6f35fd2 | RetryPolicy 上限字段、失败重放前置检查 | `evaluateRecovery`：依赖/取消/次数上限/审批/检查点五类前置；failed→pending 仅内部通道 |
| idempotency | inngest 7f6f22e | step 结果按 id 备忘、重放返回已存结果 | 幂等记录+指纹+resultRef（不虚构载荷）；unknown 人工裁定；TTL 回收 |
| definition/todo | opencode 09ff3e1 todowrite | 状态枚举+replace 语义 | 本工具采用逐条+批量混合（保留历史），标题去重+配额 |
| ask | opencode 09ff3e1 question | 多问/多选/自定义/取消 | 问题校验（1..20、选项唯一）、wait 长轮询≤55s、超时→timed_out |
| approval | mastra 7217233 / opencode permission | 认领权语义（decision 权先认领）、once 等价 | claim-once（二次裁决 already-decided）、参数指纹绑定、单次消费；不移植 always 持久授权 |
| 委派 | 全仓审计（无现成机制） | — | 宿主注入 runner；深度帽沿委派链继承、祖先同目标同 Agent 环检测、unsupported 诚实上报 |

许可证：全部参考仓库为 MIT/Apache-2.0；本工具群为独立实现，未复制任何上游代码文件（研究仅读源码总结概念），故无许可证传染。

## 阶段四：验收结果

- 单元/集成/隔离/稳定性 8 套 **331/331 全绿**（明细见 README「测试」表；`node --experimental-strip-types tests/*.test.mts` 可复跑）。
- 类型检查：strict 模式 `myProject/tools/task/**` + `myProject/shares/**` **0 错误**。
- 实现期修正的真实缺陷（测试驱动发现）：waitFor/unref 定时器导致事件循环提前退出（悬挂）；deadline 先置 failed 后 abort 导致超时信号永不触发；sleepAbortable unref 同类问题；委派限额未沿链继承；ask/approval get 缺惰性过期；惰性过期「先改后抛」不落盘；executeWithRetry 幂等参数为死代码（已接真实幂等门）。
- 框架侧加固（工作区可见、不在本提交范围）：`myProject/framework/kernel/sandbox.ts` assertInside 增加 realpath 复核（工作区内软链指向区外时拒绝），isolation 测试同时覆盖工具内侧等价实现。

## 阶段五：诚实差距

见 `README.md`「诚实差距」8 条（子 Agent 机制缺失→unsupported；token 指标 unavailable；多实例 last-write-wins；委派单层执行；无自动 GC；幂等门≠Exactly-Once；signal≠已停止；等待窗≤55s）。
