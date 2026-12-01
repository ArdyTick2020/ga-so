/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 行级 diff：编辑器内联高亮与侧栏卡片、Diff 页签共用的纯函数
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

/// 展示用 diff 行类型：gap 是折叠上下文时的省略占位
export type DiffLineKind = 'equal' | 'add' | 'del' | 'gap'

/**
 * 一行 diff 结果
 * - {@link kind} 行类型
 * - {@link oldNo} 原文行号，仅 equal / del 有
 * - {@link newNo} 新文行号，仅 equal / add 有
 * - {@link text} 行内容
 */
export interface DiffLine {
    kind: DiffLineKind
    oldNo?: number
    newNo?: number
    text: string
}

/// 逐行 diff 的原始输出：不做上下文折叠
export interface RawDiff {
    rows: DiffLine[]
    added: number
    removed: number
}

/// 行内局部差异片段：行内 UTF-16 起止偏移与是否发生变更
export interface InlineSpan {
    from: number
    to: number
    changed: boolean
}

/// 行内 token 级差异结果：partial 为 true 时说明两行有足够公共前缀/片段，仅高亮改动部分
export interface InlineDiffResult {
    partial: boolean
    oldSpans: InlineSpan[]
    newSpans: InlineSpan[]
}

/// 并排视图一行：两侧各自带行号与文本，null 表示该侧空缺
export interface AlignedRow {
    left: { no: number; text: string } | null
    right: { no: number; text: string } | null
    kind: 'equal' | 'change' | 'del' | 'add'
}

/// LCS 最大单元格数：超过后降级为整文件全删 + 全增，避免大文件卡死界面
const MAX_LCS_CELLS = 6_000_000

/**
 * 按行切分：统一换行符，并去掉末尾空行带来的假差异
 * @param text 文本
 * @returns 行数组
 */
export function splitLines(text: string): string[] {
    if (!text) return []
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
    return lines
}

/**
 * 计算逐行差异：LCS 回溯，返回带行号的完整结果
 * @param before 原文
 * @param after 新文
 * @returns 逐行结果与增删行数
 */
export function diffRaw(before: string, after: string): RawDiff {
    const oldLines = splitLines(before)
    const newLines = splitLines(after)
    const n = oldLines.length
    const m = newLines.length

    if ((n + 1) * (m + 1) > MAX_LCS_CELLS) {
        return {
            rows: [
                ...oldLines.map((text, index) => ({ kind: 'del' as const, oldNo: index + 1, text })),
                ...newLines.map((text, index) => ({ kind: 'add' as const, newNo: index + 1, text }))
            ],
            added: m,
            removed: n
        }
    }

    const width = m + 1
    const dp = new Uint32Array((n + 1) * width)
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            dp[i * width + j] = oldLines[i] === newLines[j]
                ? dp[(i + 1) * width + j + 1] + 1
                : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1])
        }
    }

    const rows: DiffLine[] = []
    let i = 0
    let j = 0
    while (i < n && j < m) {
        if (oldLines[i] === newLines[j]) {
            rows.push({ kind: 'equal', oldNo: i + 1, newNo: j + 1, text: oldLines[i] })
            i += 1
            j += 1
        } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
            rows.push({ kind: 'del', oldNo: i + 1, text: oldLines[i] })
            i += 1
        } else {
            rows.push({ kind: 'add', newNo: j + 1, text: newLines[j] })
            j += 1
        }
    }
    while (i < n) {
        rows.push({ kind: 'del', oldNo: i + 1, text: oldLines[i] })
        i += 1
    }
    while (j < m) {
        rows.push({ kind: 'add', newNo: j + 1, text: newLines[j] })
        j += 1
    }

    return {
        rows,
        added: rows.filter(row => row.kind === 'add').length,
        removed: rows.filter(row => row.kind === 'del').length
    }
}

/**
 * 折叠远端上下文：每组改动前后各保留 context 行，断开处插入 gap
 * @param raw 逐行结果
 * @param context 上下文行数
 * @returns 展示用 diff 行；完全一致时为空数组
 */
