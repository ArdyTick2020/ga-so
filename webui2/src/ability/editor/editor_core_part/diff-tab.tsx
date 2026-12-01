/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description Diff 页签：SourceTree 式折叠上下文对照，支持展开省略区域、整文件切换与跨文件/块导航
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useEffect, useMemo, useRef, useState } from 'react'
import { ContentRegistry } from '@/workbench/content'
import { useAutoRef } from '@/workbench/useAutoRef'
import { Lucide } from '@/components/lucide'
import { alignRowsFolded, diffInlineTokens, diffStat } from '../shared/diff'
import type { AlignedRow, InlineSpan } from '../shared/diff'
import { navigateStagedChange, readStagedEdit, readStagedNavState } from './logic'

/// 打开 diff 页签的入参
export interface DiffTabInput {
    path: string
    title: string
    before: string
    after: string
}

/// 单次渲染的最大行数：超大文件只展示前若干行，避免页面卡死
const MAX_ROWS = 4_000
/// 折叠模式默认上下保留行数
const DEFAULT_CONTEXT_LINES = 3

/**
 * 关闭指定文件的 diff 页签：改动被应用或取消后同步收起
 * @param path 文件 key
 */
export function closeDiffTab(path: string): void {
    ContentRegistry.close?.(`diff:${path}`)
}

/**
 * 打开 diff 页签：同文件只保留一个 diff 页签，若已打开则激活并刷新视图（保持折叠与滚动状态）
 * @param input 文件与前后文本
 */
