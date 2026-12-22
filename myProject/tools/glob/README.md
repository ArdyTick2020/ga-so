# glob — fast-glob 路径发现能力的 Agent 工具

> 移植自 **fast-glob v3.3.3**（commit `48687898dd26d4e935a0e5ecf6720e7c5aeac15d`，MIT License，© 2021 Denis Malinochkin）。
> 仅移植「按路径模式发现文件/目录」能力：模式解析、任务分组、同步/异步/流式遍历。
> **不含** 内容搜索（那是 grep 的职责）、gitignore 过滤（fast-glob 原生不支持）。

- 固定文件：`bin.ts`（唯一 Agent 入口）、`abc.ts`（开发者私有接口/类型/配置模型）。
- 算法实现（Agent 不可直接 import）：`src/glob-match.ts`（模式编译器）、`src/glob.ts`（任务与遍历）。

---

## 1. 能力映射（fast-glob → glob 实现）

| fast-glob 能力 | 上游源码 | glob 实现 |
|---|---|---|
| 模式语义 `*` `**` `?` `[...]`、brace、extglob、否定、转义 | `providers/matchers/`（micromatch） | `src/glob-match.ts` 编译器 |
| dot 语义（`*` 不匹配段首点） | micromatch `dot` 选项 | 编译器段首 `(?!\\.)` 预检 + 隐藏目录剪枝 |
| 正/负模式拆分、ignore 归一、brace 预展开 | `managers/tasks.ts::generate` | `src/glob.ts::preparePatterns/buildTasks` |
| 按静态基目录分组、多模式任务合并 | `managers/tasks.ts::generate` | `buildTasks`（同基目录合并一次遍历） |
| 静态模式快速路径 | `providers/sync|async` 静态任务 | `staticConsiderSync/Async` |
| 同步 / 异步 / 流式执行 | `index.ts` 的 `globSync/glob/globStream` | `runGlobSync/runGlob/globStream` |
| `onlyFiles`/`onlyDirectories` 互斥 | `settings.ts` 构造归一 | `resolveGlobConfig` |
| 符号链接跟随与环处理 | `@nodelib/fs.walk`（readers） | 祖先链 realpath 环检测（见差异） |
| 默认值（absolute/dot/unique/caseSensitiveMatch…） | `settings.ts` | `resolveGlobConfig`（一处例外见下） |

## 2. 参数映射（fast-glob Options → `GlobParams`）

| fast-glob | 默认 | `GlobParams` | 默认 | 说明 |
|---|---|---|---|---|
| pattern 输入 | — | `pattern` / `patterns` | 至少一 | 支持 `!` 否定模式 |
| `cwd` | `process.cwd()` | `cwd` | 工具 cwd | |
| `ignore` | `[]` | `ignore` | 无 | 显式排除模式 |
| `onlyFiles` | `true` | `onlyFiles` | `true` | `onlyDirectories=true` 时强制 false |
| `onlyDirectories` | `false` | `onlyDirectories` | `false` | |
| `absolute` | `false` | `absolute` | `false` | |
| `dot` | `false` | `dot` | `false` | |
| `caseSensitiveMatch` | `true` | `caseSensitive` | `true` | |
| `followSymbolicLinks` | `true` | `followSymbolicLinks` | **`false`** | 明确差异：Agent 安全约定，见 COMPLIANCE |
| `unique` | `true` | `unique` | `true` | |
| `deep` | `Infinity` | `maxDepth` | 无限 | 语义：以模式基目录为原点，0=仅基目录直接子项 |
| `signal` | — | （execute 第 3 参数 `AbortSignal`） | — | 框架生命周期信号，非 JSON 参数 |
| —（上游无） | — | `maxResults`（默认 1000）/`timeout`（默认 30000ms） | | Agent 资源护栏新增 |

未暴露的上游选项（内部恒为默认值，不暴露未实现参数）：`baseNameMatch`、`braceExpansion`、`extglob`、`globstar`、`markDirectories`、`objectMode`、`stats`、自定义 `fs`、`errorFilter`。

## 3. 模式语义要点

- `**` 仅作为完整路径段时跨目录（`**/` 匹配零个或多个目录段）；非整段 `**` 退化为 `*`；尾随 `/**` 匹配其下全部内容。
- Brace：`{a,b}` 嵌套、空备选、序列 `{1..5}`/`{a..z}`；无逗号的 `{a}` 为字面。
- Extglob：`@(…)` `?(…)` `*(…)` `+(…)` `!(…)`，整段语义与 micromatch 一致；`!(…)` 在段内非整段位置为近似实现（见 COMPLIANCE）。
- 转义：`\` 转义下一字符为字面（POSIX 语义）；候选路径的 `\` 归一为 `/`（Windows 兼容）；模式惯用 `/` 分隔。
- 静态模式绕过 dot 过滤（模式自身写出的点段视为显式请求）。

## 4. 输出结构

```ts
content: [{ type: "text", text: "[glob] 命中 N 条\n<路径逐行>" }]
details: {
  matches: { path, absolutePath, type: "file"|"directory"|"other" }[],
  count, truncated, timedOut, config
}
```

普通条目类型由 Dirent 给出（零额外 stat）；仅符号链接按目标分类多一次 stat。

详见 `COMPLIANCE.md`（兼容性/差异/测试报告）。