export function diffLines(before: string, after: string, context = 3): DiffLine[] {
    const { rows } = diffRaw(before, after)
    if (!rows.some(row => row.kind !== 'equal')) return []

    const keep = new Uint8Array(rows.length)
    rows.forEach((row, index) => {
        if (row.kind === 'equal') return
        const from = Math.max(0, index - context)
        const to = Math.min(rows.length - 1, index + context)
        for (let cursor = from; cursor <= to; cursor += 1) keep[cursor] = 1
    })

    const result: DiffLine[] = []
    let skipping = false
    rows.forEach((row, index) => {
        if (keep[index]) {
            result.push(row)
            skipping = false
            return
        }
        if (skipping) return
        result.push({ kind: 'gap', text: '' })
        skipping = true
    })
    return result
}

/**
 * 生成并排视图：把连续的删除 / 新增配对到同一行，方便比照
 * @param before 原文
 * @param after 新文
 * @returns 并排行
 */
export function alignRows(before: string, after: string): AlignedRow[] {
    const { rows } = diffRaw(before, after)
    const result: AlignedRow[] = []
    let cursor = 0

    while (cursor < rows.length) {
        const row = rows[cursor]
        if (row.kind === 'equal') {
            result.push({
                left: { no: row.oldNo ?? 0, text: row.text },
                right: { no: row.newNo ?? 0, text: row.text },
                kind: 'equal'
            })
            cursor += 1
            continue
        }

        const removed: DiffLine[] = []
        const added: DiffLine[] = []
        while (cursor < rows.length && rows[cursor].kind !== 'equal') {
            if (rows[cursor].kind === 'del') removed.push(rows[cursor])
            if (rows[cursor].kind === 'add') added.push(rows[cursor])
            cursor += 1
        }
        const pairs = Math.max(removed.length, added.length)
        for (let index = 0; index < pairs; index += 1) {
            const left = removed[index]
            const right = added[index]
            result.push({
                left: left ? { no: left.oldNo ?? 0, text: left.text } : null,
                right: right ? { no: right.newNo ?? 0, text: right.text } : null,
                kind: left && right ? 'change' : left ? 'del' : 'add'
            })
        }
    }
    return result
}

/**
 * 统计增删行数
 * @param before 原文
 * @param after 新文
 * @returns 增加与删除的行数
 */
export function diffStat(before: string, after: string): { added: number; removed: number } {
    const { added, removed } = diffRaw(before, after)
    return { added, removed }
}

/// 行内分词：标识符/数字、连续空白、单个标点符号
const INLINE_TOKEN_RE = /[A-Za-z0-9_$\u4e00-\u9fa5]+|\s+|[^\sA-Za-z0-9_$\u4e00-\u9fa5]/g

function tokenizeLine(line: string): Array<{ text: string; from: number; to: number }> {
    const tokens: Array<{ text: string; from: number; to: number }> = []
    INLINE_TOKEN_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = INLINE_TOKEN_RE.exec(line)) !== null) {
        tokens.push({
            text: match[0],
            from: match.index,
            to: match.index + match[0].length
        })
    }
    return tokens
}

function mergeSpans(spans: InlineSpan[]): InlineSpan[] {
    const merged: InlineSpan[] = []
    for (const span of spans) {
        if (span.from >= span.to) continue
        const prev = merged[merged.length - 1]
        if (prev && prev.changed === span.changed && prev.to === span.from) {
            prev.to = span.to
        } else {
            merged.push({ ...span })
        }
    }
    return merged
}

/**
 * 计算同一组改动中「旧行 ↔ 新行」的字符/词元级差异片段
 * @param oldLine 旧行文本
 * @param newLine 新行文本
 * @returns 行内差异片段及是否适用局部高亮
 */
