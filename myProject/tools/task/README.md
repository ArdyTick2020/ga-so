# Task Tools Group（任务域工具群，20 子工具）

对应 `propmt-5.txt` 的交付实现。形态与 pfetch 工具群一致：`abc.ts` 为群内固定契约文件，`bin.ts` 是 Agent 的唯一入口，私有实现在 `src/`，每个子工具另有薄入口子目录（`<sub>/index.ts` 仅重导出工厂，不注册任何工具）。

- **契约**：`abc.ts` — TaskError（kind/retryable/needsUser/recoverable/sideEffect）、Clock/IdGen、状态机 `LEGAL_TRANSITIONS`、全部记录类型、`fingerprintOf`、`ok()`。
- **入口**：`bin.ts` — 20 个 `createXxxTool(options?)` + `createTaskTools(options)`（共享同一 store 的组装）+ `createTaskStore(options)`。**不含**任何内部对象、宿主可信通道函数。
- **实现**：`src/util.ts`（参数读写/脱敏/分页/稳定序列化）、`src/store.ts`（TaskStore：单文档 JSON、tmp+rename 原子落盘、串行写链、损坏隔离、重启扫描、abort 注册表、waitFor）、`src/state.ts`（definition/todo/status/context）、`src/control.ts`（cancellation/timeout/retry/idempotency + 宿主 `executeWithRetry`）、`src/persist.ts`（checkpoint/recovery/artifact + readiness 评估）、`src/orchestrate.ts`（dependency/branch/schedule/delegate）、`src/interact.ts`（ask/approval + 宿主 `submitUserAnswer`/`decideApproval`）、`src/observe.ts`（log/progress/observability）。
- **测试**：`tests/*.test.mts` — 8 套 331 项，全绿（见「测试」）。
- **研究记录**：`RESEARCH.md` — 阶段一框架审计、阶段二 OSS 源码研究（按 commit 钉选）、实现映射、验收结果、诚实差距。

## 快速用法

```ts
import { createTaskTools, createTaskStore } from "./tools/task/bin.ts";

// 推荐：一个 store 承载全部 20 个工具（共享状态单一所有权）
const store = createTaskStore({ workspaceRoot: "/path/to/workspace" });
const tools = createTaskTools({ store });

// 可选：注入子 Agent 执行器（未注入时 task_delegate run 明确报 unsupported，不模拟成功）
const tools2 = createTaskTools({
  store,
  subagentRunner: async ({ goal, context, signal }) => ({ status: "completed", summary: "…" }),
});
```

注册进 Agent：在 `myProject/framework/orchestration/agent-factory.ts` 的工具装配处加入 `...Object.values(createTaskTools({ store }))`（与 read/write/pfetch 相同的注册路径）；数据目录默认 `<homedir>/.task-tools/<sha256(workspaceRoot) 前 12 位>/`，位于工作区之外。

## 20 个子工具：职责与 I/O

所有工具的输出均为 `ok(text, details)` 结构；错误统一 `TaskError`（kind ∈ invalid-params / not-found / conflict / invalid-transition / cycle / blocked / expired / already-decided / fingerprint-mismatch / unsupported / store-corrupt / timeout / cancelled / quota / permission / failed）。每个工具的 JSON Schema（parameters）即完整参数面；下表为职责与关键行为，`action` 为必选参数。

