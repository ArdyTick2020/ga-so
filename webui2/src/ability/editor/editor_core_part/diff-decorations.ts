/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 编辑器内联 diff：新增行标绿、删除行以红色块补在锚点旁，行内微调仅高亮变化片段，行号槽显示 +/-
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { RangeSet, StateEffect, StateField } from '@codemirror/state'
import type { EditorState, Range } from '@codemirror/state'
import { Decoration, EditorView, GutterMarker, WidgetType, gutter } from '@codemirror/view'
import type { DecorationSet } from '@codemirror/view'
import { diffInlineTokens, diffRaw } from '../shared/diff'
import type { InlineSpan } from '../shared/diff'

/// 新增行高亮描述：整行新增或行内局部新增片段
export interface AddedLineMark {
    lineNo: number
    partial: boolean
    changedSpans: InlineSpan[]
}

/// 删除行块中的单行描述：整行删除或行内局部删除片段
export interface DeletedLineMark {
    text: string
    partial: boolean
    spans: InlineSpan[]
}

/// 内联 diff 数据：新增行明细与「删除行锚点 → 被删行明细」
export interface DiffMark {
    addedLines: AddedLineMark[]
    deletedAfter: Map<number, DeletedLineMark[]>
    added: number
    removed: number
}

/// 设置 / 清除内联 diff 的效果
export const setDiffMark = StateEffect.define<DiffMark | null>()

/// 行号槽标记：新增行 +
class AddSign extends GutterMarker {
    toDOM(): Node {
        const el = document.createElement('span')
        el.className = 'cm-diff-sign cm-diff-sign--add'
        el.textContent = '+'
        return el
    }
}

/// 行号槽标记：删除行 -
class DelSign extends GutterMarker {
    toDOM(): Node {
        const el = document.createElement('span')
        el.className = 'cm-diff-sign cm-diff-sign--del'
        el.textContent = '-'
        return el
    }
}

const ADD_SIGN = new AddSign()
const DEL_SIGN = new DelSign()

function sameDeletedLine(a: DeletedLineMark, b: DeletedLineMark): boolean {
    if (a.text !== b.text || a.partial !== b.partial || a.spans.length !== b.spans.length) return false
    return a.spans.every((s, idx) => {
        const o = b.spans[idx]
        return s.from === o.from && s.to === o.to && s.changed === o.changed
    })
}

/// 删除行块：整行删除标红底红字；局部修改仅把被删改的词元标红，保持其余可读
class DeletedBlock extends WidgetType {
    constructor(readonly lines: DeletedLineMark[]) {
        super()
    }

    eq(other: DeletedBlock): boolean {
        return other.lines.length === this.lines.length && other.lines.every((line, index) => sameDeletedLine(line, this.lines[index]))
    }

    toDOM(): HTMLElement {
        const wrap = document.createElement('div')
        wrap.className = 'cm-diff-del-block'
        this.lines.forEach(item => {
            const row = document.createElement('div')
            row.className = item.partial ? 'cm-diff-del-line cm-diff-del-line--partial' : 'cm-diff-del-line'
            const sign = document.createElement('span')
            sign.className = 'cm-diff-del-sign'
            sign.textContent = '-'
            const text = document.createElement('span')
            text.className = item.partial ? 'cm-diff-del-text cm-diff-del-text--partial' : 'cm-diff-del-text'
            if (item.partial && item.spans.length) {
                item.spans.forEach(span => {
                    const seg = document.createElement('span')
                    seg.textContent = item.text.slice(span.from, span.to)
                    if (span.changed) seg.className = 'cm-diff-del-inline'
                    text.append(seg)
                })
            } else {
                text.textContent = item.text || ' '
            }
            row.append(sign, text)
            wrap.append(row)
        })
        return wrap
    }

    get estimatedHeight(): number {
        return this.lines.length * 24
    }

    ignoreEvent(): boolean {
        return true
    }
}

/// 字段值：装饰 + 行号槽标记 + 统计
interface DiffState {
    decorations: DecorationSet
    markers: RangeSet<GutterMarker>
    added: number
    removed: number
}

const EMPTY: DiffState = {
    decorations: Decoration.none,
    markers: RangeSet.empty,
    added: 0,
    removed: 0
}

/**
 * 根据 diff 结果生成字段值：整行新增标绿、行内微调仅标改动的 token，删除行以块组件插在锚点旁
 * @param mark 内联 diff 数据
 * @param state 编辑器状态
 * @returns 字段值
 */
