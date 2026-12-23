# Read / Write 迁移实现报告（propmt-3）

对应任务书 `propmt-3.txt`「Read / Write 工具迁移与实现任务」。
代码落点：`myProject/tools/read/`、`myProject/tools/write/`
（沿 listf/grep/glob 既有惯例；main 上两目录原为用户预建空壳 abc.ts/bin.ts，本任务填充实现）。
范围硬边界遵守情况：只做 read + write；未实现/未修改/未预留 edit 任何接口或目录；
未改动 agent/ 与 framework 既有组装（注册切换见 §8 注册点，为可选步骤）。

## 1. 阶段执行记录（任务书 §6）

| 阶段 | 内容 | 结果 |
|---|---|---|
| 一 · 现状审计 | 四层结构、既有 read/write 签名与行为（offset/limit、ReadCache、dedupInContext、resolvePath、沙箱外层 guard、ImageContent 框架支持）、注册点（agent-factory.ts:204 的 `createReadTool(cwd, cache, {dedupInContext:true})` 换入形式、kernel/tools/index.ts 的 `createCodingTools`） | 完成，结论见 §2 |
| 二 · 参考源码分析 | Pi read/write/truncate/file-mutation-queue/path-utils、OpenCode read-filesystem/plugin-read、officeParser 全格式与配置（实测 5 组真档） | 完成，钉选与映射见 §3、§4 |
| 三 · 框架适配论证 | 逐项「存在才抽象」判定（§2 表）；结论：0 个新 Framework 抽象，工具私有逻辑闭环于各自目录 | 完成 |
| 四 · Read 实现+测试 | 全部用例通过后才进 Write（阶段门） | `tests/read.test.mts` 65/65（含 Office 真测 18） |
| 五 · Write 实现+测试 | 全部用例通过后才进整合（阶段门） | `tests/write.test.mts` 34/34 |
| 六 · 整合回归 | 旧工具回归、签名 smoke、upstream 真档验证、typecheck 基线 | 完成，见 §6 |

## 2. Framework 四层适配结论（每项抽象均附判定理由）

四层实查：Access（`framework/access/*`：api-server/agent-lifecycle/main/pi-agent/server，外部入口与轮次生命周期）、Orchestration（`framework/orchestration/agent-factory.ts`：createCodingTools 组装 + modes 过滤 + sandbox 套壳 + wrap 超时）、Kernel（`framework/kernel/*`：modes/sandbox/task-checkpoint 等与 `kernel/tools/*` 工具实体）、Foundation（`framework/foundation/*`：cache/fs-utils/ai-logger/retry/stats/trust/persistence/custom-models）。

| 候选能力 | 处置 | 判定理由 |
|---|---|---|
| `ReadCache`（foundation/cache.ts，含 trackSlice/prune） | **复用**（既有公共能力，非新增） | read/write 共用（写后失效+去重）；mtime/size 校验内建；与 agent 版字节一致已核对 |
| `resolvePath` 等公共工具（`myProject/shares/fs-utils.ts`） | **复用**（仅 resolvePath） | 项目既定：公共工具统一存放于 `shares/`（与 listf 同源引用）；保持既有路径策略（~ 展开、相对 cwd 解析）。注：`framework/foundation/fs-utils.ts` 另有一份内容相同的副本供 kernel 层引用，tools 层不引用之（见修訂記錄） |
| 沙箱边界 | **不新加** | 既有政策：工具不自设白名单，`guardToolsSandbox` 由 agent-factory 在 sandboxRoot 时外层套用；工具内只做 fs 层错误明确化 |
| 串流选行 / 分页 finalize（read） | 留 read 工具内 `src/streaming.ts` | 只有一个真实消费者（read）；无第二工具需要 |
| truncateHead 整行裁剪（read） | 留 read 工具内 `src/truncate.ts` | 语义（行号加权+摘录+next）为 read 专属；Foundation 既有 `truncate` 为通用字元粗裁，语义不同不合并、不改动（其他工具可能依赖） |
| Office AST→行渲染（read） | 留 read 工具内 `src/office-read.ts` | read 专属；软依赖边界也在此闭环 |
| 图片魔数侦测（read） | 留 read 工具内 `src/media.ts` | read 专属 |
| 文件变更队列（write） | 留 write 工具内 `src/file-mutation-queue.ts` | 范围内唯一真实写者为 write（read 不变异）；Pi 的共享理由含 edit，依任务边界不预埋（见 write COMPLIANCE） |
| Agent 注册/加载 | **不修改**（零改动） | 新工厂签名与既有完全相容（`createReadTool(cwd, cache?, options?)`、`createWriteTool(cwd, cache?)`）；切换点仅 import 来源一行（§8） |

