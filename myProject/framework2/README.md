# framework2 —— 三大核心协议（Model / Message / Tool）

propmt-7 任务的交付物：在固定四层架构下，对 Agent 系统的三个基础协议做正式设计、
定义与测试。**只实现三协议契约**；其余能力一律文档化，不建抽象。

## 四层架构（固定，不增删合并改名）

```
framework2/
├── foundation/            Foundation —— 三协议真实复用的最小公共基础
│   ├── json.ts            JsonValue 结构原语 + isJsonValue 结构守卫
│   └── identifier.ts      MessageId/ToolCallId/RequestId/ResponseId 关联键规范
├── kernel/                Kernel —— 三大协议契约（本任务唯一的正式实现）
│   ├── tool-protocol.ts   Tool Protocol：ToolDefinition / ToolCall / ToolResult
│   ├── message-protocol.ts Message Protocol：Message 判别联合 / 内容部件 / 会话
│   └── model-protocol.ts  Model Protocol：能力声明 / 请求 / 响应 / 流事件 / 用量 / 错误
├── orchestration/         仅 README.md（未来职责说明，规格禁止实现）
├── access/                仅 README.md（未来职责说明，规格禁止实现）
├── docs/                  协议规格文档 + 研究记录
│   ├── research.md        协议研究事实、采纳/不采纳判定、硬件思想映射（含来源）
│   ├── model-protocol.md  Model Protocol 规格与 Provider 映射表
│   ├── message-protocol.md Message Protocol 规格（角色/部件/关联/分界）
│   └── tool-protocol.md   Tool Protocol 规格（定义/调用/结果语义矩阵/映射表）
├── tests/                 契约测试（node:test，经 tsx 运行）
│   ├── foundation.test.ts / tool-protocol.test.ts / message-protocol.test.ts /
│   │   model-protocol.test.ts / cross-protocol.test.ts / types.test.ts
└── index.ts               公共导出面（Foundation + Kernel 全部契约类型）
```

## 三协议关系（依赖方向，无循环）

```
        Foundation（json / identifier）
        ▲            ▲            ▲
        │            │            │
   Tool Protocol ──► Message Protocol
        ▲            ▲
        └────────────┴── Model Protocol
```

- **Tool Protocol**（最底层协议）：工具定义、调用、执行结果——独立于 MCP 与任何
  Provider 语法（外部生态经适配器映射）；
- **Message Protocol**：导入 ToolCall/ToolCallId/ToolName，把工具交互表示为会话消息
  （system/developer/user/assistant/tool 判别联合 + 内容部件）；
- **Model Protocol**：导入 Message（请求输入/响应输出）与 ToolDefinition（请求工具），
  定义与 Provider 交互的统一契约（能力声明 → 请求 → 响应/流事件 → 用量/终止/错误）。

## 当前范围（规格 §13：四态区分）

| 状态 | 内容 |
|---|---|
| **已实现（本次）** | 三协议 TypeScript 契约 + Foundation 原语 + 契约测试（44 项）+ 全部文档 |
| **已正式规定（本次）** | Provider 映射边界与规则（docs/*.md 映射表）、扩展机制（providerExtra/能力位） |
| **仅未来计划（仅文档）** | Orchestration（循环控制/上下文管理/压缩/模板组装/统计/缓存）与 Access（入口/边界/传输）——见两层 README |
| **明确不在范围** | 任何 Provider/工具实现、MCP 集成、Agent Loop、治理/调度/重试等子系统（规格 §3 清单） |

## 设计原则（规格 §6 + 硬件思想映射，research §5）

统一而非同一（公共语义归一、差异经能力位/providerExtra/映射表保留）；最小化 LLM
生成负担（缺省由程序确定、参数 Schema 强约束、结构可预测）；强约束结构（判别联合
把语义规则编码为编译期不变量）；规整一致（关联键/判别键/扩展命名空间三协议统一）；
正交（每字段单一职责、无重复事实源）；显式语义（结构合法 ≠ 语义正确；空结果 ≠ 成功
推断）；无投机抽象（只有三协议真实需要的定义）。

## 验证命令

```bash
cd myProject
# 契约测试（44 项）
/tmp/t6env/node_modules/.bin/tsx --test framework2/tests/*.test.ts
# framework2 独立 strict 编译（0 错误）
/tmp/t6env/node_modules/.bin/tsc -p <strict-config>   # strict + Bundler + allowImportingTsExtensions
# 全量编译（含 framework2；tsconfig.json include 已加入 "framework2"）
/tmp/t6env/node_modules/.bin/tsc -p tsconfig.json --noEmit
```

与仓库其余部分的关系：不改 framework/、不改 tools/、不改既有行为；
唯一仓库级改动是 `tsconfig.json` 的 include 数组加入 `"framework2"`
（使项目编译覆盖新目录，与 propmt-6 加入 "other" 同一先例）。