| 工具 | 职责 | action | 关键错误 | 副作用 |
|---|---|---|---|---|
| `task_definition` | 任务定义 CRUD 与版本化 | create/get/update/list | invalid-params/not-found/conflict（running 改定义需 `allowWhileRunning`） | 写任务定义 |
| `task_todo` | 待办 CRUD/批量/排序/历史/去重 | create/batch/setStatus/get/list/reorder/remove | conflict（标题去重）/invalid-params/not-found | 写待办+历史 |
| `task_status` | 状态机转换（乐观版本） | transition/get/history | invalid-transition/conflict（版本过期）/blocked（有未终子任务不可 completed） | 写状态+历史 |
| `task_context` | 任务上下文（写时脱敏、乐观版本） | set/get/deleteField/inheritFromParent | invalid-params/conflict/not-found | 写上下文 |
| `task_log` | 结构化日志：写自动脱敏、过滤分页、prune/clear | append/query/prune/clear | invalid-params（clear 须 confirm=true → permission） | 追加/删日志 |
| `task_progress` | 进度：todo 权重>子任务>手动覆盖>未知(null) | get/set/history | invalid-params（0..100 或 null） | 写覆盖值 |
| `task_observability` | 汇总/导出/trace/audit（仅真实数据） | summary/export/trace/audit | invalid-params/not-found | 只读（除惰性收敛） |
| `task_dependency` | 依赖边管理+环检测+就绪评估 | add/remove/listPre/listPost/chain/check/blockedReason/affectedBy | cycle（含路径）/conflict（重复）/not-found | 写依赖边 |
| `task_recovery` | 恢复：候选/计划/执行（failed→pending 仅内部通道） | candidates/plan/execute | blocked（依赖/取消/次数上限/审批/无检查点） | 复位状态、还原上下文 |
| `task_delegate` | 子任务委派（记录面）+ 经宿主执行器运行 | create/run/status/cancel | quota（深度）/cycle（祖先同目标同 Agent）/unsupported（无 runner） | 建子任务/运行 |
| `task_schedule` | 调度三阶段：next 建议 / claim 租约 / release | next/claim/release/queue | quota（并发上限）/conflict（已被领）/blocked（依赖）/permission（非所有者 release） | 写 claim |
| `task_branch` | 受限条件语言分支（无 eval/Function） | evaluate/validate | invalid-params（非法 op/深度>5）/blocked（无匹配无默认） | 只读 |
| `task_retry` | 重试决策记录（attempt 含首次） | plan/history/delay | invalid-params（策略越界） | 写决策记录 |
| `task_timeout` | 执行超时（set/clear/status/remainingForChild） | set/clear/status/remainingForChild | invalid-params/conflict（终态不可设） | 挂截止定时器 |
| `task_cancellation` | 取消：request≠confirm≠底层已停（honest） | request/status/confirm/failConfirm | conflict（终态/无请求） | 写取消状态+signal |
| `task_idempotency` | 幂等键：认领/完成/失败/未知裁定/TTL | check/begin/complete/fail/resolveUnknown/expire/list | conflict（并发/指纹/unknown）/invalid-params | 写幂等记录 |
| `task_checkpoint` | 检查点链+完整性哈希 | create/get/list/verify/remove/prune | store-corrupt（篡改）/not-found | 写检查点 |
| `task_artifact` | 产物元数据（sha256/size/版本），文件访问走既有框架工具 | register/get/list/update/verify/remove | permission（越界/软链逃逸）/not-found | 写产物记录 |
| `task_approval` | 审批：绑定操作+参数指纹、单次消费 | create/wait/consume/revoke/get/list | fingerprint-mismatch/already-decided/expired/blocked | 写审批记录 |
| `task_ask` | 询问：单选/多选/文本、长轮询、超时收敛 | create/wait/cancel/get/list | invalid-params/permission（伪造字段）/conflict | 写询问记录 |

**防伪造（接口层闸门）**：`task_ask`/`task_approval` 的所有 action 拒绝携带 `answers/answer/decision/approved/decide/decidedBy/answeredBy` 参数（kind=permission）。回答只能经宿主调用 `src/interact.ts` 的 `submitUserAnswer(store, {askId, answers})`；裁决只能经 `decideApproval(store, {approvalId, decision, decidedBy})`（认领语义：第二次裁决必 already-decided）。这两个函数**不在 bin.ts 导出**（`tests/isolation.test.mts` A3 验证）。

**取消语义（诚实性）**：`request` 只置 `requested` 并触发 AbortSignal；执行方须 `confirm`（收敛 cancelled）或 `failConfirm`（cancel-failed，底层可能仍在执行，须人工介入）。已产生的副作用不自动撤销。

**超时语义**：deadline 到期 → 先发 abort 信号再落 failed（`task.timeout` 日志）；底层不响应 signal 时可能仍在执行——工具输出如实标注。

**进度语义**：无 todo/子任务/覆盖时 `value=null, basis="unknown"`，绝不虚构百分比；`value=100%` 不等于成功（discrepancies 明示）。

**重试语义**：`attempt` 含首次执行；`maxAttempts` 为总尝试上限。宿主 helper `executeWithRetry(store, {taskId?, operation, policy, fn, signal?, idempotencyKey?, fingerprint?})`：带 key 时先过幂等门（并发重复 conflict、已完成重放 conflict+resultRef、失败可重认领）；这是防重复执行门，不是 Exactly-Once 保证。

**可观测性边界**：任务域无真实 Token 数据来源（框架 StatsLogger 按轮次记录、不与 taskId 关联），`observability summary.tokenUsage = { available: false, reason }`，其余指标全部来自真实记录。

## 数据与持久化

