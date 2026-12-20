# listf 合规与测试报告（COMPLIANCE）

移植对象：**Broot v1.63.0**（commit `2dbcad643002ce44b96eabec5201b9ba7aecb5ea`，MIT，© 2018 Canop）。
沙箱环境：`git` 可用，但**无 `cargo`/`rustc`**，**无法编译/运行 Broot 二进制**。

## §10.5 验证范围说明（重要）

由于沙箱无法运行 Broot 本体，本移植采取**源码级行为对照**验证，而非二进制对比：

1. 算法实现逐条对照 Broot 真实源码（`/tmp/broot` 已 clone 固定版本），关键函数与数据结构一一对应（见 `README.md` 第 1 节映射表）。
2. 测试套件 `tests/listf.test.mts` 中的每一条断言，都复现 Broot 的**可观察行为**（如 `unlisted` 标记、轮询预算、`.gitignore` 自身可见性、`sort=size` 仅单层、Git 状态拆分等），而不是仅让测试通过。
3. 无法做但已在代码注释中标注的「二进制级」验证项：Broot 内部 `gix` 库的极个别边界（如 rename 检测的 `R` 状态码细节、`conflicted` 的合并状态判定），本实现用 `git status --porcelain` 等价语义覆盖，已在 `src/git.ts` 注明。

> 若需要在 CI 中做二进制级回归，需在具备 Rust 工具链的环境中：`git clone Broot@v1.63.0` 构建后，对相同 fixture 目录对比 `broot --out=...` 与 listf 的文本/结构化输出。

---

## 算法忠实度记录（port, don't reinvent）

| 算法 | Broot 行为 | listf 实现 | 状态 |
|---|---|---|---|
| **轮询 BFS 遍历** | `open_dirs` / `next_level_dirs` 两个队列交替，每次只枚举每个目录的「下一个」未处理子节点 | `src/listf.ts` 阶段 A，同款双队列 + `nextChildIdx` | ✅ 移植 |
| **unlisted 标记** | `children.len() - next_child_idx` | `flatten` 中 `fullChildCount - childIds.length` | ✅ 移植 |
| **预算最优值** | `optimal = pattern.has_real_scores() ? 10*targeted : targeted` | `optimal = pattern ? 10*limit : limit` | ✅ 移植 |
| **NOT_LONG 提前停止** | 耗时 > 200ms 且达 `targeted` 即停 | `Date.now()-start > 200ms && nbLinesOk>=limit` | ✅ 移植 |
| **!trim_root** | 根的直接子项始终完整列出 | `allowBreak = dir.depth>0 \|\| trimRoot` | ✅ 移植 |
| **gitignore 语义** | `ignore` crate：`.gitignore`/`.ignore`/`.git/info/exclude`/全局；否定 `!`、目录 `/`、逐目录作用域、锚定 `/` | `src/ignore.ts` 等价实现（逐规则按 baseDir 作用域匹配） | ✅ 移植 |
| **Git 状态** | `gix`（TreeGitStatus）按工作区/暂存区分；聚合到祖先目录 | `src/git.ts`（`git status --porcelain -uall --ignored=matching`，双字符状态码拆分 + 向上聚合） | ✅ 等价 |
| **Sort + prevent_deep_display** | count/date/size 仅显示一层 | `effectiveMaxDepth = oneLevel ? 1 : maxDepth` | ✅ 移植 |
| **FileSum** | 仅对「已收集到的子节点」求和；未完整则为 partial | `src/stats.ts`（后序，基于已枚举子节点） | ✅ 移植 |

### 与 Broot 的已知差异（如实记录，未擅自「简化」）

- **Git 后端**：Broot 用 `gix`（libgit2）；listf 用 `git` CLI 取得等价 `--porcelain` 输出。语义一致（双字符 X/Y 状态码拆分、untracked/ignored 双字符、rename `R`、conflict `U`）。性能与 `gix` 缓存（`TS_CACHE_MX`）不同，但对 Agent 浏览场景等价。
- **内容搜索（全文本 grep）**：不在本移植范围内（任务明确排除），故 `gather_lines` 中「并行读取子目录」分支被省略——这**不影响**目录浏览的轮询/裁剪语义。
- **终端 UI / 滚动 / 折叠交互**：Broot 的 `viewport.rs` 分页与交互不在范围内；listf 直接输出扁平 `TreeLine[]`，由 Agent/前端决定如何渲染折叠。

---

## 框架改动说明（最小化）

仅一处与工具集相关的改动，具备跨工具公共价值（listf 是只读浏览工具，应在只读模式下可用）：

- `agent/src/modes.ts`：`READ_ONLY_TOOLS` 增加 `"listf"`，并在 default/plan/review 三种模式的 systemPrompt 文案中补充 `listf`。
- `agent/src/tools/index.ts`：`createCodingTools` 注册 `createListfTool`（与 `createLsTool` 同款约定），**未改动**现有工具的加载机制。

未改动 `/framework`（四层框架）的任何代码、未改动其他工具的业务逻辑。

---

## 测试结果

运行方式（需 Node ≥ 22，开启类型擦除）：

```bash
node --experimental-strip-types agent/src/tools/listf/tests/listf.test.mts
```

覆盖用例（共 38 条，全部通过）：

1. 基础树 + 层级深度（`max_depth`）
2. 隐藏文件默认隐藏；`showHidden` 打开
3. `onlyDirs` 仅目录
4. `.gitignore` 忽略 + 自身可见性（点文件默认隐藏）+ 否定 `!keep.log` + `build/`
5. Git 状态（工作区修改 / 未跟踪），`.git` 始终跳过
6. 名称过滤：子串 / 正则 / 保留祖先路径
7. 排序：`typeDirsFirst` / `typeDirsLast` / `sort=size` 单层（`prevent_deep_display`）
8. 预算裁剪：`unlisted` 标记、`scanned=false`、受 `limit` 约束、`!trim_root` 保根子项、报告 `complete=false`
9. 元数据：`showSizes` / `showCounts`（递归计数）/ `showDates`
10. `bin.ts` 作为唯一 Agent 入口的形状（`name`/`label`/`parameters`/`execute` 返回 `AgentToolResult`）

最后运行：`38 通过 / 0 失败`。