Access 层：read/write 不涉及（无新外部入口）。
Orchestration 层：契约相容、不修改组装代码。
Kernel 层：工具实体按既有惯例落 `myProject/tools/` 外置目录（listf/grep/glob 先例），kernel 既有 read/write 原样保留以便回滚。
Foundation 层：复用 2 项既有能力，新增 0 项。

## 3. 来源钉选（repo / commit / 授权 / 依赖）

| 来源 | 钉选 | 授权 | 运行时依赖形态 |
|---|---|---|---|
| Pi coding-agent（read/write/truncate/file-mutation-queue） | `earendil-works/pi` @ `0e3a2b51…`（main HEAD 2026-12-22 实测） | MIT | 算法移植（代码署名于各文件头）；无运行时三方依赖 |
| OpenCode core（read-filesystem） | `anomalyco/opencode` @ `f2a53c33…`（main HEAD 2026-12-23 实测） | MIT | 语义借鉴；无运行时依赖 |
| officeParser | `harshankur/officeParser` v8.9.1 @ `69aceabe…`（npm `officeparser@8.9.1`） | MIT | **可选软依赖**（动态 import）。不 vendor：本体解包约 37MB，传递依赖 pdfjs-dist/file-type/@xmldom/xmldom/fflate/tesseract.js。未安装时 Office 格式明确报错并给安装指引，文本/图片路径零影响 |
| 既有本仓实现 | agent/src/tools/{read,write}.ts、framework/foundation/{cache,fs-utils}.ts | 本仓 | 复用（见 §2） |

逐项映射与有意差异详见 `read/COMPLIANCE.md`、`write/COMPLIANCE.md`。

## 4. 与既有 read/write 的行为基线（保留 vs 有意变更）

**保留**（已由测试锁定）：参数面与 1 起行号、行号输出格式、meta 基底格式、
空文件计 1 行的 split 语义、ReadCache 校验、dedupInContext 条件与提示文案、
resolvePath 语义（含 ~）、写后 invalidate、写成功文案与 details、错提示中文风格。

**有意变更**（理由与上游对照见各 COMPLIANCE，结果均经测试锁定）：
read — 整行裁剪修复字元粗裁切字（既有缺陷）；超长行摘录+续读；limit 非正整数报错
（修 limit=0 回落全量的既有行为）；BOM/CR 剔除；offset 超界报错（Pi）；
二进制改为「显示范围内 NUL」判定；目录明确指引 ls；缓存收敛至 ≤1MiB 快路径
（有界内存）；新增图片附件与 Office 结构化读取（软依赖）。
write — 同文件队列串行化（核心新增）；全部 fs 错误中文明确化；参数类型校验；
invalidate 时机强化（先于最终 abort 检查）。

## 5. 新增/修改文件清单

新增（16 个，均为净增无修改既有文件；read/write 的 abc.ts/bin.ts 为填充用户预建空壳）：

```
myProject/tools/read/abc.ts                       类型面（参数/选项/details）
myProject/tools/read/bin.ts                       唯一 Agent 入口
myProject/tools/read/src/read-core.ts             编排：stat→分流→选行→组装
myProject/tools/read/src/streaming.ts             串流选行与权威分页 finalize
myProject/tools/read/src/truncate.ts              整行裁剪/切片工具（Pi 移植）
myProject/tools/read/src/media.ts                 图片/PDF 魔数与 Office 副档名分流
myProject/tools/read/src/office-read.ts          officeParser 软加载与 AST 渲染
myProject/tools/read/src/officeparser.d.ts        软依赖类型占位宣告
myProject/tools/read/tests/read.test.mts          65 用例验收
myProject/tools/read/README.md / COMPLIANCE.md
myProject/tools/write/abc.ts                      类型面
myProject/tools/write/bin.ts                      唯一 Agent 入口
myProject/tools/write/src/write-core.ts           编排：校验→入队→建父目录→整档写→失效
myProject/tools/write/src/file-mutation-queue.ts  同文件串行化队列（Pi 移植单路径核心）
myProject/tools/write/tests/write.test.mts        34 用例验收
myProject/tools/write/README.md / COMPLIANCE.md
myProject/tools/READ-WRITE-MIGRATION-REPORT.md    本报告
```

