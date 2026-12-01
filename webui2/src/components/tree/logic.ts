/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 树状结构逻辑：Set 化 O(1) 展开 / 选中状态、首个叶子定位与节点查找
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useEffect, useState } from 'react'
import type { TreeNode, TreeProps } from './declare'

/**
 * 展开状态初始化：收集数据中标记为初始展开的节点 key
 * @param nodes 节点数据
 * @returns 初始展开的 key 集合
 */
export function initExpandedKeys(nodes: TreeNode[]): Set<string> {
    const keys = new Set<string>()
    const collect = (list: TreeNode[]): void => {
        for (const node of list) {
            if (node.isExpanded) keys.add(node.key)
            if (node.children?.length) collect(node.children)
        }
    }
    collect(nodes)
    return keys
}

/**
 * 按 key 深度优先查找节点（含折叠态子孙）
 * @param nodes 当前层节点列表
 * @param key 目标节点 key
 * @returns 命中的节点，未命中为 undefined
 */
export function findTreeNode(nodes: TreeNode[], key: string): TreeNode | undefined {
    for (const node of nodes) {
        if (node.key === key) return node
        if (node.children) {
            const found = findTreeNode(node.children, key)
            if (found) return found
        }
    }
    return undefined
}

/**
 * 取节点的第一个叶子后代：自身为叶子时返回自身，否则沿第一个子节点继续下探
 * @param node 起始节点
 * @returns 首个叶子后代 key，起始节点为空时为空
 */
export function firstLeafKey(node?: TreeNode): string | undefined {
    if (!node) return undefined
    if (node.children?.length) return firstLeafKey(node.children[0])
    return node.key
}

/**
 * 选中解析：开启 selectFirstLeaf 时，把折叠（文件夹）节点改写为其第一个叶子后代
 * @param nodes 节点数据
 * @param key 被点击节点的 key
 * @param selectFirstLeaf 是否把目录改写成首个叶子
 * @returns 实际要选中的节点 key
 */
export function resolveSelectKey(nodes: TreeNode[], key: string, selectFirstLeaf: boolean): string {
    if (!selectFirstLeaf) return key
    const node = findTreeNode(nodes, key)
    if (!node) return key
    return firstLeafKey(node) ?? key
}

/**
 * 查找待命名行（draft: true）的全部祖先节点 key，用于创建于折叠目录时自动展开
 */
function draftAncestors(nodes: TreeNode[], trail: string[] = []): string[] {
    for (const node of nodes) {
        if (node.draft) return trail
        if (node.children?.length) {
            const hit = draftAncestors(node.children, [...trail, node.key])
            if (hit.length) return hit
        }
    }
    return []
}

/**
 * 树的展开 / 选中状态与行交互
 * @param props 组件属性
 * @returns 模板所需的展开、选中状态与交互方法
 */
export function useTreeState(props: TreeProps) {
    const [innerExpandedKeys, setInnerExpandedKeys] = useState<Set<string>>(() => initExpandedKeys(props.treeData))
    const [selectedKey, setSelectedKey] = useState<string>(props.selectedKey ?? '')
    const controlledExpanded = props.expandedKeys
    const expandedKeys = controlledExpanded ?? innerExpandedKeys

    // 受控选中：外部变化时同步内部选中态
    useEffect(() => {
        setSelectedKey(props.selectedKey ?? '')
    }, [props.selectedKey])

    const applyExpandedKeys = (updater: (prev: ReadonlySet<string>) => Set<string>): void => {
        if (controlledExpanded) {
            const next = updater(controlledExpanded)
            props.onExpandedChange?.(next)
            return
        }
        setInnerExpandedKeys(prev => {
            const next = updater(prev)
            props.onExpandedChange?.(next)
            return next
        })
    }

    // 待命名行落在已折叠目录下时自动展开祖先，确保输入框可见
    useEffect(() => {
        const ancestors = draftAncestors(props.treeData)
        if (!ancestors.length) return
        const missing = ancestors.filter(key => !expandedKeys.has(key))
        if (!missing.length) return
        applyExpandedKeys(prev => {
            const next = new Set(prev)
            for (const key of missing) next.add(key)
            return next
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.treeData])

    /**
     * 切换展开状态并按需触发懒加载 / 刷新
     * @param node 被点击的目录节点
     */
    const toggleExpand = (node: TreeNode): void => {
        const expanding = !expandedKeys.has(node.key)
        applyExpandedKeys(prev => {
            const next = new Set(prev)
            if (next.has(node.key)) next.delete(node.key)
            else next.add(node.key)
            return next
        })
        props.onToggle?.(node.key)
        if (expanding) {
            props.onExpand?.(node)
        }
    }

    /**
     * 选中节点：按 selectFirstLeaf 解析后落状态并上抛
     * @param key 节点 key
     */
    const selectNode = (key: string): void => {
        const target = resolveSelectKey(props.treeData, key, Boolean(props.selectFirstLeaf))
        setSelectedKey(target)
        props.onSelect?.(target)
    }

    // 首次挂载且尚无选中项时默认选中首个叶子
    useEffect(() => {
        if (!props.autoSelectFirst || selectedKey) return
        const first = firstLeafKey(props.treeData[0])
        if (!first) return
        setSelectedKey(first)
        props.onSelect?.(first)
        // 只跑一次：挂载后的默认定位
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return { expandedKeys, selectedKey, toggleExpand, selectNode }
}
