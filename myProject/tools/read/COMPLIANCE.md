# Read 合规与映射说明

## 上游来源（钉选）

| 来源 | repo / commit | 授权 | 角色 |
|---|---|---|---|
| Pi coding-agent read.ts + truncate.ts | earendil-works/pi @ `0e3a2b51a152dfcd348be1abfb057ecfe44f9ac8`（main, 2026-12-22） | MIT | 串流选行骨架、整行截断语义、图片附件形态、formatSize/sliceHead 移植 |
| OpenCode read-filesystem.ts | anomalyco/opencode @ `f2a53c33f01b6455f1c9b70f5420d4d8c7d9a55f`（main, 2026-12-23） | MIT | 超长行摘录（2000 字元）、媒体摄入上限 20MiB、NUL 二进制判定、BOM/CR 处理、逐页 next 语义 |
| officeParser | harshankur/officeParser v8.9.1 @ `69aceabe763ada908b720268fa42c73cad68c28b` | MIT | DOCX/XLSX/PPTX/ODF/PDF/RTF 解析与 AST（软依赖动态加载，不 vendoring：本体 37MB+传递依赖 pdfjs-dist/tesseract.js/file-type/fflate/@xmldom/xmldom） |
| 既有实现 | agent/src/tools/read.ts + framework/foundation/cache.ts（本仓既有） | 本仓 | offset/limit 语义、行号输出、ReadCache 与 dedupInContext、错误/提示文案、meta 格式 |

## 源 → 实现映射

| 上游概念 | 本工具落点 |
|---|---|
| Pi `selectLinesFromStream`（串流边读边选、只存视窗行、超限后缓冲一行、TextDecoder ignoreBOM） | `src/streaming.ts` `selectPageFromStream`（改造：加权字节、超长行累计字节、NUL 行号、BOM/CR 剔除） |
| Pi `truncateHead`（整行裁剪；firstLineExceedsLimit） | `src/truncate.ts`（移植为可独立测试的纯函数）+ `streaming.ts` `finalizePage`（权威判定，含行号加权与摘录分支） |
| Pi `truncate.ts` formatSize / sliceHead | `src/truncate.ts`（原样移植，MIT 署名于文件头） |
| Pi 图片判定（detectSupportedImageMimeTypeFromFile，内容魔数） | `src/media.ts` `detectImageMime`（PNG/JPEG/GIF/WebP/BMP；BMP 严格校验：保留字段 0 + DIB 头长度集合） |
| Pi「图处理失败回文字说明」 | 不实现：不做 processImage 缩放/解码验证，魔数命中即回附件（魔数合法但内容损坏的图会被回传，模型侧失败由上游模型处理）——已知差异 |
| OpenCode `OversizedLine`（EXCERPT_CHARS=2000）与页首超长行规则 | `finalizePage`：首行为超长行时摘录一页、非首时本页提前结束；`details.oversizedLine` |
| OpenCode `MAX_MEDIA_INGEST_BYTES` 20MiB、`BinaryFileError`（NUL<consumed） | `media.ts` MAX_MEDIA_BYTES；binary 判定 `firstNulLine <= shownEnd0` |
| OpenCode offset 超出时回尾页 | **不采用**：明确报错（Pi 同款）`起始行 N 超出档案范围（共 T 行）` |
| OpenCode 目录列表/负 offset 尾读、skill://、 codemode | 不采用：目录明确报错指引 ls；负 offset 依既有版夹取为 1；无 skill/codemode 概念（框架无对应能力） |
| OpenCode/Pi 的 ReadOperations 注入抽象 | 不移植：只有一个本地实现，注入面无真实消费者；仅 office 解析器保留 loader 注入（测试有真实使用） |
| officeParser `parseOffice` + config/decompressionLimits/AST | `src/office-read.ts`：动态 import、离线约束 config（allowRemoteAssets:false、extractAttachments:false、不 OCR、ignoreHeadersAndFooters/ignoreSlideMasters:true、资源上限显式）、`renderOfficeLines` |
| officeParser AST → 行渲染 | heading→`#`×level；paragraph/text/code→文字行；list 项→`- `/`N. `(+缩进)；table→行以 `\t` 连 cell；sheet→`## 工作表「名」`；slide→`## 投影片 N（隱藏）`；page→`## 第 N 頁`；note/comment→`註：`/`批註：` 附行；drawing/image/chart/embed/break/header/footer/slideMaster 不占行；未知类型有文字成行 |

## 与既有 read 的行为变更（逐项，均有测试锁定）

保留：参数（path/offset/limit）、行号输出（`N\t内容`）、meta 格式基底
（`[file] T 行，显示 a-b`，office 前缀型别字串仍含「行，显示」子串）、
ReadCache 小文件语义、dedupInContext 触发条件与提示文案、错误文案风格、
空文件 1 行语义、offset 夹取（<1→1；新增小数 floor）。

变更（有意）：
1. **分页截断完整性**（修复既有缺陷）：既有版在「行号前缀已加」后作字元级粗裁，
   会切断行内容；meta 的显示范围亦与实际截断不一致。新版整行裁剪，
   `details.next`/meta 续读 offset 准确。
2. **超长行**：由字元粗裁改为摘录（前 2000 字元）+ `next` 续读，资讯不丢。
3. **limit 校验**：既有版 limit=0 因真值检查回落全量；新版非正整数明确报错（对齐 OpenCode）。
4. **BOM/CR**：首行 BOM 与行尾 CR 剔除（既有版原样输出），对齐 OpenCode。
5. **offset 超界**：由静默回空改为明确错误（对齐 Pi）。
6. **二进制判定**：由全档启发式（isBinary）改为「显示范围内 NUL」——纯 binary
   错误文案沿用风格但含定位（第 N 行含 NUL）；后段 NUL 不再误杀前页。
   含高比例控制字元但无 NUL 的文字档按文字读取（UTF-8 容错解码）。
7. **目录**：EISDIR 原生错误改为明确指引 ls。
8. **缓存范围**：整档入缓存由「全量」收敛为 ≤1MiB 快路径（有界内存）；
   >1MiB 串流不入文字缓存（trackSlice 只存元数据不受影响）；
   office/图片不入文字缓存、office 不适用 slice 去重（无物理行概念）。
9. **新增能力**：图片附件（框架 ImageContent）、Office 结构化读取（软依赖）、
   串流大档、abort 中断、details 扩展（format/next/truncatedBy/officeType 等）。

## 未实现项与理由

- EPUB/TEX/MD/HTML 的 officeParser 结构化委托：md/html 本即文字（纯文字行读取语义正确）；
  epub 为 zip 二进制 → binary/不支持明确报错；tex 当文字。不扩大任务面。
- 图片缩放/格式转换：依赖图像解码，本任务不引入；超上限直接明确报错。
- 目录列表读取：agent 已有独立 ls 工具（kernel/tools/ls.ts），read 不重复占位。
- 远端/SSH operations：本地 fs 单实现，抽象无消费者（最小抽象）。
