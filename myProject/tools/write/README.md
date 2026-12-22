# Write 工具（myProject/tools/write）

整档写入文件：创建或完整覆盖，父目录自动递归创建，UTF-8 编码。
同文件并发写入经变更队列确定性串行化；不同文件并行。写入成功后
既有 ReadCache 自动失效（不回旧内容）。

> 语义边界：Write 只做新建/全量写入/全量覆写。局部替换、补丁、
> 行插入删除等能力不在本工具内（硬边界）。

## Agent 入口

唯一入口：`bin.ts` 的 `createWriteTool(cwd, cache?)`。
签名与既有 write 相容，可直接替换注册点。

## 参数

| 参数 | 类型 | 说明 |
|---|---|---|
| `path` | string（必填） | 目标文件路径（相对 cwd 或绝对路径，`~` 展开沿用 resolvePath） |
| `content` | string（必填） | 完整文件内容；空字串合法（创建空文件）；非字串报错 |

## 行为要点

- **创建/覆盖**：父目录不存在时递归创建；已存在文件完整覆盖（非 append）。
- **路径错误明确化**：空路径/含 NUL → 「非法路径」；目标为目录 →
  「目标是目录」；路径分量为普通档案 → 「路径已存在且不是目录」/
  「路径中有分量不是目录」；权限不足 → 「无法…（权限不足）」；
  磁盘满 → 「磁盘空间不足」。均不改动原档案（失败写入以磁碟实测验证）。
- **并发**：同一档案的写入按登记顺序执行（队列键以 realpath 规范化：
  符号链接别名与 Windows 大小写变体进同一队列；尚未存在以词法路径）；
  任一写失败后队列释放，后续写入不挂死；已中止（AbortSignal）的调用
  在每次 await 检查点报错「Operation aborted」，且不中途释放队列。
- **缓存一致性**：写盘成功后立即 `ReadCache.invalidate(absolute路径)`
  （含去重切片记录），先于最终 abort 检查——abort 情形下磁盘已变、
  缓存亦同步失效，绝不回旧内容。
- **原子性取舍**：采用直接 writeFile（与 Pi 及既有版一致），不使用
  「临时文件 + rename」：rename 会改变 inode/权限/符号链接的既有语义
  （目标为 symlink 时应写穿透而非替换链接本身）。代价：写入途中程序被
  杀可能留下半档——由调用层超时/检查点机制兜底（既有架构惯例）。

## 路径安全边界

工具本身不设目录白名单（与既有惯例一致）：工作区边界由编排层按需套用
`framework/kernel/sandbox.ts` 的 `guardToolsSandbox` 强制（agent-factory
在 `sandboxRoot` 给定时套在全部工具外层）。本工具在文件系统层拒绝：
NUL 路径、目标目录、父路径分量错误、权限错误——明确报错不静默降级。

## 测试

```bash
node --experimental-strip-types myProject/tools/write/tests/write.test.mts
```

断言全部以磁碟实际内容为准（含并发撕裂检测：最终内容必须是某一次
写入的完整内容）。详见 `COMPLIANCE.md` 与 `../READ-WRITE-MIGRATION-REPORT.md`。
