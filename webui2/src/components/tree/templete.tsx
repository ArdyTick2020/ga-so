/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 树状结构渲染：缩进引导线、展开箭头、懒加载指示器与大目录行虚拟化
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { Lucide } from '@/components/lucide'
import { useTreeState } from './logic'
import type { TreeNode, TreeProps } from './declare'
import './style.css'

/// 行虚拟化阈值：超过此行数才开启窗口裁剪，小树零开销
const VIRTUAL_THRESHOLD = 150
const VIRTUAL_OVERSCAN = 20

interface FlatRow {
    node: TreeNode
    depth: number
    guides: boolean[]
    isLast: boolean
    isExpanded: boolean
}

/**
 * 缩进单元：line 全高竖线 / half 半高竖线 / none 空白
 */
function IndentCell({ mode, showGuides }: { mode: 'line' | 'half' | 'none'; showGuides: boolean }) {
    return (
        <span className="tree-indent">
            {mode !== 'none' && showGuides ? (
                <span className="tree-guide" style={{ height: mode === 'line' ? '100%' : '50%' }} />
            ) : null}
        </span>
    )
}

/**
 * 节点自身列单元：加载中显示旋转图标，目录显示展开箭头，文件显示圆点
 */
function Toggle({
    isFolder,
    isExpanded,
    loading,
    canExpand
}: {
    isFolder: boolean
    isExpanded: boolean
    loading: boolean
    canExpand: boolean
}) {
    if (!isFolder) {
        return (
            <span className="tree-toggle">
                <span className="tree-dot" />
            </span>
        )
    }
    if (loading) {
        return (
            <span className="tree-toggle">
                <Lucide icon="Loader2" size="var(--icon-size-sm)" className="tree-spin" />
            </span>
        )
    }
    if (!canExpand) {
        return <span className="tree-toggle tree-toggle--empty" />
    }
    return (
        <span className="tree-toggle" style={isExpanded ? { transform: 'rotate(90deg)' } : undefined}>
            <Lucide icon="ChevronRight" size="var(--icon-size-sm)" />
        </span>
    )
}

/**
 * 重命名编辑行：图标 + 输入框，回车 / 失焦提交、Esc 取消
 */
function EditRow({
    node,
    isFolder,
    cells,
    onCommit,
    onCancel
}: {
    node: TreeNode
    isFolder: boolean
    cells: ReactNode[]
    onCommit: (name: string) => void
    onCancel: () => void
}) {
    const [value, setValue] = useState(node.label)

    return (
        <div className="tree-row tree-row--editing" onClick={(event: ReactMouseEvent) => event.stopPropagation()}>
            {cells}
            <span className="tree-indent" />
            <Lucide icon={isFolder ? 'Folder' : 'File'} size="var(--icon-size-sm)" />
            <input
                className="tree-edit"
                type="text"
                spellCheck={false}
                value={value}
                autoFocus
                onChange={event => setValue(event.target.value)}
                onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
                    if (event.key === 'Enter') onCommit(value)
                    if (event.key === 'Escape') onCancel()
                }}
                onBlur={() => onCommit(value)}
            />
        </div>
    )
}

/**
 * 待命名行：空白占位 + 图标 + 输入框，回车提交、Esc 取消、失焦按校验结果提交或取消
 */
function DraftRow({
    node,
    isFolder,
    cells,
    validate,
    onCommit,
    onCancel
}: {
    node: TreeNode
    isFolder: boolean
    cells: ReactNode[]
    validate?: (name: string) => boolean
    onCommit: (name: string) => void
    onCancel: () => void
}) {
    const [value, setValue] = useState(node.label)
    const invalid = typeof validate === 'function' && !validate(value)

    return (
        <div className="tree-row tree-row--draft" onClick={(event: ReactMouseEvent) => event.stopPropagation()}>
            {cells}
            <span className="tree-indent" />
            <Lucide icon={isFolder ? 'Folder' : 'File'} size="var(--icon-size-sm)" />
            <input
                className={invalid ? 'tree-edit tree-edit--invalid' : 'tree-edit'}
                type="text"
                spellCheck={false}
                value={value}
                autoFocus
                onChange={event => setValue(event.target.value)}
                onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
                    if (event.key === 'Enter') onCommit(value)
                    if (event.key === 'Escape') onCancel()
                }}
                onBlur={() => {
                    if (!value.trim() || invalid) onCancel()
                    else onCommit(value)
                }}
            />
        </div>
    )
}

/**
 * 计算单行高度：与 CSS --wb-control 对齐，用于虚拟滚动偏移换算
 */
function measureRowHeight(rootEl: HTMLElement | null): number {
    if (!rootEl) return 30
    const row = rootEl.querySelector<HTMLElement>('.tree-row')
    if (row && row.offsetHeight > 0) return row.offsetHeight
    const scaleRaw = getComputedStyle(document.documentElement).getPropertyValue('--wb-scale').trim()
    const scale = Number(scaleRaw) || 1
    return Math.max(24, Math.round(30 * scale))
}

/**
 * 树状结构：扁平化可见节点并按需启用窗口虚拟化，保障千级/万级目录秒开不卡顿
 */
