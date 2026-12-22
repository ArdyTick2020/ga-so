# grep — ripgrep 内容搜索 + RE2JS 线性正则的 Agent 工具

> 搜索流程/过滤/上下文移植自 **ripgrep 15.1.0**（commit `af60c2de9d85e7f3d81c78601669468cf02dabab`，Unlicense/MIT，© Andrew Gallant 等）；
> 正则引擎内嵌 **RE2JS**（le0pard/re2js，commit `56070750ce66944821f802cf4b5cf14408a073ba`，MIT，© 2023 Oleksii Vasyliev，源码见 `src/re2js/` 含 LICENSE）。
> 本工具回答「哪些文件的内容符合搜索条件？」，与 glob（路径发现）职责独立、无相互依赖。

- 固定文件：`bin.ts`（唯一 Agent 入口）、`abc.ts`（私有接口/数据模型/偏移单位定义）。
- 私有实现：`src/re2-adapter.ts`（RE2JS 适配与明确报错）、`src/grep.ts`（搜索执行）、
  `src/ignore.ts`（gitignore 链式匹配）、`src/filter-glob.ts`（过滤子集匹配）、
  `src/file-types.ts`（ripgrep 类型表子集）、`src/re2js/*`（内嵌引擎本体）。

---

## 1. 能力映射（ripgrep/RE2 → grep 实现）

| 能力 | 上游来源 | grep 实现 |
|---|---|---|
| 线性时间正则、忽略大小写/多行标志、命名组、Unicode 类 `\p{…}` | RE2JS（RE2/Go regexp 语义） | `src/re2-adapter.ts`（translate + flags 编译） |
| 零长度匹配推进 | Go regexp FindAll 语义 | RE2JS `matchAll` 原生推进 |
| 单/多文件、目录递归、指定根与多目标 | crates/searcher + core | `collectFiles`（重叠目标按绝对路径去重） |
| 流式逐行搜索、行号/列号/匹配范围/计数 | crates/searcher（line_buffer） | `searchFileLines`（分块解码，O(最长行) 内存） |
| 多行匹配 | crates/searcher multi-line | `searchFileMultiline`（整文件缓冲，16MiB 上限） |
| 输出模式：内容 / 仅文件（-l）/ 每文件计数（-c） | crates/printer | `outputMode: content\|files\|count` |
| 前/后/前后上下文，范围合并去重 | crates/searcher sink | `LineCollector` / 多行范围合并 |
| 反向匹配（-v） | crates/searcher | 逐行未命中即命中；多行为未覆盖行 |
| `.gitignore` / `.ignore` / `.rgignore`、require_git、逐目录作用域、否定 | crates/ignore（dir.rs/gitignore.rs） | `src/ignore.ts`（改编自 listf 的 gitignore 实现并扩展） |
| 隐藏文件（默认跳过）、最大深度、跟随符号链接 | crates/ignore walk | `walkDir` |
| 文件类型过滤（--type 子集）、glob 过滤（-g 子集） | crates/ignore/default_types.rs、globset | `src/file-types.ts`、`src/filter-glob.ts` |
| 模式复杂度防线 | RE2 program size | 编译长度与 programSize 上限拒绝 |

## 2. 参数（默认值；全参数均有实际实现与校验）

| 参数 | 默认 | 说明 |
|---|---|---|
| `pattern`* | — | 非空必填；正则（JS 写法经 translate）或字面量 |
| `path` / `paths` | cwd | 目标合并；不存在抛错；重叠文件去重 |
| `literal` | false |  RE2JS.quote 字面转义 |
| `ignoreCase` | false | 全局不区分大小写（模式内 `(?i)` 亦可） |
| `wholeWord` | false | 两侧非词字符包装；包装组不暴露给调用方 |
| `multiline` | false | 跨行匹配；`.` 跨行由模式 `(?s)` 控制 |
| `invertMatch` | false | 见映射表 |
| `include` / `exclude` | 无 | 子集 glob（`* ** ? [...]`），相对 cwd 或搜索根任一匹配 |
| `fileType` | 无 | 内置类型子集（ts/js/json/md/rust/py/go/… 共 50+ 名）；未知报错 |
| `context`/`beforeContext`/`afterContext` | 0 | 0..100；具体值优先于 context |
| `maxResults` | 100（上限 5000） | 命中计数上限；截断标记 `truncated` |
| `maxDepth` | 无限 | 以搜索根为原点；0=仅根直接子项 |
| `timeout` | 30000ms | 超时停扫返回部分结果（`status:"timeout"`） |
| `outputMode` | content | |
| `hidden` | false | `.git` 目录恒跳过 |
| `followSymlinks` | false | 目录链接不深入（环安全）；链接文件条目本身仍作文件搜索 |
| `respectIgnore` | true | git 仓库外 .gitignore 按 require_git 不生效 |

## 3. 偏移单位（不得混用，详见 abc.ts）

- `column/endColumn`：1 起始 UTF-16 码元列（emoji 占 2 列）。
- `charOffset`：解码后全文 UTF-16 偏移（0 起始）。
- `byteOffset`：UTF-8 字节偏移（0 起始，合法 UTF-8 精确）。

## 4. 正则兼容性摘要

- 引擎为 RE2 同族语法，**不保证与 Rust regex 或 PCRE2 完全兼容**。
- `(?<name>…)`（JS）与 `(?P<name>…)`（RE2）命名组均可用；`\p{Lu}` 等 Unicode 类可用。
- **不支持并明确报错**：lookaround `(?=)(?!)(?<>)`、反向引用 `\1`/`\k<name>`、类集合运算 `[\w&&\S]`。
- `\s` 经 translate 为 JS 空白类；`\d`/`\w`/`\b` 为 RE2 的 ASCII 类（与 JS 一致、与 Rust regex 的 Unicode 默认有别，如 `\bcafé` 在 RE2 为 ASCII 边界语义）。CJK 全词请用 `wholeWord` 参数而非 `\b`。
- 拒绝静默降级：本工具从不使用 JavaScript RegExp 做模式匹配。

## 5. 输出结构

```ts
content: [{ type:"text", text:"[grep \"…\"] 命中 N 处…\n相对路径:行号: 内容（上下文为 行号-）" }]
details: { matches: GrepMatch[], lines: GrepLine[], files, fileCounts, stats, errors, config }
```

详见 `COMPLIANCE.md`（差异/未完成清单/测试报告）。
