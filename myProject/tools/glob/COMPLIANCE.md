# glob 合规与测试报告（COMPLIANCE）

移植对象：**fast-glob v3.3.3**（commit `48687898dd26d4e935a0e5ecf6720e7c5aeac15d`，MIT，© 2021 Denis Malinochkin）。
沙箱环境：Node v22.22.3，可直接运行 TS（`node --experimental-strip-types`）；上游测试以源码对照方式吸收（见下）。

## 验证范围说明

1. 通过门户克隆固定版本源码，逐模块对照 `settings.ts` 默认值、`managers/tasks.ts` 任务模型、`index.ts` 三种执行方式（`globSync/glob/globStream`）与 micromatch/picomatch 的模式语义。
2. 测试套件 `tests/glob.test.mts` 的每条断言复现上游可观察行为（通配、brace、extglob、否定、dot、静态路径、符号链接、大小写），经 Agent→bin.ts 真实链调用。
3. 未运行上游二进制/其完整测试套件（其测试依赖完整 npm 安装与 fixtures 布局）；模式级一致性用单元断言对照 picomatch 语义表覆盖（见测试中 `matchGlob/compileGlob` 单元段）。

## 算法忠实度记录

| 能力 | 上游行为 | glob 实现 | 状态 |
|---|---|---|---|
| `*`/`?` 不跨 `/` | micromatch | 编译为 `[^/]*`/`[^/]` | ✅ 移植 |
| `**` 整段跨零个或多个目录 | `**/`、`/**`、单独 `**` | `(?:seg/)*`、尾随 `(?:/.*)?`、单独 `.*` | ✅ 移植 |
| `**` 非整段退化 | picomatch | 按 `*` 处理 | ✅ 移植 |
| 字符组、范围、`[!…]`/`[^…]`、组首 `]` 字面 | picomatch | `parseCharClass` | ✅ 移植 |
| Brace Expansion（含嵌套/空备选/序列） | `brace-expansion` 包 | `expandBraces`（上限 512 结果/深度 32） | ✅ 移植（带资源护栏） |
| Extglob `@ ? * + !` | picomatch 扩展 glob | `compileFragment`；`!` 段内非整段为近似 | ✅ 基本移植（近似点见差异） |
| dot=false 时段首点不可被通配匹配 | micromatch dot 选项 | 段首 `(?!\\.)` 预检 + 无点模式时隐藏目录剪枝 | ✅ 移植 |
| 正/负模式拆分、ignore、brace 预展开、基目录分组 | `managers/tasks.ts` | `preparePatterns/buildTasks` | ✅ 移植 |
| 静态模式快速路径（不存在不命中） | 静态任务 | `staticConsider*`（lstat 直达） | ✅ 移植 |
| 同步/异步/流式三执行方式 | `index.ts` | `runGlobSync/runGlob/globStream` | ✅ 移植 |
| 前缀可行性剪枝（不可能命中的目录不深入） | readers 的深度/模式过滤 | `couldMatchUnder` 段级可行性 | ✅ 等价实现 |
| `onlyDirectories` 时 `onlyFiles` 强制 false | `settings.ts` 构造器 | `resolveGlobConfig` | ✅ 移植 |

## 与 fast-glob 的已知差异（如实记录）

1. **`followSymbolicLinks` 默认值**：上游默认 `true`，本工具默认 `false`。理由：Agent 工作区安全约定（防止链接逃逸搜索根）。显式传 `true` 时启用跟随，并使用**祖先链** realpath 环检测——同一真实目录经不同链接名进入允许再次遍历（全局 visited 会误伤别名，如 `linkdir → deep`），回到祖先的链接被截断。
2. **输出顺序**：本工具按输出路径字典序排序以保证可复现；上游为文件系统遍历序。
3. **符号链接条目分类**：链接本身按目标类型（file/directory）参与 `onlyFiles/onlyDirectories` 过滤（为此每链接多一次 stat），但链接目录仅在 `followSymbolicLinks=true` 时被深入。
4. **资源护栏新增**：`maxResults`（默认 1000，上限 10000）、`timeout`（默认 30s，超时返回部分结果并标记 `timedOut`，区别于 `truncated`）、brace 展开上限——上游无对应默认限制。
5. **未暴露的上游选项**：`baseNameMatch`/`braceExpansion`/`extglob`/`globstar`/`markDirectories`/`objectMode`/`stats`/自定义 fs 适配器/`errorFilter` 不作为 Agent 参数；前四者恒取上游默认值（开/开/开/开）。内部保留同步、异步、流式三种 API。
6. **`!(…)` 近似**：整段 `!(…)` 与 micromatch 一致；段内非整段（如 `a!(x)b`）用「否定预检（备选+剩余段模式）+ 惰性消耗」近似，极端嵌套下可能与 picomatch 有别。
7. **尾随 `**` 与 dot**：`a/**` 在 dot=false 时用「整段否定点段」近似段级 dot 语义；`**` 单模式匹配全部含点条目（与 picomatch `**` 的行为接近，但与 `*` 的 dot 规则不同，此为上游本身的不一致点）。
8. **错误吞没**：不可读目录在遍历中跳过不抛错（与上游默认抑制 ENOENT/EACCES 相近）；搜索根 `cwd` 不存在则明确抛错于配置阶段。
9. **Windows**：候选路径统一归一为 `/`；模式惯用 `/`（`\` 为转义符）。盘符绝对模式（如 `C:/x/*.ts`）在模式层可编译匹配，但在本机文件系统解析时仅做 POSIX 规范化——Windows 宿主上为预期工作方式，POSIX 宿主上仅作匹配器单元语义。

## 测试结果

运行：`node --experimental-strip-types myProject/tools/glob/tests/glob.test.mts`

共 15 个测试用例，全部通过。覆盖任务书 §8.3 清单：全部通配符与字符组、brace（含序列）、extglob（`@ ? * + !`）、否定模式、多模式组合、隐藏文件/目录与 dot 开关、深层目录、空目录、静态路径、重复匹配（unique 开/关语义注：同任务内重叠模式按条目去重，跨任务重叠才产生重复）、符号链接与循环链接、大规模目录（120 目录 × 10 文件 = 1200 条全量枚举）、超时部分结果、预置取消（AbortError）、不可读目录不中断、中文/空格/特殊字符（`*`/`?`）文件名、Windows 候选路径归一化单元断言、同步/流式/异步三接口一致。

性能抽样（沙箱）：`myProject` 内 `**/*.ts` 约 5ms 返回 51 条。

## 框架改动说明

**零改动**：未修改 `myProject/framework/` 与 `agent/` 任何文件；未新增公共抽象。理由：模式编译与遍历是 glob 私有能力（任务书 §6 禁止 grep 依赖 glob 的 bin.ts、禁止为复用引入复杂公共架构）；公共工具 fs-utils 现统一存于 `myProject/shares/fs-utils.ts`（项目既定位置，原 utils 已迁入 shares），bin.ts 直接复用之（引用已同步至 shares）。
