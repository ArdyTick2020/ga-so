# listf — Broot 目录浏览能力的 Agent 工具

> 移植自 **Broot v1.63.0**（commit `2dbcad643002ce44b96eabec5201b9ba7aecb5ea`，MIT License，© 2018 Canop）。
> 仅移植 Broot 的「目录浏览」能力，**不含** 文件编辑/删除/复制/移动/shell/内容搜索/终端 UI。

- 许可与版权：本目录内源文件均保留 Broot 的 MIT 许可证与版权声明（见各文件头）。
- 固定文件：`bin.ts`（唯一 Agent 入口）、`abc.ts`（开发者私有接口/类型/配置模型）。
- 算法实现（Agent 不可直接 import）：`src/ignore.ts`、`src/git.ts`、`src/sort.ts`、`src/stats.ts`、`src/config.ts`、`src/listf.ts`。

---

## 1. 能力映射（Broot 特性 → listf 实现）

| Broot 能力 | Broot 源码 | listf 实现 |
|---|---|---|
| 轮询式 BFS 树遍历（防饿死预算） | `tree_build/builder.rs::gather_lines` | `src/listf.ts` 阶段 A |
| `unlisted` 未列出标记（区分「折叠/未扫描」与「空」） | `builder.rs::make_tree_line` | `src/listf.ts` `flatten` 的 `unlisted` |
| 预算停止（optimal / NOT_LONG） | `builder.rs` | `src/listf.ts` 预算检查 |
| `!trim_root` 根直接子项始终完整 | `builder.rs` | `src/listf.ts` `allowBreak` |
| 过滤与忽略（`.gitignore`/`.ignore`/隐藏/仅目录） | `builder.rs::make_bline` + `git/ignore.rs` | `src/listf.ts` `readChildren` + `src/ignore.ts` |
| Git 文件状态（工作区/暂存区拆分） | `git/status_computer.rs`（gix） | `src/git.ts`（等价 `git status` CLI） |
| 排序（name/count/date/size/dirsFirst/dirsLast + 单层 prevent_deep_display） | `tree/sort.rs` | `src/sort.ts` |
| 文件汇总（FileSum：递归大小/计数，区分 full/partial） | `file_sum/sum_computation.rs` | `src/stats.ts` |
| 目录浏览参数（TreeOptions） | `tree/tree_options.rs` | `src/config.ts` + `abc.ts::ListfConfig` |

---

## 2. 参数映射（旧 listf / Broot TreeOptions → `ListfParams`）

| 旧 listf | Broot TreeOptions | `ListfParams` | 默认 |
|---|---|---|---|
| `path` | 根路径 | `path` | 当前工作目录 |
| `depth` | `max_depth` | `depth` → `maxDepth` | `2`（兼容旧 listf；Broot 本身不限） |
| `showHidden` | `show_hidden` | `showHidden` | `false`（Broot 同） |
| `limit` | `targeted_size`（页面预算） | `limit` | `200` |
| — | `only_folders` | `onlyDirs` | `false` |
| — | `respect_git_ignore` | `respectGitIgnore` | `true` |
| — | `sort` (Sort) | `sort` | `"name"` |
| — | `show_sizes` | `showSizes` | `false` |
| — | `show_counts` | `showCounts` | `false` |
| — | `show_dates` | `showDates` | `false` |
| — | `show_permissions` | `showPermissions` | `false` |
| — | `show_git_file_info` | `showGit` | `false` |
| — | `filter_by_git_status` | `gitFilter` | `false` |
| — | 名称模式 | `pattern` + `patternIsRegex` | — |
| — | `trim_root` | `trimRoot` | `false` |

---

## 3. 输出结构

`bin.ts` 返回框架规定的 `AgentToolResult`：

```ts
content: [{ type: "text", text: <树形文本> }]
details: {
  root: string,
  entries: number,
  stats: { complete, prunedDirs, unscannedEntries, errorDirs, cyclicLinks },
  config: ListfConfig,
  lines: TreeLine[]   // 机器可读的扁平树，含 depth / unlisted / sum / git
}
```

`TreeLine.unlisted > 0` 表示该节点下还有未列出的条目（受预算裁剪），**Agent 应据此判断是否需要进一步深入**，而不是误以为目录为空。

---

## 4. 设计约束（来自任务书）

- `bin.ts` 是 Agent 加载 listf 的**唯一**入口；Agent 不直接 import `src/*`。
- `abc.ts` 仅含类型/接口/配置模型，**不是**工具入口，也不注册第二个工具。
- 内部算法私有，框架仅新增了「`listf` 加入只读工具集」这一最小化改动（`agent/src/modes.ts` 的 `READ_ONLY_TOOLS`），以便其在 plan/review 只读模式下可用。
- 未修改其他任何工具的业务逻辑。

详见 `COMPLIANCE.md`（测试报告 + 框架改动说明 + §10.5 验证范围说明）。
