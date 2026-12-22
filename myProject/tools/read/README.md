# Read 工具（myProject/tools/read）

读取文件内容并返回带行号的结果。支持相对/绝对路径（含 `~` 展开）、
`offset`/`limit` 分页、大文件串流分段读取、图片附件、以及
DOCX/XLSX/PPTX/PDF/ODF/RTF 等结构化文档的保持结构行渲染。

## Agent 入口

唯一入口：`bin.ts` 的 `createReadTool(cwd, cache?, options?)`。
签名与既有 read（agent / framework/kernel）相容，可直接替换注册点。

## 参数

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `path` | string（必填） | — | 文件路径，相对 cwd 或绝对路径 |
| `offset` | number | 1 | 起始行号（1 起）；小于 1 夹取为 1；小数向下取整；非数字报错 |
| `limit` | number | 不限（仍受单页上限） | 最多读取行数；必须为正整数，0/负数/小数报错 |

嵌入者选项（`createReadTool` 第三参）：`dedupInContext`（同范围重复读拦截，
依赖 ReadCache）、`maxLines`（默认 2000）、`maxBytes`（默认 50KiB，含行号前缀）、
`loadOfficeParser`（office 解析器注入，主要供测试）。

## 行为要点

- **分页与续读**：每页至多 2000 行 / 50KiB（以行号前缀加权字节计）；未读完时
  meta 行给出续读提示（如「还有 N 行（使用 offset=K 继续读取）」），
  `details.next` 为下一页起始行。连续分页拼接与原文件逐行一致（不丢、不重）。
- **超长行**：单行超过单页字节上限时，页面在它之前结束；以该行为首行请求时
  只显示前 2000 字元摘录并标明真实大小，`next` 指向下一行。
- **行数语义**：按 `\n` 分段（split 语义，与既有 read 一致）：`a\n` 为 2 行
  （含尾空行），空文件为 1 行。行尾 `\r` 被剔除（CRLF 文件显示干净），
  文件首行 BOM 被剔除。
- **大文件**：≤1MiB 走 buffer 快路径（可命中 ReadCache）；>1MiB 串流选行，
  内存不随文件大小增长。offset 超出档案范围时明确报错（需扫描得知总行数，
  串流为此读至文件尾部）。
- **二进制**：所显示范围内出现 NUL 字节即明确报错；NUL 只在后续行时
  前页不受影响。目录路径明确报错并指引 ls 工具。
- **图片**：以魔数侦测 PNG/JPEG/GIF/WebP/BMP（副档名不可信时以内容为准），
  以 `{type:"image"}` 附件块返回（框架确实支持 ImageContent）；上限 20MiB，
  超限明确报错。不做自动缩放。
- **Office/结构化文档**：副档名命中 docx/xlsx/pptx/docm/xlsm/pptm/xltx/
  xltm/dotx/dotm/potx/potm/odt/ods/odp/odg/pdf/rtf，或内容魔数 `%PDF-` 时，
  委托 officeParser 解析后渲染为结构行：标题 `#`、表格行以 `\t` 连 cell、
  `## 工作表「名」`、`## 投影片 N`、`## 第 N 頁`，再走同一分页逻辑。
  损坏/加密/不支持的檔案明确报错。

## Office 软依赖（重要）

结构化解析后端 officeParser 不随仓库附带（其传递依赖 pdfjs-dist 等
体积与部署面过大）。未安装时 Office 檔案给出明确错误（含安装指引），
纯文本与图片读取不受影响。启用方式（在我Project 根目录）：

```bash
npm install officeparser@8.9.1
```

解析在离线/沙箱约束下运行：`allowRemoteAssets:false`、
`extractAttachments:false`、不做 OCR、资源上限（解压总量 256MiB /
ZIP 条目 10000 / XML 元素 200 万 / 表格 cell 100 万）显式设定。
CSV 当作文本行读取（行=行，无结构损失）。

## 测试

```bash
node --experimental-strip-types myProject/tools/read/tests/read.test.mts
# 含 office 真测（本机已装 officeparser 时经环境变量指定入口）：
READ_TEST_OFFICEPARSER=/path/to/node_modules/officeparser/dist/index.mjs \
  node --experimental-strip-types myProject/tools/read/tests/read.test.mts
```

无 officeparser 时 Office 组标记 SKIP，其余组完整执行。
详见 `COMPLIANCE.md` 与 `../READ-WRITE-MIGRATION-REPORT.md`。
