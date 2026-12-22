# Grep & Glob 迁移总报告（任务书 §10 交付清单）

执行位置（按用户修正约定）：代码全部置于 `myProject/`，不改 `agent/` 与 `framework` 既有装配：
`myProject/tools/grep/`、`myProject/tools/glob/`（结构对齐既有 `myProject/tools/listf/`）。
任务书原文所指 `agent/tools/grep|glob` 与 `framework` 目标目录，本次按用户「同样放在 myProject 中」的明确指令落地，登记点见 §9。

## 1. Framework 四层架构分析（已通读）

| 层 | 目录（`myProject/framework/`） | 职责 | 与本次两工具的关系 |
|---|---|---|---|
| Access 接入层 | `access/`（agent-lifecycle、api-server、main、server、pi-agent） | 对外生命周期与 HTTP/SSE 入口 | 不改动；工具经 `execute(id, params, signal, onUpdate)` 协议接入 |
| Orchestration 编排层 | `orchestration/agent-factory.ts` | `buildAgent` 组装运行时 | 不改动 |
| Kernel 内核层 | `kernel/`（tools 注册表、tool-runner、modes、sandbox、mcp、compaction、reasonix 等） | 工具工厂与执行语义（超时重试、只读模式过滤） | 不改动；既有 6 工具工厂同款 `createXTool(cwd)` 约定，两工具同款实现 |
| Foundation 基础层 | `foundation/`（fs-utils、cache、persistence、trust、stats、retry、日志/模型） | 稳定公共能力 | `resolvePath/assertExists/truncate` 复用 `myProject/utils/fs-utils.ts`（既有公共层） |

既有工具协议要点：`AgentTool<Params>` 含 `name/label/description/parameters(JSON Schema 形态)/execute`；结果为 `AgentToolResult{content:[{type:"text"}],details}`；取消走框架透传 `AbortSignal`（同 bash 工具）。

## 2. 上游版本固定（克隆核验）

| 上游 | 版本/Commit | 许可 | 本次采用面 |
|---|---|---|---|
| ripgrep | 15.1.0 / `af60c2de9d85e7f3d81c78601669468cf02dabab` | Unlicense/MIT | crates/searcher、crates/ignore、default_types |
| RE2JS | `56070750ce66944821f802cf4b5cf14408a073ba`（pkg 2.11.0） | MIT | 引擎本体原样内嵌 `grep/src/re2js/`（30 文件 + LICENSE） |
| fast-glob | 3.3.3 / `48687898dd26d4e935a0e5ecf6720e7c5aeac15d` | MIT | settings 默认值、tasks 模型、三执行方式、micromatch 语义 |

## 3. 模块映射（摘要；全表见各工具 README/COMPLIANCE）

- glob：`settings.ts→abc.ts默认值`、`managers/tasks.ts→glob.ts任务`、`utils/pattern.ts+matchers→glob-match.ts`、`readers/*→glob.ts双遍历`。
- grep：`searcher→grep.ts`、`ignore→src/ignore.ts`、`globset子集→src/filter-glob.ts`、`default_types子集→src/file-types.ts`、`RE2JS→src/re2js/* + src/re2-adapter.ts`。

## 4. 公共能力抽象说明（结论：零新增）

分析后判定**无需新增任何 Framework 公共抽象**：① 文件路径/截断已有公共实现（`myProject/utils/fs-utils.ts`）；② 两工具的匹配与遍历各为专属内核，强行合并将违反任务书 §6 独立性（且 grep 侧只需要过滤子集而非完整 glob 引擎）；③ listf 的忽略实现已验证但语义面不同（无 `.rgignore`/require_git），grep 维护适配副本。若未来需要装配注册，仅需在既有注册表加两行（`createGrepTool/createGlobTool`），本次按用户约束未动。

## 5. 职责边界落地

