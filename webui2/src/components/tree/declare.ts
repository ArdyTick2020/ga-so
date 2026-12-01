/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 树状结构类型契约：节点、属性与懒加载/虚拟滚动视图契约
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { MouseEvent } from 'react'

/**
 * 树节点
 *
 * - {@link key} 节点唯一标识符
 * - {@link label} 节点显示文本
 * - {@link icon} 节点图标名，缺省时目录按展开态取 Folder / FolderOpen，文件取 File
 * - {@link children} 子节点数组
 * - {@link isExpanded} 初始是否展开
 * - {@link isFile} 是否文件（否则按目录渲染展开箭头）
 * - {@link path} 节点相对路径（资源管理器懒加载时回传后端）
 * - {@link loaded} 目录子项是否已加载（false 时展开触发按需拉取）
 * - {@link hasChildren} 目录是否包含子项（控制展开箭头与对齐）
 * - {@link draft} 是否为待命名行（就地输入文件名，仿 VSCode）
 */
export interface TreeNode {
    key: string
    label: string
    icon?: string
    children?: TreeNode[]
    isExpanded?: boolean
    isFile?: boolean
    path?: string
    loaded?: boolean
    hasChildren?: boolean
    draft?: boolean
}

/**
 * 树组件属性
 *
 * - {@link treeData} 节点数据
 * - {@link selectedKey} 选中节点 key（受控；变化时同步内部选中态）
 * - {@link editingKey} 处于重命名编辑态的节点 key
 * - {@link loadingKeys} 正在按需拉取子项的目录 key 集合
 * - {@link maxDepth} 最大展开深度，缺省不限
 * - {@link showIndentGuides} 是否显示层级引导线
 * - {@link selectFirstLeaf} 点击目录时改选其第一个叶子后代
 * - {@link autoSelectFirst} 首次挂载且无选中项时默认选中首个叶子
 * - {@link draftValidate} 待命名行名称校验器，返回 false 视为非法
 * - {@link className} 容器附加类名
 * - {@link onSelect} 选中节点
 * - {@link onToggle} 展开 / 收起节点
 * - {@link onExpand} 展开未加载目录时按需拉取子项
 * - {@link onDoubleClick} 双击节点
 * - {@link onEditCommit} 提交重命名
 * - {@link onEditCancel} 取消重命名
 * - {@link onCreateCommit} 提交待命名行
 * - {@link onCreateCancel} 取消待命名行
 * - {@link onContextMenu} 右键节点
 */
export interface TreeProps {
    treeData: TreeNode[]
    selectedKey?: string
    expandedKeys?: ReadonlySet<string>
    editingKey?: string
    loadingKeys?: ReadonlySet<string>
    maxDepth?: number
    showIndentGuides?: boolean
    selectFirstLeaf?: boolean
    autoSelectFirst?: boolean
    draftValidate?: (name: string) => boolean
    className?: string
    onSelect?: (key: string) => void
    onToggle?: (key: string) => void
    onExpandedChange?: (keys: Set<string>) => void
    onExpand?: (node: TreeNode) => void
    onDoubleClick?: (node: TreeNode) => void
    onEditCommit?: (key: string, name: string) => void
    onEditCancel?: (key: string) => void
    onCreateCommit?: (name: string) => void
    onCreateCancel?: () => void
    onContextMenu?: (node: TreeNode, event: MouseEvent) => void
}