结构符合固定形态：`bin.ts` 唯一入口、`abc.ts` 开发者私有类型面、其余实现全部在各工具 `src/` 内；Agent 无路径直达内部模块的需要（注册点经 bin 工厂）。

## 6. 测试与验证结果（全部实测执行）

| 套件 | 命令 | 结果 |
|---|---|---|
| read（全量） | `READ_TEST_OFFICEPARSER=<officeparser index.mjs> node --experimental-strip-types myProject/tools/read/tests/read.test.mts` | **65 passed, 0 failed**（含 Office 真测：DOCX 标题/段落/列表/双表、XLSX 双表、PPTX 双页、PDF 双页、空白、损坏×2、3005 行巨档分页、缺依赖报错；串流/buffer 等价、abort、60MB 有界内存） |
| read（无 officeparser） | 同命令不带环境变量 | 47 passed, 0 failed，Office 组 18 项 SKIP 并明示（软依赖降级路径实测） |
| write | `node --experimental-strip-types myProject/tools/write/tests/write.test.mts` | **34 passed, 0 failed**（磁碟实测：创建/覆盖/多级父目录/空/中文/特殊字符含 NUL/大档逐字节、非法路径、父为档案、目标为目录、权限、顺序写、20 并发同档无撕裂、20 并发异档、失败后即恢复、预 abort 不建档、写后读缓存一致、~ 展开） |
| 整合 smoke（/tmp 临时脚本） | 旧 agent/kernel read+write 未动可用；新工具经工厂签名（含 `{dedupInContext:true}` 形式）；upstream 真档 test.docx（calibre 真 DOCX：标题/作者/121 行）、formulas.xlsx 双表 Budget/Rates、hidden-slide.pptx 隐页、artifacts.pdf 双段落、docx 分页 next | **14/14 PASS** |
| 回归（旧工具） | glob/grep 测试（本地旧布局下）15/15、16/16 | 主分支布局下见下方遗留问题 1（与本任务无关的既有缺陷） |
| typecheck（tsc 5.6 + agent vendor paths，临时工程） | 过滤本工具路径 | 本工具仅剩 2 项 `parameters.type`（与 listf/旧工具同型既有基线，框架型别与 schema 字面量的已知不相容）；其余 0（vendor 基线错误未计入） |

阶段门遵守：Read 全过后方进入 Write；Write 全过后方进行整合。未以任何 mock 代替 fs 实测；write 断言全部核对磁碟内容。

## 7. 未实现项与理由（明确列）

- edit 工具：任务书明文排除，不得预留——确认无任何相关接口/目录/占位。
- 目录读取（read→列表）：agent 已有 ls 工具，read 给明确指引而非重复实现。
- 图片缩放/解码验证：不引入图像解码依赖；魔数命中即附件，超 20MiB 明确报错。
- Office 格式的 EPUB/TEX 委托、CSV 结构化：epub 为二进制明确报错、tex/md/html/csv 以文本行语义读取（无结构损失或超出任务范围）。
- 远端 operations 抽象（Pi/SSH 形态）：单实现无消费者，不抽象（仅保留 office loader 注入点，该点有测试真实使用）。
- 原子写（rename）：与上游与既有版一致的取舍，理由见 write README（symlink/inode 语义）；可靠性由队列声明内一致性保证，断电半档风险在案。
- 加密 Office：officeParser 在无密码时抛错 → 透传明确错误（含 PASSWORD_REQUIRED 码），不索取用户密码（无交互通道）。