- **位置**：`<dataDir>/tasks.json`；默认 dataDir 在工作区外（`<homedir>/.task-tools/<rootHash>/`），Agent 的文件工具（read/ls/grep/glob/write 受 guardToolsSandbox 约束）从工作区内不可达。
- **布局**：单文档 JSON，`schemaVersion: 1`，集合：tasks/todos/logs/checkpoints/artifacts/dependencies/asks/approvals/idempotency/retryAttempts。
- **原子性**：每次变更 tmp 写+fsync+rename；写请求串行化（writeChain 合并写）。
- **损坏**：解析失败 → 原文件隔离为 `tasks.json.corrupt.<ts>`，以空文档启动（不静默丢数据）；`schemaVersion > 1` 拒绝启动（不猜测升级）。
- **重启扫描**：running→suspended（绝不把未完成任务标成功）；过期 claim 释放；过 deadline 非终态→failed；过期 ask→timed_out、审批→expired；幂等 in_progress→unknown（须人工 resolveUnknown）。存活的 deadline 重新挂定时器。
- **生命周期/清理**：checkpoint prune（keepLatest）、log prune/clear、idempotency expire（TTL）。todos/logs 随任务保留（无自动 GC，量级见诚实差距）。
- **并发**：单进程内 transact 串行化 + 乐观版本（statusVersion/todo version/context version）；多实例同 dataDir 为 last-write-wins（tmp+rename 保证文件始终完整可解析，不保证合并）——已知限制，见差距清单。

## 权限模型

1. **Agent 面**：只能经 bin.ts 的 20 个工厂产物；参数面无存储路径参数（artifact `path` 例外，且经 `resolveInsideRoot` + realpath 双重校验 confined 到工作区）。
2. **宿主可信通道**：ask 回答、approval 裁决、恢复的 failed→pending 状态出口（`allowTerminalExit` 仅 persist 内部）、取消确认——Agent 无对应工具入口。
3. **框架沙箱**：guardToolsSandbox 对 `path/file/cwd` 参数做根内校验；artifact 注册在工具内再做一层根内+realpath 校验（软链逃逸拒绝）。
4. **审批绑定**：`paramsFingerprint` 绑定操作参数，consume 时指纹不一致拒绝（fingerprint-mismatch）；单次消费（already-decided）。

## 测试

运行（Node ≥ 22.6，无需编译）：

```bash
for f in myProject/tools/task/tests/*.test.mts; do node --experimental-strip-types "$f"; done
```

| 套件 | 覆盖 | 结果 |
|---|---|---|
| state.test.mts | definition/todo/status/context 全参数矩阵 | 34/34 |
| control.test.mts | log/progress/observability/retry/timeout/cancel/idempotency | 53/53 |
| interact.test.mts | ask/approval 全流程+防伪造+过期 | 44/44 |
| persist.test.mts | checkpoint 链/完整性/恢复前置/artifact 路径安全 | 45/45 |
| orchestrate.test.mts | 依赖环/分支受限 DSL/调度三阶段/委派深度环 | 57/57 |
| isolation.test.mts | 导出面/工具间不互调/单一所有权/路径绕过/多实例隔离 | 25/25 |
| integration.test.mts | §10 十个跨工具场景 | 41/41 |
| stability.test.mts | 体量/并发/损坏/重启扫描/泄漏/有界性 | 32/32 |
| **合计** | | **331/331** |

## 构建结果

`npx tsc -p`（strict，ES2022，moduleResolution Bundler，`allowImportingTsExtensions`）：`myProject/tools/task/**` + `myProject/shares/**` **0 错误**。vendor 目录（agent/vendor）的既有错误为基线噪音，与本工具群无关。

## 诚实差距

1. **无子 Agent 执行器**：框架无现成 subagent 机制。`task_delegate run` 需宿主注入 `subagentRunner`；未注入时明确 unsupported，不模拟成功。
2. **Token 指标不可得**：observability 的 tokenUsage 恒为 `available:false`（数据源不存在），不虚构。
3. **多实例并发为 last-write-wins**：同 dataDir 双 TaskStore 不做文件锁；文件完整性由 tmp+rename 保证，但更新可能互相覆盖。单进程内并发安全。
4. **委派执行深度=1**：runner 只执行目标函数本身，不再递归调 Agent；多级委派需宿主在 runner 内自行组装（深度/环防护仍由本工具群强制）。
5. **日志/待办无自动 GC**：单文档 JSON 面向中低量级（万级条目内）；超大规模需外置存储（超出本阶段范围）。
6. **`executeWithRetry` 的幂等门不等于 Exactly-Once**：只防「同 key 并发重复」与「完成后重放」；fn 自身对外的副作用不受此控制。
7. **取消/超时的底层诚实性**：signal 发出 ≠ 底层已停止；confirm/failConfirm 语义要求执行方如实回报，工具输出均已标注。
8. **ask/approval 等待窗口 ≤55s**：受框架 wrapTool 60s 默认超时约束（长轮询到期返回 pending，可续等）；需要更久等待时宿主应轮询而非单次长挂。