- glob 只回答路径模式问题（含自有编译器，独立于 grep）；grep 只做内容搜索（过滤子集匹配器 ≠ glob 引擎；从不 import glob 的 bin.ts 或编译器；无循环依赖）。
- 每工具 `bin.ts` 为唯一 Agent 入口（轻量协议适配），`abc.ts` 固定文件名只放私有接口/模型，无算法；`src/*` 为私有实现。

## 6. 参数与默认值总表

见各工具 README 第 2 节。全参数均有实现与合法性校验（未知 fileType、越界数值、空 pattern、模式超限均抛明确错误）；`timeout`/`maxResults`/`maxDepth` 为 Agent 护栏新增项（默认值与上限见 README）。

## 7. 测试汇总（本机实测）

| 套件 | 用例 | 结果 | 运行命令 |
|---|---|---|---|
| glob | 15 | 15 通过 / 0 失败 | `node --experimental-strip-types myProject/tools/glob/tests/glob.test.mts` |
| grep | 16 | 16 通过 / 0 失败 | `node --experimental-strip-types myProject/tools/grep/tests/grep.test.mts` |
| listf 冒烟（回归） | — | 入口执行正常（8 条目@临时夹具） | bin.ts 直接调用 |
| 既有 agent grep 工具（回归） | — | 正常返回（未受影响） | 直接调用 `agent/src/tools/grep.ts` |
| agent 全量 smoke | — | **未能运行**：沙箱无 `agent/node_modules` 且 `npm ci` 网络受限（`partial-json` 等依赖无法安装） | 与本次改动无关（git 变更面为零），留待完整环境执行 `npm run smoke` |
| 类型检查 | — | 两工具仅剩与既有 6 工具及 listf 同类的 `parameters.type` 基线错误 2 处（框架已知状态）；vendor 的 SDK 缺失错误为既有 | `tsc -p`（完整 agent paths 映射） |

集成覆盖（§8.4）：注册形状契约、参数校验、正常/错误返回、结果格式、预置 AbortSignal 取消、连续与三路并发调用、大量结果截断、listf→grep 组合链路。

## 8. 实际修改文件清单

**全部为新增，零修改既有文件**（`git status` 确认仅两棵新目录）：

- `myProject/tools/glob/`：`abc.ts`、`bin.ts`、`src/glob-match.ts`、`src/glob.ts`、`README.md`、`COMPLIANCE.md`、`tests/glob.test.mts`
- `myProject/tools/grep/`：`abc.ts`、`bin.ts`、`src/re2-adapter.ts`、`src/grep.ts`、`src/ignore.ts`、`src/filter-glob.ts`、`src/file-types.ts`、`src/re2js/*`（30 个内嵌 JS + LICENSE）、`README.md`、`COMPLIANCE.md`、`tests/grep.test.mts`
- `myProject/tools/GREP-GLOB-MIGRATION-REPORT.md`：本报告

## 9. 登记接入点（本次未应用，按用户约束）

在 `agent/src/tools/index.ts`（或 framework 对应注册表）按既有约定登记即可，形如 `createGrepTool(cwd)` 替换/并存旧 grep、`createGlobTool(cwd)` 新增，并按需把 `glob` 加入只读模式工具集。本轮未改装配面，待用户决定生效时点。

## 10. 最终验收清单

- [x] 阅读既有四层架构与 listf 实现后再开发（§9 步骤 1–2）
- [x] 固定上游版本与 Commit 并完成源码对照（步骤 3–4）
- [x] 迁移映射表、参数表、职责边界（步骤 5–6，见各 README/COMPLIANCE）
- [x] glob 先行实现并测通（步骤 7–8；两工具均未触发框架改动）
- [x] grep 含 RE2JS 线性引擎接入与明确报错（步骤 9–10）
- [x] Agent 真实链集成测试与并发/取消（步骤 11）
- [x] 原有工具回归冒烟；agent 全量 smoke 受沙箱依赖限制未跑（如实标注）
- [x] 已完成/未完成与上游差异逐项记录，未实现项未标记完成
- [x] 测试结果与实际文件清单如实（本报告）
- [ ] 装配注册生效（待批准，见 §9）