export function diffInlineTokens(oldLine: string, newLine: string): InlineDiffResult {
    if (oldLine === newLine) {
        return {
            partial: true,
            oldSpans: oldLine ? [{ from: 0, to: oldLine.length, changed: false }] : [],
            newSpans: newLine ? [{ from: 0, to: newLine.length, changed: false }] : []
        }
    }
    const oldTokens = tokenizeLine(oldLine)
    const newTokens = tokenizeLine(newLine)
    const n = oldTokens.length
    const m = newTokens.length

    if (!n || !m || n * m > 40_000) {
        return {
            partial: false,
            oldSpans: oldLine ? [{ from: 0, to: oldLine.length, changed: true }] : [],
            newSpans: newLine ? [{ from: 0, to: newLine.length, changed: true }] : []
        }
    }

    const width = m + 1
    const dp = new Uint16Array((n + 1) * width)
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            dp[i * width + j] = oldTokens[i].text === newTokens[j].text
                ? dp[(i + 1) * width + j + 1] + 1
                : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1])
        }
    }

    const oldSpans: InlineSpan[] = []
    const newSpans: InlineSpan[] = []
    let commonNonWs = 0
    let i = 0
    let j = 0
    while (i < n && j < m) {
        if (oldTokens[i].text === newTokens[j].text) {
            if (oldTokens[i].text.trim()) commonNonWs += oldTokens[i].text.trim().length
            oldSpans.push({ from: oldTokens[i].from, to: oldTokens[i].to, changed: false })
            newSpans.push({ from: newTokens[j].from, to: newTokens[j].to, changed: false })
            i += 1
            j += 1
        } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
            oldSpans.push({ from: oldTokens[i].from, to: oldTokens[i].to, changed: true })
            i += 1
        } else {
            newSpans.push({ from: newTokens[j].from, to: newTokens[j].to, changed: true })
            j += 1
        }
    }
    while (i < n) {
        oldSpans.push({ from: oldTokens[i].from, to: oldTokens[i].to, changed: true })
        i += 1
    }
    while (j < m) {
        newSpans.push({ from: newTokens[j].from, to: newTokens[j].to, changed: true })
        j += 1
    }

    const maxLen = Math.max(oldLine.trim().length, newLine.trim().length, 1)
    const partial = commonNonWs / maxLen >= 0.25

    if (!partial) {
        return {
            partial: false,
            oldSpans: oldLine ? [{ from: 0, to: oldLine.length, changed: true }] : [],
            newSpans: newLine ? [{ from: 0, to: newLine.length, changed: true }] : []
        }
    }

    return {
        partial: true,
        oldSpans: mergeSpans(oldSpans),
        newSpans: mergeSpans(newSpans)
    }
}

/// 单个变更块（Hunk）：用于折叠展示与跨处跳转
export interface DiffHunk {
    index: number
    oldStart: number
    oldLines: number
    newStart: number
    newLines: number
    rowStart: number
    rowEnd: number
    header: string
}

/// 折叠态 Diff 列表项：要么是可见的对齐行，要么是可展开的省略折叠槽
export type FoldedDiffEntry =
    | {
          kind: 'hunk'
          hunk: DiffHunk
      }
    | {
          kind: 'row'
          rowIndex: number
          hunkIndex: number
          row: AlignedRow
      }
    | {
          kind: 'gap'
          gapId: string
          startRow: number
          endRow: number
          count: number
      }

function formatHunkHeader(oldStart: number, oldLines: number, newStart: number, newLines: number): string {
    return `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`
}

/**
 * 提取所有变更 Hunk（含上下 context 行，合并重叠上下文区间）
 * @param before 原文
 * @param after 新文
 * @param context 每处变更前后保留的上下文行数（默认 3）
 * @param preAligned 可选复用已计算好的 alignRows 结果
 */
