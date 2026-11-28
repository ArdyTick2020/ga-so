# vendor/reasonix — 参考源码归档（只读，不被 src 引用）

本目录存放从上游 `esengine/DeepSeek-Reasonix` **v1 分支（TypeScript 版）** 抽取的上下文缓存/压缩相关源文件，仅作为 mini-pi 移植思路的对照蓝本。

## 来源
- 仓库：https://github.com/esengine/DeepSeek-Reasonix （MIT，见 `reference/LICENSE`）
- 分支：`v1`（TS 原型；`main-v2` 为 Go 重构版，未采用）
- 抽取时间：2026-11-23

## 目录
- `reference/memory/runtime.ts` — 三层蓝本：`ImmutablePrefix`（冻结前缀+指纹）、`AppendOnlyLog`（追加日志）、`VolatileScratch`（草稿区）
- `reference/context-manager.ts` — fold 双阈值决策、尾部预算、折叠经济性判断
- `reference/loop/shrink.ts` — 超长工具结果/参数收缩
- `reference/loop/force-summary.ts` — 硬阈值强制摘要
- `reference/loop/reasoning-retention.ts` — 历史 reasoning 保留/剔除规则
- `reference/loop/thinking.ts` — 思考块相关辅助
- `reference/core-utils/compaction.ts` — 摘要标记常量

## 边界（重要）
- 这些文件**保持上游原样**，存在对上游自有类型（`ChatMessage`/`ToolSpec`/`DeepSeekClient`/telemetry）的依赖，**不能直接 import 到 `src/`**。
- mini-pi 的落地实现位于 `src/cache-layers.ts` 与 `src/compaction.ts`，类型对接本仓库 vendor 的 `AgentMessage` / `Model` / `StreamFn`。
- 移植只取：前缀指纹稳定、append-only、虚拟裁剪、双阈值折叠、同模型思考保留；不引入上游 TUI / MCP / 多渠道 / DeepSeek 专有计费逻辑。