export function TreeTemplete(props: TreeProps) {
    const { treeData, showIndentGuides, maxDepth = Infinity, loadingKeys } = props
    const { expandedKeys, selectedKey, toggleExpand, selectNode } = useTreeState(props)
    const rootRef = useRef<HTMLDivElement>(null)
    const [scrollState, setScrollState] = useState({ top: 0, height: 600, rowHeight: 30 })

    /// 迭代式（或受控递归）铺平当前可见行：仅访问已展开子树
    const flatRows = useMemo<FlatRow[]>(() => {
        const result: FlatRow[] = []
        const walk = (nodes: TreeNode[], depth: number, guides: boolean[]): void => {
            for (let index = 0; index < nodes.length; index += 1) {
                const node = nodes[index]
                const isLast = index === nodes.length - 1
                const expanded = expandedKeys.has(node.key)
                result.push({ node, depth, guides, isLast, isExpanded: expanded })
                if (depth + 1 < maxDepth && node.children?.length && expanded) {
                    walk(node.children, depth + 1, [...guides, !isLast])
                }
            }
        }
        walk(treeData, 0, [])
        return result
    }, [treeData, expandedKeys, maxDepth])

    const useVirtual = flatRows.length > VIRTUAL_THRESHOLD

    useEffect(() => {
        if (!useVirtual) return
        const rootEl = rootRef.current
        if (!rootEl) return
        const scroller = rootEl.closest<HTMLElement>('.panel__sheet') ?? rootEl.parentElement
        if (!scroller) return

        let raf = 0
        const sync = () => {
            raf = 0
            const rowHeight = measureRowHeight(rootEl)
            const top = Math.max(0, scroller.scrollTop - rootEl.offsetTop)
            const height = scroller.clientHeight || 600
            setScrollState(prev => (
                prev.top === top && prev.height === height && prev.rowHeight === rowHeight
                    ? prev
                    : { top, height, rowHeight }
            ))
        }
        const onScroll = () => {
            if (!raf) raf = window.requestAnimationFrame(sync)
        }
        sync()
        scroller.addEventListener('scroll', onScroll, { passive: true })
        const observer = new ResizeObserver(onScroll)
        observer.observe(scroller)
        return () => {
            if (raf) window.cancelAnimationFrame(raf)
            scroller.removeEventListener('scroll', onScroll)
            observer.disconnect()
        }
    }, [useVirtual, flatRows.length])

    const renderRow = (row: FlatRow): ReactNode => {
        const { node, depth, guides, isLast, isExpanded } = row
        const isFolder = !node.isFile
        const showGuides = showIndentGuides !== false
        const cells: ReactNode[] = []

        for (let i = 0; i < depth - 1; i++) {
            cells.push(<IndentCell key={`i${i}`} mode={guides[i + 1] ? 'line' : 'none'} showGuides={showGuides} />)
        }
        if (depth > 0) {
            cells.push(<IndentCell key="last" mode={isLast ? 'half' : 'line'} showGuides={showGuides} />)
        }

        if (node.draft) {
            return (
                <DraftRow
                    key={node.key}
                    node={node}
                    isFolder={isFolder}
                    cells={cells}
                    validate={props.draftValidate}
                    onCommit={name => props.onCreateCommit?.(name)}
                    onCancel={() => props.onCreateCancel?.()}
                />
            )
        }

        if (node.key === props.editingKey) {
            return (
                <EditRow
                    key={node.key}
                    node={node}
                    isFolder={isFolder}
                    cells={cells}
                    onCommit={name => props.onEditCommit?.(node.key, name)}
                    onCancel={() => props.onEditCancel?.(node.key)}
                />
            )
        }

        const selected = selectedKey === node.key
        const isLoading = Boolean(loadingKeys?.has(node.key))
        const canExpand = isFolder && (node.hasChildren !== false || Boolean(node.children?.length) || node.loaded === false)
        const iconName = node.icon || (isFolder ? (isExpanded ? 'FolderOpen' : 'Folder') : 'File')

        return (
            <div
                key={node.key}
                className={selected ? 'tree-row tree-row--selected' : 'tree-row'}
                onClick={(event: ReactMouseEvent) => {
                    event.stopPropagation()
                    // 双击的第二次 click 不再切换展开态，避免两次切换相互抵消
                    if (event.detail > 1) return
                    if (isFolder) toggleExpand(node)
                    selectNode(node.key)
                }}
                onDoubleClick={(event: ReactMouseEvent) => {
                    event.stopPropagation()
                    props.onDoubleClick?.(node)
                }}
                onContextMenu={(event: ReactMouseEvent) => {
                    event.preventDefault()
                    event.stopPropagation()
                    props.onContextMenu?.(node, event)
                }}
            >
                {cells}
                <Toggle isFolder={isFolder} isExpanded={isExpanded} loading={isLoading} canExpand={canExpand} />
                <Lucide icon={iconName} size="var(--icon-size-sm)" />
                <span className="tree-label">{node.label}</span>
            </div>
        )
    }

    if (!useVirtual) {
        return (
            <div ref={rootRef} className={props.className ? `tree ${props.className}` : 'tree'}>
                {flatRows.map(renderRow)}
            </div>
        )
    }

    const { top, height, rowHeight } = scrollState
    const startIndex = Math.max(0, Math.floor(top / rowHeight) - VIRTUAL_OVERSCAN)
    const visibleCount = Math.ceil(height / rowHeight) + VIRTUAL_OVERSCAN * 2
    const endIndex = Math.min(flatRows.length, startIndex + visibleCount)
    const topPad = startIndex * rowHeight
    const bottomPad = Math.max(0, (flatRows.length - endIndex) * rowHeight)

    return (
        <div ref={rootRef} className={props.className ? `tree ${props.className}` : 'tree'}>
            {topPad > 0 ? <div style={{ height: topPad, flexShrink: 0 }} /> : null}
            {flatRows.slice(startIndex, endIndex).map(renderRow)}
            {bottomPad > 0 ? <div style={{ height: bottomPad, flexShrink: 0 }} /> : null}
        </div>
    )
}