## 8. 注册切换点（可选，不属本次改动）

既有惯例（listf/grep/glob 均止步于 tools/ 落地，组装切换由后续决定）同样适用于本次：本任务未修改任何组装代码。如决定启用，只需两处 import 来源替换（签名已核对相容，smoke 实测通过）：
- `framework/kernel/tools/index.ts`：`createReadTool/createWriteTool` 改由 `../../tools/read/bin.ts` / `../../tools/write/bin.ts` 引入（或在 `createCodingTools` 替换实现）；
- `framework/orchestration/agent-factory.ts`（及 agent 版同位置）：`createReadTool(opts.cwd, cache, { dedupInContext: true })` 换新 import。
office 功能启用另需在 myProject 执行 `npm install officeparser@8.9.1`（或等价部署），未装时仅 Office 格式报错、其余不受影响。

## 9. 遗留问题（不在本任务范围，明确记录）

1. **glob/grep 公共工具引用已修正（见下方修訂記錄）**：原缺陷为两工具 bin.ts 仍导入已迁入 shares 的旧 `utils/fs-utils.ts` 路径；现已统一指向 `shares/fs-utils.ts`（不建立 utils），两工具在 main 布局下恢复可载入（测试实测）。遗留观察：`framework/foundation/fs-utils.ts` 与 `shares/fs-utils.ts` 内容相同的副本仍并存，前者供 kernel 层工具引用——是否进一步合并为单一来源属架构决定，待项目负责人确认（本任务不删既有档案）。
2. **officeparser 未随仓部署**：启用结构化文档读取需部署时安装（§3、§8）；在未安装环境 Office 格式为明确错误（非静默降级），并已在工具 description 与错误文案中指明安装方法。
3. 无其他遗留。ReadCache/沙箱/组装链路均复用既有实现，未发现阻断项。

## 10. 任务书 §8 六问结论

- **Read 是否通过**：✅ 65/65（含 Office 真测 18 项，全部实测）。
- **Write 是否通过**：✅ 34/34（全部以磁碟内容断言，含并发与恢复）。
- **Framework 四层是否完成适配**：✅ Access 不涉、Orchestration 契约相容零改动、Kernel 外置落点符合惯例、Foundation 复用 2 项既有能力且新增抽象 0 项（每项判定见 §2）。
- **Agent 整合是否完成**：工厂签名与组装形式实测相容（smoke 14/14）；按既有三工具惯例不修改组装代码，切换点见 §8——**工具本体整合完成，组装切换为明确的可选后续步骤**。
- **遗留问题**：§9 第 1 条已在下方修訂記錄中修正（glob/grep 改指 shares）；第 2 条（officeparser 部署）仍为部署事项；foundation 副本是否合并见 §9 第 1 条末段，待确认。

## 修訂記錄（公共工具位置統一至 shares）

項目負責人確認：公共工具統一存放在 `myProject/shares/`（原 `utils/` 已遷入，`shares/fs-utils.ts` 為正規位置，與 listf 既有引用一致）；不再建立 `utils/`。本報告初版將 `framework/foundation/fs-utils.ts` 誤記為 tools 層正規引用位置，現修正如下：

- `tools/read/src/read-core.ts`、`tools/write/src/write-core.ts`：`resolvePath` 引用由 `framework/foundation/fs-utils.ts` 改為 `shares/fs-utils.ts`（含檔頭註解）。
- `tools/glob/bin.ts`、`tools/grep/bin.ts`：失效引用 `../../utils/fs-utils.ts` 改為 `../../shares/fs-utils.ts`（兩工具在 main 佈局下恢復可載入；僅改引用字串，不動工具邏輯）。
- `tools/glob/COMPLIANCE.md`、`tools/grep/COMPLIANCE.md`：公共工具位置敘述同步更正為 shares。
- 本報告 §2、§9、§10 相應敘述已就地修正（初版「補 utils 副本」選項作廢，不採）。

`framework/foundation/fs-utils.ts` 副本仍被 kernel 層工具引用（內容與 shares 版相同）；是否移除副本並將 kernel 引用一併指向 shares，待項目負責人確認後另行處理，本修訂不刪檔。
