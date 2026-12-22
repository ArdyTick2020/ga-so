# Write 合规与映射说明

## 上游来源（钉选）

| 来源 | repo / commit | 授权 | 角色 |
|---|---|---|---|
| Pi coding-agent write.ts | earendil-works/pi @ `0e3a2b51a152dfcd348be1abfb057ecfe44f9ac8`（main, 2026-12-22） | MIT | 写入流程（父目录创建、整档覆盖）、abort 检查点纪律（原注释要义转述保留）、结果文案形态 |
| Pi coding-agent file-mutation-queue.ts | 同上 | MIT | 同文件变更串行化：realpath 规范键、登记串行化、失败释放、自清理、win32 大小写归一（getPathComparisonKey 同 Pi utils/paths.ts） |
| 既有实现 | agent/src/tools/write.ts + framework/foundation/cache.ts（本仓既有） | 本仓 | resolvePath（含 ~）、写后 invalidate、中文成功文案与 details（path/bytes/lines） |

## 源 → 实现映射

| 上游概念 | 本工具落点 |
|---|---|
| Pi `defaultWriteOperations`（writeFile utf-8 + mkdir recursive） | `src/write-core.ts`：`fsp.mkdir(dir,{recursive:true})` → `fsp.writeFile(file, content, "utf-8")`（整档覆盖；无 operations 注入面，仅本地实现） |
| Pi `resolveToCwd(path, ctx.cwd)` | 既有 `resolvePath`（本仓，含 ~ 展开）——保留既有路径语义而非换 Pi 的 path-utils 候选拼写机制（那是 readCandidates 服务于截断/错名恢复，write 不需要） |
| Pi `withFileMutationQueue`（单路径） | `src/file-mutation-queue.ts` `withFileMutationQueue`（核心移植：registrationQueue 串行登记、per-key chained promise、realpath/ENOENT 回退词法键、finally 释放与按队尾自清理、win32 小写化） |
| Pi `withFileMutationQueues`（多路径变体） | **不移植**：其存在理由是 Pi edit 工具的候选路径拼写选择（readCandidates 在 fn 内选档）。本任务 read+write 范围内无第二个需要多键事务的写者（read 只读不入队，为 edit 预留被任务书明文禁止）——「存在才抽象」判定：不移植多键 API、不提升到 Foundation |
| Pi abort 纪律（await 后 throwIfAborted；不用监听器 reject 以免提前释锁） | `write-core.ts` 三检查点；註解保留原理由要义 |
| Pi 成功讯息 `Successfully wrote to ${path}` | 沿用既有中文 `已写入 ${file}（N 行，M 字节）` + details（在案保留项） |

## 与既有 write 的行为变更（逐项）

保留：参数（path/content）、resolvePath 与 ~ 语义、父目录自动创建、
整档覆盖、写后 `cache.invalidate(file)`、成功文案格式、details 三字段。

变更（有意，皆为缺陷修复或并发保障）：
1. **同文件串行化**（核心新增）：既有版并发写同一文件靠 OS 时序（可交错/撕裂）；
   新版 per-file 队列确定性执行；不同文件保持并行。实测：20 并发同档写入最终内容
   恒等于某次完整写入。
2. **并实行失效时机强化**：`invalidate` 置于最终 abort 检查之前（既有版为写后
   同步执行，语义相同位置等价；新版在 abort 检查点之间明确保障「盘变必失效」）。
3. **错误明确化**：目标为目录/父路径为档案/权限不足/磁盘满/NUL 路径均映射为
   中文明确错误（既有版裸抛 OS 错误）。失败不修改原档案（测试实测）。
4. **参数校验**：path 非字串/空白、content 非字串明确报错（既有版行为未定，视 JS 运行时而定）。
5. **异步执行**：由同步 fs 改为 async fs/promises（与队列/abort 模型相容；
   Agent 工具 execute 本即 async）。

## 队列归属判定（最小抽象记录）

Pi 中 queue 居工具同层多工具共享（write + edit）。本任务仅 write 是真实写者
（read 不变异），且任务书禁止为 edit 预留——故队列留 `write/src/` 内、
不提升 Framework 层。将来若 edit 工具加入且需要同队列，再依「存在才抽象」
从真实的两个消费者出发提升（届时多键变体亦需重新评估）。

## 未实现项与理由

- 原子写（temp+rename）：任务书「实际需要时再决定」；上游与既有版均非原子，
  且 rename 破坏 symlink 穿透与 inode 既有语义——不做（记录于 README）。
- 多路径事务队列：见上映射表（为 edit 服务，范围内不存在）。
- fsync 刷盘：不承诺（与上游一致）；进程内一致性由队列保证。