export function openDiffTab(input: DiffTabInput): void {
    const key = `diff:${input.path}`
    const render = () => <DiffView before={input.before} after={input.after} title={input.title} path={input.path} />
    if (ContentRegistry.activeKey?.() === key) {
        ContentRegistry.update?.(key, { label: `Diff · ${input.title}`, render })
        return
    }
    ContentRegistry.open?.({
        key,
        label: `Diff · ${input.title}`,
        icon: 'FileDiff',
        render
    })
    ContentRegistry.update?.(key, { label: `Diff · ${input.title}`, render })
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

function renderDiffRow(row: AlignedRow, key: string | number) {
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
        <div key={key} className="diff-view__row">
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
}

/**
 * 并排 diff 视图（默认 SourceTree 风格折叠上下文，支持按块展开与全文切换）
 * @param props 前后文本与文件信息
 * @returns diff 节点
 */
function DiffView({ before, after, title, path }: DiffViewProps) {
    const liveStaged = useAutoRef(() => readStagedEdit(path))
    const nav = useAutoRef(() => readStagedNavState())
    const activeBefore = liveStaged?.before ?? before
    const activeAfter = liveStaged?.after ?? after

    const [showAll, setShowAll] = useState(false)
    const [expandedGaps, setExpandedGaps] = useState<Set<string>>(() => new Set())
    const hunkRefs = useRef<Map<number, HTMLDivElement>>(new Map())

    const folded = useMemo(
        () => alignRowsFolded(activeBefore, activeAfter, {
            context: DEFAULT_CONTEXT_LINES,
            expandedGaps
        }),
        [activeBefore, activeAfter, expandedGaps]
    )
    const stat = useMemo(() => diffStat(activeBefore, activeAfter), [activeBefore, activeAfter])

    const activeHunkForFile = nav.activePath === path ? nav.activeHunkIndex : -1

    useEffect(() => {
        setExpandedGaps(new Set())
    }, [activeBefore, activeAfter])

    useEffect(() => {
        if (nav.activePath !== path || nav.focusNonce <= 0) return
        const el = hunkRefs.current.get(nav.activeHunkIndex)
        if (!el) return
        el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, [nav.activePath, nav.activeHunkIndex, nav.focusNonce, path, showAll])

    const toggleGap = (gapId: string): void => {
        setExpandedGaps(prev => {
            const next = new Set(prev)
            next.add(gapId)
            return next
        })
    }

    const fullRows = folded.rows.slice(0, MAX_ROWS)
    const foldedEntries = folded.entries.slice(0, MAX_ROWS)
    const hasHiddenContext = folded.entries.some(item => item.kind === 'gap')
    const truncated = (showAll ? folded.rows.length : folded.entries.length) > MAX_ROWS

    return (
        <div className="diff-view">
            <div className="diff-view__head">
                <div className="diff-view__title">
                    <Lucide icon="FileDiff" size="1em" />
                    <span className="diff-view__name" title={path}>{title}</span>
                    <span className="diff-view__stat diff-view__stat--add">+{stat.added}</span>
                    <span className="diff-view__stat diff-view__stat--del">-{stat.removed}</span>
                    {folded.hunks.length > 0 ? (
                        <span className="diff-view__hunk-count">{folded.hunks.length} 处改动</span>
                    ) : null}
                </div>
                <div className="diff-view__controls">
                    {nav.total > 0 ? (
                        <div className="diff-view__nav">
                            <button
                                type="button"
                                className="diff-view__btn"
                                title="上一处改动（跨文件/跨块）"
                                onClick={() => navigateStagedChange(-1, 'diff')}
                            >
                                <Lucide icon="ChevronUp" size="1em" />
                                <span>上一处</span>
                            </button>
                            <span className="diff-view__nav-count">
                                {nav.focusNonce > 0 ? `${nav.activeIndex + 1} / ${nav.total}` : `共 ${nav.total} 处`}
                            </span>
                            <button
                                type="button"
                                className="diff-view__btn"
                                title="下一处改动（跨文件/跨块）"
                                onClick={() => navigateStagedChange(1, 'diff')}
                            >
                                <span>下一处</span>
                                <Lucide icon="ChevronDown" size="1em" />
                            </button>
                        </div>
                    ) : null}
                    {(hasHiddenContext || showAll || expandedGaps.size > 0) ? (
                        <button
                            type="button"
                            className="diff-view__btn"
                            onClick={() => {
                                if (showAll) {
                                    setShowAll(false)
                                    setExpandedGaps(new Set())
                                } else {
                                    setShowAll(true)
                                }
                            }}
                        >
                            <Lucide icon={showAll ? 'FoldVertical' : 'UnfoldVertical'} size="1em" />
                            <span>{showAll ? '折叠上下文' : '显示全文'}</span>
                        </button>
                    ) : null}
                    <div className="diff-view__legend">
                        <span className="diff-view__legend-item diff-view__legend-item--before">原文</span>
                        <span className="diff-view__legend-item diff-view__legend-item--after">AI 改动后</span>
                    </div>
                </div>
            </div>
            <div className="diff-view__body">
                <div className="diff-view__columns">
                    <div className="diff-view__column-head">原文</div>
                    <div className="diff-view__column-head">AI 改动后</div>
                </div>
                <div className="diff-view__rows">
                    {showAll
                        ? fullRows.map((row, idx) => renderDiffRow(row, `full:${idx}`))
                        : foldedEntries.map(entry => {
                            if (entry.kind === 'hunk') {
                                const isActive = activeHunkForFile === entry.hunk.index
                                return (
                                    <div
                                        key={`hunk:${entry.hunk.index}`}
                                        ref={el => {
                                            if (el) hunkRefs.current.set(entry.hunk.index, el)
                                            else hunkRefs.current.delete(entry.hunk.index)
                                        }}
                                        className={[
                                            'diff-view__hunk-bar',
                                            isActive ? 'diff-view__hunk-bar--active' : ''
                                        ].filter(Boolean).join(' ')}
                                    >
                                        <span className="diff-view__hunk-tag">{entry.hunk.header}</span>
                                        <span className="diff-view__hunk-label">
                                            改动 #{entry.hunk.index + 1} · 行 {entry.hunk.newStart} 起
                                        </span>
                                    </div>
                                )
                            }
                            if (entry.kind === 'gap') {
                                return (
                                    <button
                                        key={entry.gapId}
                                        type="button"
                                        className="diff-view__gap"
                                        title="展开这段被折叠的未修改上下文"
                                        onClick={() => toggleGap(entry.gapId)}
                                    >
                                        <Lucide icon="UnfoldVertical" size="1em" />
                                        <span>⋯ 展开省略的 {entry.count} 行未修改代码</span>
                                    </button>
                                )
                            }
                            return renderDiffRow(entry.row, `row:${entry.rowIndex}`)
                        })}
                    {truncated ? (
                        <div className="diff-view__more">差异行过多，仅展示前 {MAX_ROWS} 行，请应用后直接在编辑器中查看。</div>
                    ) : null}
                    {!folded.rows.length ? <div className="diff-view__empty">文件内容没有差异</div> : null}
                </div>
            </div>
        </div>
    )
}

export { DiffView }
