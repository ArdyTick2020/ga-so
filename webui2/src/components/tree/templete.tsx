/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 树状结构渲染：缩进引导线、展开箭头、重命名与待命名行
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { Lucide } from '@/components/lucide'
import { useTreeState } from './logic'
import type { TreeNode, TreeProps } from './declare'
import './style.css'

/**
 * 缩进单元：line 全高竖线 / half 半高竖线 / none 空白
 * @param mode 竖线模式
 * @param showGuides 是否显示引导线
 * @returns 缩进单元节点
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
 * 节点自身列单元：目录显示展开箭头（展开态旋转 90°），文件显示圆点
 * @param isFolder 是否目录
 * @param isExpanded 是否已展开
 * @returns 展开单元节点
 */
function Toggle({ isFolder, isExpanded }: { isFolder: boolean; isExpanded: boolean }) {
    if (!isFolder) {
        return (
            <span className="tree-toggle">
                <span className="tree-dot" />
            </span>
        )
    }
    return (
        <span className="tree-toggle" style={isExpanded ? { transform: 'rotate(90deg)' } : undefined}>
            <Lucide icon="ChevronRight" size={12} />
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
            <Lucide icon={isFolder ? 'Folder' : 'File'} size={14} />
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
            <Lucide icon={isFolder ? 'Folder' : 'File'} size={14} />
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
 * 树状结构：递归铺平渲染节点行，展开 / 选中状态由 useTreeState 托管
 * @param props 节点数据与行交互回调
 * @returns 树节点
 */
export function TreeTemplete(props: TreeProps) {
    const { treeData, showIndentGuides, maxDepth = Infinity } = props
    const { expandedKeys, selectedKey, toggleExpand, selectNode } = useTreeState(props)

    /**
     * 递归铺平节点（数据递归，非 DOM 嵌套）：guides 记录各祖先层级是否有延续竖线
     * @param nodes 当前层节点列表
     * @param depth 当前深度（0 起）
     * @param guides 祖先层级竖线延续标记
     * @returns 节点行数组
     */
    const renderTree = (nodes: TreeNode[], depth: number, guides: boolean[]): ReactNode[] => {
        const result: ReactNode[] = []
        nodes.forEach((node, index) => {
            const isLast = index === nodes.length - 1
            result.push(renderNode(node, depth, guides, isLast))
            const expanded = expandedKeys.includes(node.key)
            if (depth + 1 < maxDepth && node.children?.length && expanded) {
                result.push(...renderTree(node.children, depth + 1, [...guides, !isLast]))
            }
        })
        return result
    }

    /**
     * 渲染单个节点行：缩进引导线 + 箭头 / 圆点 + 图标 + 标签
     * @param node 节点数据
     * @param depth 当前深度
     * @param guides 祖先层级竖线延续标记
     * @param isLast 是否父级末子（决定半高竖线）
     * @returns 节点行
     */
    const renderNode = (node: TreeNode, depth: number, guides: boolean[], isLast: boolean): ReactNode => {
        const isFolder = !node.isFile
        const isExpanded = expandedKeys.includes(node.key)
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
        const iconName = node.icon || (isFolder ? (isExpanded ? 'FolderOpen' : 'Folder') : 'File')

        return (
            <div
                key={node.key}
                className={selected ? 'tree-row tree-row--selected' : 'tree-row'}
                onClick={(event: ReactMouseEvent) => {
                    event.stopPropagation()
                    // 双击的第二次 click 不再切换展开态，避免两次切换相互抵消
                    if (event.detail > 1) return
                    if (isFolder) toggleExpand(node.key)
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
                <Toggle isFolder={isFolder} isExpanded={isExpanded} />
                <Lucide icon={iconName} size={14} />
                <span className="tree-label">{node.label}</span>
            </div>
        )
    }

    return (
        <div className={props.className ? `tree ${props.className}` : 'tree'}>
            {renderTree(treeData, 0, [])}
        </div>
    )
}