export function extractDiffHunks(
    before: string,
    after: string,
    context = 3,
    preAligned?: AlignedRow[]
): DiffHunk[] {
    const rows = preAligned ?? alignRows(before, after)
    if (!rows.length) return []

    const changedIndices: number[] = []
    for (let idx = 0; idx < rows.length; idx += 1) {
        if (rows[idx].kind !== 'equal') changedIndices.push(idx)
    }
    if (!changedIndices.length) return []

    const ctx = Math.max(0, Math.floor(context))
    const ranges: Array<{ start: number; end: number }> = []
    for (const idx of changedIndices) {
        const start = Math.max(0, idx - ctx)
        const end = Math.min(rows.length - 1, idx + ctx)
        const prev = ranges[ranges.length - 1]
        if (prev && start <= prev.end + 1) {
            prev.end = Math.max(prev.end, end)
        } else {
            ranges.push({ start, end })
        }
    }

    return ranges.map((range, index) => {
        let oldStart = 0
        let newStart = 0
        let oldLines = 0
        let newLines = 0
        for (let i = range.start; i <= range.end; i += 1) {
            const row = rows[i]
            if (row.left) {
                if (!oldStart) oldStart = row.left.no
                oldLines += 1
            }
            if (row.right) {
                if (!newStart) newStart = row.right.no
                newLines += 1
            }
        }
        return {
            index,
            oldStart: oldStart || 1,
            oldLines,
            newStart: newStart || 1,
            newLines,
            rowStart: range.start,
            rowEnd: range.end,
            header: formatHunkHeader(oldStart || 1, oldLines, newStart || 1, newLines)
        }
    })
}

/**
 * 生成 SourceTree 风格的折叠 Diff 视图条目：
 * - 仅显示变更 hunk 及前后 context 行
 * - 连续未修改区域以 `gap` 条目折叠，支持按 gapId 单独展开
 * - 无差异时回退保留上下文行
 */
export function alignRowsFolded(
    before: string,
    after: string,
    options?: { context?: number; expandedGaps?: ReadonlySet<string> }
): {
    rows: AlignedRow[]
    hunks: DiffHunk[]
    entries: FoldedDiffEntry[]
} {
    const context = options?.context ?? 3
    const expandedGaps = options?.expandedGaps
    const rows = alignRows(before, after)
    const hunks = extractDiffHunks(before, after, context, rows)

    if (!rows.length) {
        return { rows, hunks, entries: [] }
    }

    if (!hunks.length) {
        return {
            rows,
            hunks,
            entries: rows.map((row, rowIndex) => ({
                kind: 'row' as const,
                rowIndex,
                hunkIndex: -1,
                row
            }))
        }
    }

    const entries: FoldedDiffEntry[] = []
    let cursor = 0

    const pushGapOrRows = (startRow: number, endRow: number): void => {
        if (endRow < startRow) return
        const count = endRow - startRow + 1
        // 仅省略 1~2 行时直接展示比折叠按钮更简洁
        if (count <= 2) {
            for (let r = startRow; r <= endRow; r += 1) {
                entries.push({ kind: 'row', rowIndex: r, hunkIndex: -1, row: rows[r] })
            }
            return
        }
        const gapId = `gap:${startRow}-${endRow}`
        if (expandedGaps?.has(gapId)) {
            for (let r = startRow; r <= endRow; r += 1) {
                entries.push({ kind: 'row', rowIndex: r, hunkIndex: -1, row: rows[r] })
            }
            return
        }
        entries.push({ kind: 'gap', gapId, startRow, endRow, count })
    }

    for (const hunk of hunks) {
        if (cursor < hunk.rowStart) {
            pushGapOrRows(cursor, hunk.rowStart - 1)
        }
        entries.push({ kind: 'hunk', hunk })
        for (let r = hunk.rowStart; r <= hunk.rowEnd; r += 1) {
            entries.push({ kind: 'row', rowIndex: r, hunkIndex: hunk.index, row: rows[r] })
        }
        cursor = hunk.rowEnd + 1
    }

    if (cursor <= rows.length - 1) {
        pushGapOrRows(cursor, rows.length - 1)
    }

    return { rows, hunks, entries }
}

