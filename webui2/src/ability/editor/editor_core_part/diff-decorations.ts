/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 编辑器内联 diff：新增行整行标绿、删除行以红色块补在锚点下方，行号槽显示 +/-
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { RangeSet, StateEffect, StateField } from '@codemirror/state'
import type { EditorState, Range } from '@codemirror/state'
import { Decoration, EditorView, GutterMarker, WidgetType, gutter } from '@codemirror/view'
import type { DecorationSet } from '@codemirror/view'
import { diffRaw } from '../shared/diff'

/// 内联 diff 数据：新增行号集合与「删除行锚点 → 被删文本」
export interface DiffMark {
    addedLines: number[]
    deletedAfter: Map<number, string[]>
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

/// 行号槽标记：删除行（挂在锚点行上）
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

/// 删除行块：整行红底红字，行首带减号
class DeletedBlock extends WidgetType {
    constructor(readonly lines: string[]) {
        super()
    }

    eq(other: DeletedBlock): boolean {
        return other.lines.length === this.lines.length && other.lines.every((line, index) => line === this.lines[index])
    }

    toDOM(): HTMLElement {
        const wrap = document.createElement('div')
        wrap.className = 'cm-diff-del-block'
        this.lines.forEach(line => {
            const row = document.createElement('div')
            row.className = 'cm-diff-del-line'
            const sign = document.createElement('span')
            sign.className = 'cm-diff-del-sign'
            sign.textContent = '-'
            const text = document.createElement('span')
            text.className = 'cm-diff-del-text'
            text.textContent = line || ' '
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
 * 根据 diff 结果生成字段值：新增行整行装饰，删除行以块组件插在锚点后
 * @param mark 内联 diff 数据
 * @param view 挂载中的视图（用于定位行）
 * @returns 字段值
 */
function buildState(mark: DiffMark | null, state: EditorState): DiffState {
    if (!mark || (!mark.added && !mark.removed)) return EMPTY
    const doc = state.doc
    const lines = doc.lines
    const decorations: Array<Range<Decoration>> = []
    const markers: Array<Range<GutterMarker>> = []
    const addClass = Decoration.line({ class: 'cm-diff-add' })

    for (const lineNo of mark.addedLines) {
        if (lineNo < 1 || lineNo > lines) continue
        const line = doc.line(lineNo)
        decorations.push(addClass.range(line.from))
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
            continue
        }
        if (anchor > lines) continue
        decorations.push(widget.range(doc.line(anchor).to))
        // 删除标记落在锚点行：行号槽同时出现减号
        markers.push(DEL_SIGN.range(doc.line(anchor).from))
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

/// 行号槽：宽度固定，避免出现 +/- 时正文左右跳动
const diffGutter = gutter({
    class: 'cm-diff-gutter',
    lineMarker: view => {
        const state = view.state.field(diffField, false)
        if (!state || !state.markers.size) return null
        const line = view.state.doc.lineAt(view.state.selection.main.head)
        let hit: GutterMarker | null = null
        state.markers.between(line.from, line.from, (_from, _to, marker) => {
            hit = marker
            return false
        })
        return hit
    }
})

/// 内联 diff 扩展：字段 + 行号槽
export const inlineDiffExtension = [diffField, diffGutter]

/**
 * 生成设置内联 diff 的效果
 * @param before 原文
 * @param after 新文
 * @returns 可 dispatch 的效果；无差异时返回清除效果
 */
export function diffMarkEffect(before: string, after: string): StateEffect<DiffMark | null> {
    const { rows, added, removed } = diffRaw(before, after)
    if (!added && !removed) return setDiffMark.of(null)

    const addedLines: number[] = []
    const deletedAfter = new Map<number, string[]>()
    let newLineNo = 0

    for (const row of rows) {
        if (row.kind === 'equal') {
            newLineNo += 1
            continue
        }
        if (row.kind === 'add') {
            newLineNo += 1
            addedLines.push(newLineNo)
            continue
        }
        // 删除行没有新行号，挂到上一行（newLineNo）之后
        const list = deletedAfter.get(newLineNo) ?? []
        list.push(row.text)
        deletedAfter.set(newLineNo, list)
    }

    return setDiffMark.of({ addedLines, deletedAfter, added, removed })
}
