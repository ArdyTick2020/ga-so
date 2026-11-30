/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description Diff 页签：原文与 AI 改动后的并排对照，支持行内词元级增删高亮
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useMemo } from 'react'
import { ContentRegistry } from '@/workbench/content'
import { Lucide } from '@/components/lucide'
import { alignRows, diffInlineTokens, diffStat } from '../shared/diff'
import type { InlineSpan } from '../shared/diff'

/// 打开 diff 页签的入参
export interface DiffTabInput {
    path: string
    title: string
    before: string
    after: string
}

/// 单次渲染的最大行数：超大文件只展示前若干行，避免页面卡死
const MAX_ROWS = 4_000

/**
 * 关闭指定文件的 diff 页签：改动被应用或取消后同步收起
 * @param path 文件 key
 */
export function closeDiffTab(path: string): void {
    ContentRegistry.close?.(`diff:${path}`)
}

/**
 * 打开 diff 页签：同文件只保留一个 diff 页签，重复打开先关旧页
 * @param input 文件与前后文本
 */
export function openDiffTab(input: DiffTabInput): void {
    const key = `diff:${input.path}`
    ContentRegistry.close?.(key)
    ContentRegistry.open?.({
        key,
        label: `Diff · ${input.title}`,
        icon: 'FileDiff',
        render: () => <DiffView before={input.before} after={input.after} title={input.title} path={input.path} />
    })
}

interface DiffViewProps {
    before: string
    after: string
    title: string
    path: string
}

function renderInlineSpans(text: string, spans: InlineSpan[], cls: string) {
    return spans.map((span, idx) => {
        const slice = text.slice(span.from, span.to)
        return span.changed ? <span key={idx} className={cls}>{slice}</span> : <span key={idx}>{slice}</span>
    })
}

/**
 * 并排 diff 视图
 * @param props 前后文本与文件信息
 * @returns diff 节点
 */
function DiffView({ before, after, title, path }: DiffViewProps) {
    const rows = useMemo(() => alignRows(before, after), [before, after])
    const stat = useMemo(() => diffStat(before, after), [before, after])
    const visible = rows.slice(0, MAX_ROWS)

    return (
        <div className="diff-view">
            <div className="diff-view__head">
                <div className="diff-view__title">
                    <Lucide icon="FileDiff" size="1em" />
                    <span className="diff-view__name" title={path}>{title}</span>
                    <span className="diff-view__stat diff-view__stat--add">+{stat.added}</span>
                    <span className="diff-view__stat diff-view__stat--del">-{stat.removed}</span>
                </div>
                <div className="diff-view__legend">
                    <span className="diff-view__legend-item diff-view__legend-item--before">原文</span>
                    <span className="diff-view__legend-item diff-view__legend-item--after">AI 改动后</span>
                </div>
            </div>
            <div className="diff-view__body">
                <div className="diff-view__columns">
                    <div className="diff-view__column-head">原文</div>
                    <div className="diff-view__column-head">AI 改动后</div>
                </div>
                <div className="diff-view__rows">
                    {visible.map((row, index) => {
                        const inline = row.kind === 'change' && row.left && row.right
                            ? diffInlineTokens(row.left.text, row.right.text)
                            : null
                        const leftCls = row.kind === 'del' || (row.kind === 'change' && !inline?.partial)
                            ? 'diff-view__cell--del'
                            : row.kind === 'change' && inline?.partial
                                ? 'diff-view__cell--del-partial'
                                : row.kind === 'add'
                                    ? 'diff-view__cell--empty'
                                    : ''
                        const rightCls = row.kind === 'add' || (row.kind === 'change' && !inline?.partial)
                            ? 'diff-view__cell--add'
                            : row.kind === 'change' && inline?.partial
                                ? 'diff-view__cell--add-partial'
                                : row.kind === 'del'
                                    ? 'diff-view__cell--empty'
                                    : ''

                        return (
                            <div key={index} className="diff-view__row">
                                <div className={['diff-view__cell', leftCls].filter(Boolean).join(' ')}>
                                    <span className="diff-view__no">{row.left?.no ?? ''}</span>
                                    <span className="diff-view__text">
                                        {row.left
                                            ? inline?.partial
                                                ? renderInlineSpans(row.left.text, inline.oldSpans, 'diff-view__inline-del')
                                                : row.left.text
                                            : ''}
                                    </span>
                                </div>
                                <div className={['diff-view__cell', rightCls].filter(Boolean).join(' ')}>
                                    <span className="diff-view__no">{row.right?.no ?? ''}</span>
                                    <span className="diff-view__text">
                                        {row.right
                                            ? inline?.partial
                                                ? renderInlineSpans(row.right.text, inline.newSpans, 'diff-view__inline-add')
                                                : row.right.text
                                            : ''}
                                    </span>
                                </div>
                            </div>
                        )
                    })}
                    {rows.length > MAX_ROWS ? (
                        <div className="diff-view__more">差异行过多，仅展示前 {MAX_ROWS} 行，请应用后直接在编辑器中查看。</div>
                    ) : null}
                    {!rows.length ? <div className="diff-view__empty">文件内容没有差异</div> : null}
                </div>
            </div>
        </div>
    )
}

export { DiffView }
