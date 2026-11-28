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
