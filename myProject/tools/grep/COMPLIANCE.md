# grep 合规与测试报告（COMPLIANCE）

移植对象：**ripgrep 15.1.0**（commit `af60c2de9d85e7f3d81c78601669468cf02dabab`，对应 tag `15.1.0`）与 **RE2JS**（le0pard/re2js，commit `56070750ce66944821f802cf4b5cf14408a073ba`，package.json version 2.11.0）。
许可证：ripgrep 为 Unlicense/MIT 二选一；RE2JS 为 MIT（© 2023 Oleksii Vasyliev），其 LICENSE 与 30 个源文件原样内嵌于 `src/re2js/`。
沙箱环境：Node v22.22.3，无 Rust 工具链，无法编译运行 ripgrep 二进制（与 listf 移植时的 §10.5 约束相同，采取源码级对照验证）。

## 验证范围说明

1. 克隆并固定三个上游版本，阅读 ripgrep 的 `crates/{searcher,ignore,core}` 主流程与 `default_types.rs`、RE2JS 的_parser/compiler/engine 分层与 PublicFlags。
2. 测试按 ripgrep/RE2 的可观察行为编写断言（见测试清单），经 Agent→bin.ts 真实链运行；无法二进制对照的边角在差异表如实记录。
3. 全仓模式-matching 自始至终只走 RE2JS 引擎，代码中不存在以 JS RegExp 兜底的代码路径（`filter-glob.ts` 的编译目标是路径段过滤器，不是内容模式）。

## 正则引擎兼容性说明（任务书 §4.1）

| 能力 | RE2JS（本工具） | Rust regex（ripgrep 默认） | JS RegExp（旧 grep 工具） |
|---|---|---|---|
| 时间复杂度 | 线性 O(n)（自动机） | 线性 O(n) | 可回溯（ReDoS 风险） |
| 命名组 | `(?P<>)` 原生；`(?<>)` 经 translate 可用 | 两种均可 | `(?<>)` |
| `\p{Lu}` 等 Unicode 类 | ✅ | ✅ | 需 `u` 标志 |
| `\d \w \b` | ASCII 类/ASCII 边界 | Unicode 默认（`\b` 为 Unicode 边界） | ASCII |
| `\s` | 经 translate 的 JS 空白类 | Unicode `\s`（含 U+0085，JS 类不含） | JS 空白类 |
| lookaround / 反向引用 | ❌ 明确编译报错 | ❌（默认引擎） | ✅ |
| 类集合运算 `[a&&b]` | ❌ | ✅ | ❌（v 标志外） |
| 零长度匹配推进 | 按码元宽度推进（matchAll） | 按 UTF-8 边界推进 | 按码元 |

**结论**：本工具是 RE2 语法族实现，不宣称与 Rust regex 或 PCRE2 完全兼容；模式中出现不受支持的构件（预查、反向引用等）直接抛 `GrepPatternError` 并列明原因。
`wholeWord` 由本层以 `\W` 包装实现，词字符定义同 RE2 的 `\w`（ASCII）。这意味着如 `école` 中的 `cole` 在 wholeWord 下可能命中（é 在 ASCII 定义下算非词字符）——与 Rust regex `-w` 的 Unicode 词边界有别，属记录在案的差异；CJK 文本的「全词」诉求例如「测试」在中文行内以 wholeWord 形式使用仍可按非 ASCII 字符边界工作（汉字本身为非词字符时需自行组合模式）。
模式资源防线：长度 > 2000 字符拒绝；编译后 programSize > 65536 拒绝；相同模式+选项有界缓存（≤64）避免重复编译。

## 算法忠实度记录

| 能力 | ripgrep 行为 | grep 实现 | 状态 |
|---|---|---|---|
| 逐行流式（默认模式） | searcher 按行缓冲 | 分块 StringDecoder 逐行，O(最长单行) | ✅ 移植 |
| 多行搜索 | 整文件切片匹配 | 整文件缓冲 + 16MiB 上限（超限跳过计数） | ✅ 移植（带护栏） |
| 上下文合并/去重 | sink 按行范围合并 | `LineCollector` 相邻合并 + 多行范围合并 | ✅ 移植 |
| -l / -c 输出 | printer | `outputMode files/count` | ✅ 移植 |
| -v 反向 | 逐行反选 | 逐行；多行为「未被任何匹配覆盖的行」 | ✅ 移植（多行语义见差异） |
| .ignore/.rgignore/.gitignore 链与否定、目录作用域 | ignore crate | `src/ignore.ts` 逐目录链式、后加载胜出 | ✅ 移植 |
| require_git（默认 true） | .gitignore 仅 git 仓库内生效 | 同（`findGitRoot` 向上探测） | ✅ 移植 |
| 隐藏默认跳过、.git 特殊 | walk | hidden=false 跳过点文件/目录；`.git` 恒跳过 | ✅ 移植（.git 恒跳过为更严约定） |
| --max-depth / -L 跟随链接 | walk 选项 | maxDepth（根相对层）、followSymlinks（祖先链环检） | ✅ 移植 |
| --type 类型表 | 数百类型 | 50+ 常用类型子集，未知报错 | ⚠️ 子集（见未完成清单） |
| -g glob 过滤 | globset 全语义 | 子集匹配器（`* ** ? [...]`） | ⚠️ 子集（见未完成清单） |