function buildState(mark: DiffMark | null, state: EditorState): DiffState {
    if (!mark || (!mark.added && !mark.removed)) return EMPTY
    const doc = state.doc
    const lines = doc.lines
    const decorations: Array<Range<Decoration>> = []
    const markers: Array<Range<GutterMarker>> = []
    const addFullClass = Decoration.line({ class: 'cm-diff-add' })
    const addPartialClass = Decoration.line({ class: 'cm-diff-add-partial' })
    const addInlineMark = Decoration.mark({ class: 'cm-diff-add-inline' })
    const addLineSet = new Set<number>()

    for (const item of mark.addedLines) {
        if (item.lineNo < 1 || item.lineNo > lines) continue
        addLineSet.add(item.lineNo)
        const line = doc.line(item.lineNo)
        if (item.partial && item.changedSpans.length) {
            decorations.push(addPartialClass.range(line.from))
            for (const span of item.changedSpans) {
                const from = line.from + span.from
                const to = Math.min(line.to, line.from + span.to)
                if (from < to) decorations.push(addInlineMark.range(from, to))
            }
        } else {
            decorations.push(addFullClass.range(line.from))
        }
        markers.push(ADD_SIGN.range(line.from))
    }

    for (const [anchor, removed] of mark.deletedAfter) {
        if (!removed.length) continue
        const widget = Decoration.widget({
            widget: new DeletedBlock(removed),
            block: true,
            // 文首的删除块放到第 1 行之前，避免块组件把第 1 行拆成空行
            side: anchor <= 0 ? -1 : 1
        })
        if (anchor <= 0) {
            decorations.push(widget.range(0))
            // 若第 1 行本身没有新增标记，也在第 1 行旁挂一个 '-' 提示（删除块自身由 widgetMarker 显示 '-'）
            if (lines >= 1 && !addLineSet.has(1)) {
                markers.push(DEL_SIGN.range(doc.line(1).from))
            }
            continue
        }
        if (anchor > lines) continue
        decorations.push(widget.range(doc.line(anchor).to))
        // 纯删除块且锚点行不是新增行时在锚点行也标 '-'；若锚点行自身是新增行，保留它的 '+'，删除块靠 widgetMarker 显 '-'
        if (!addLineSet.has(anchor)) {
            markers.push(DEL_SIGN.range(doc.line(anchor).from))
        }
    }

    return {
        decorations: Decoration.set(decorations, true),
        markers: RangeSet.of(markers, true),
        added: mark.added,
        removed: mark.removed
    }
}

/// 字段：保存内联 diff，文档变化时按位置映射，收到效果时重算
const diffField = StateField.define<DiffState>({
    create: () => EMPTY,
    update(value, tr) {
        let next: DiffState = {
            decorations: value.decorations.map(tr.changes),
            markers: value.markers.map(tr.changes),
            added: value.added,
            removed: value.removed
        }
        for (const effect of tr.effects) {
            if (effect.is(setDiffMark)) next = buildState(effect.value, tr.state)
        }
        return next
    },
    provide: field => EditorView.decorations.from(field, value => value.decorations)
})

/// 行号槽：宽度固定，准确按当前行（line.from）与删除块组件（DeletedBlock）渲染 +/- 标记
const diffGutter = gutter({
    class: 'cm-diff-gutter',
    lineMarker: (view, line) => {
        const state = view.state.field(diffField, false)
        if (!state || !state.markers.size) return null
        let hit: GutterMarker | null = null
        state.markers.between(line.from, line.from, (_from, _to, marker) => {
            hit = marker
            return false
        })
        return hit
    },
    widgetMarker: (_view, widget) => (widget instanceof DeletedBlock ? DEL_SIGN : null),
    lineMarkerChange: update =>
        update.state.field(diffField, false) !== update.startState.field(diffField, false)
})

/// 内联 diff 扩展：字段 + 行号槽
export const inlineDiffExtension = [diffField, diffGutter]

/**
 * 生成设置内联 diff 的效果：相邻「删除块 + 新增块」配对计算行内 token 级差异
 * @param before 原文
 * @param after 新文
 * @returns 可 dispatch 的效果；无差异时返回清除效果
 */
export function diffMarkEffect(before: string, after: string): StateEffect<DiffMark | null> {
    const { rows, added, removed } = diffRaw(before, after)
    if (!added && !removed) return setDiffMark.of(null)

    const addedLines: AddedLineMark[] = []
    const deletedAfter = new Map<number, DeletedLineMark[]>()
    let newLineNo = 0
    let idx = 0

    while (idx < rows.length) {
        if (rows[idx].kind === 'equal') {
            newLineNo += 1
            idx += 1
            continue
        }

        const anchor = newLineNo
        const dels: string[] = []
        const adds: string[] = []
        while (idx < rows.length && rows[idx].kind === 'del') {
            dels.push(rows[idx].text)
            idx += 1
        }
        while (idx < rows.length && rows[idx].kind === 'add') {
            adds.push(rows[idx].text)
            idx += 1
        }

        const pairCount = Math.min(dels.length, adds.length)
        const delMarks: DeletedLineMark[] = []

        for (let k = 0; k < dels.length; k += 1) {
            if (k < pairCount) {
                const inline = diffInlineTokens(dels[k], adds[k])
                delMarks.push({
                    text: dels[k],
                    partial: inline.partial,
                    spans: inline.oldSpans
                })
            } else {
                delMarks.push({ text: dels[k], partial: false, spans: [] })
            }
        }

        if (delMarks.length) {
            const existing = deletedAfter.get(anchor) ?? []
            deletedAfter.set(anchor, [...existing, ...delMarks])
        }

        for (let k = 0; k < adds.length; k += 1) {
            newLineNo += 1
            if (k < pairCount) {
                const inline = diffInlineTokens(dels[k], adds[k])
                addedLines.push({
                    lineNo: newLineNo,
                    partial: inline.partial,
                    changedSpans: inline.newSpans.filter(span => span.changed)
                })
            } else {
                addedLines.push({ lineNo: newLineNo, partial: false, changedSpans: [] })
            }
        }
    }

    return setDiffMark.of({ addedLines, deletedAfter, added, removed })
}