## 与 ripgrep 的已知差异

1. **二进制文件**：ripgrep 默认报告二进制命中（或在管道下静默），`-a` 才当文本搜。本工具跳过二进制并计数 `skippedBinary`（首 8KiB 含 NUL 判定），无当文本搜索参数。
2. **编码**：仅 UTF-8 解码（非法字节替换 U+FFFD 继续搜索）；无 ripgrep 的 `--encoding`/`--pre` 转码管道。非 UTF-8 文件（GBK/Latin-1）内容会乱码但不中断。逐行模式首行 BOM 计为一个字符；多行模式 TextDecoder 剥离 BOM，两模式在该文件首行列号上差 1。
3. **字节偏移的非法序列漂移**：`byteOffset` 按解码后文本重编码计算，非法字节处与原文件字节偏移可能不一致（`charOffset/column` 恒精确）。
4. **全局 gitignore 与仓库根之上父规则**：不加载 `~/.gitignore` 全局规则；祖先规则仅自 git 根向下（无 git 时仅搜索根）加载（ripgrep 的 `parents`/`git_global` 默认开启，本工具有意收敛以免家目录规则污染结果）。
5. **多行 + 反向**：结果定义为「没有任何匹配跨越的行」，与 ripgrep `-U -v` 的内部处理在跨行匹配边缘可能不同。
6. **文件类型与 glob 子集**：见上表；include/exclude 不支持 brace/extglob/否定语法，需复杂路径筛选时应先用 glob 工具取得文件列表再以 `paths` 传入。
7. **上限与超时**（Agent 护栏新增，ripgrep 无对应默认）：`maxResults` 截断时 `stats.totalMatches` 与 `matches` 均截断至上限（`truncated=true`、`status="truncated"`）；`timeout` 到达后返回部分结果（`status="timeout"`）；`AbortSignal` 取消则抛 `AbortError`。三者可区分。
8. **链接文件条目**：符号链接到的文件即使 `followSymlinks=false` 也作为文件被搜索（链接目录不深入；显式给出路径则按目标类型处理）。

## 未完成能力清单（明确未实现，不冒充完成）

- PCRE2  lookaround 模式、替换输出（`rg -r`）、二进制当文本（`-a`）、编码转码（`--encoding/-E`）；
- `--type-add` 自定义类型、ripgrep 完整类型表（数百项）；
- globset 全语义过滤（brace/extglob/否定 glob）；
- `--files-without-match`（`-l -v` 的严格等价模式；以 `invertMatch + outputMode:"files"` 只能表达「存在未命中行」的文件）；
- 上下文跨越二进制/超大单行性能的逐行缓冲上限（单行长度本身决定缓冲大小）；
- 搜索进度回调（`onUpdate` 增量推送）未使用框架回调面，改为完成后一次返回。

## 测试结果

运行：`node --experimental-strip-types myProject/tools/grep/tests/grep.test.mts`

共 16 个测试用例，全部通过。覆盖 §8.2 清单：普通串、正则、中文/Unicode、Emoji（列号 13、UTF-16 2 码元断言）、大小写、捕获组与命名组、全词、零长度匹配推进、ReDoS 模式线性返回（5000 字符级，<3s 断言）、多行与多行反向、上下文（重叠合并、文件首行边界、before/after 分设）、空文件、超长单行（10001 字符）、大文件流式（60001 行末行命中）、二进制跳过、CRLF 与末行孤立 `\r`、非法 UTF-8 不中断、无效正则/预查/反向引用/超长模式明确报错、重复编译缓存命中、忽略规则（require_git 双向、四类文件优先级、作用域）、fileType/include/exclude/maxDepth、结果截断、超时部分结果、预置取消、权限异常记录不中断（root 环境自动跳过该断言）、错误与无匹配状态区分。
集成（§8.4）：经 listf 列目录 → 对发现文件 grep；三路并发调用与连续重复调用一致性；工具注册形状（name/description/parameters/execute 契约）。
性能抽样（沙箱）：对 `myProject` 全量 RE2 搜索 89 文件约 111ms。

## 框架改动说明

**零改动** `myProject/framework/` 与 `agent/`。依据：① fs 组件（resolvePath/assertExists/truncate/isBinary）已在公共工具位置 `myProject/shares/fs-utils.ts` 就绪（项目既定：公共工具统一放 shares，原 utils 已迁入，grep 引用已同步）；② 忽略匹配虽与 listf 同源，但任务书 §6 要求两工具保持独立（且 listf 的匹配器只服务目录浏览的 prune 语义、未含 `.rgignore`/require_git），故 grep 维护自己的适配版置于 `src/ignore.ts`；③ glob 完整引擎禁止在 grep 内复刻，grep 只保留过滤子集匹配器（`src/filter-glob.ts`）并明示其非完整引擎；④ 工具注册（createCodingTools）属 `agent/`/framework 装配面，按用户「只放 myProject、禁止改其他」的一贯约束未改动，接入方式见总报告。
