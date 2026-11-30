/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 资源管理器逻辑：视图数据组装与弹窗门面，数据由外部请求注入
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { onRef } from '@/utils'
import type { ExplorerApi, ExplorerFacade, ExplorerNavRow, ExplorerScope } from './declare'

/**
 * 按 key 查找节点：深度优先，未命中返回 null
 * @param nodes 当前层节点
 * @param key 节点 key
 * @returns 命中的节点
 */
export function findNode(nodes: ExplorerFacade.Node[], key: string): ExplorerFacade.Node | null {
    for (const node of nodes) {
        if (node.key === key) return node
        const hit = node.children ? findNode(node.children, key) : null
        if (hit) return hit
    }
    return null
}

/**
 * 取目录的直接子节点：目录不存在或为空时返回空数组
 * @param roots 根节点
 * @param key 目录 key
 * @returns 子节点
 */
export function childrenOf(roots: ExplorerFacade.Node[], key: string): ExplorerFacade.Node[] {
    return findNode(roots, key)?.children ?? []
}

/**
 * 取从根到目标节点的路径：用于面包屑与「上一级」
 * @param nodes 当前层节点
 * @param key 目标节点 key
 * @param trail 已走过的路径
 * @returns 路径节点，未命中为空数组
 */
export function pathOf(
    nodes: ExplorerFacade.Node[],
    key: string,
    trail: ExplorerFacade.Node[] = []
): ExplorerFacade.Node[] {
    for (const node of nodes) {
        const next = [...trail, node]
        if (node.key === key) return next
        if (!node.children?.length) continue
        const hit = pathOf(node.children, key, next)
        if (hit.length) return hit
    }
    return []
}

/**
 * 组装左侧导航行：只含目录，递归已展开目录
 * @param nodes 当前层节点
 * @param expanded 已展开目录 key 集合
 * @param activeKey 当前目录 key
 * @param depth 当前层级，根为 0
 * @returns 线性导航行
 */
const ZH_COLLATOR = new Intl.Collator('zh-Hans-CN')

export function folderRows(
    nodes: ExplorerFacade.Node[],
    expanded: ReadonlySet<string>,
    activeKey: string,
    depth = 0
): ExplorerNavRow[] {
    const rows: ExplorerNavRow[] = []
    for (const node of nodes) {
        if (node.kind !== 'folder') continue
        const folders = (node.children ?? []).filter(child => child.kind === 'folder')
        const hasChildren = Boolean(node.hasSubdirs) || folders.length > 0 || node.loaded === false
        const opened = folders.length > 0 && expanded.has(node.key)
        rows.push({ node, depth, expanded: opened, hasChildren, active: node.key === activeKey })
        if (opened) rows.push(...folderRows(folders, expanded, activeKey, depth + 1))
    }
    return rows
}

/// 可解压的压缩包后缀：目录范围下仍需展示，便于右键解压
const ARCHIVE_RE = /\.(zip|tar|tar\.gz|tgz)$/i

/**
 * 判断是否为压缩包：目录范围也会展示压缩包
 * @param node 当前节点
 * @returns 是压缩包返回 true
 */
export function isArchiveNode(node: ExplorerFacade.Node): boolean {
    return node.kind === 'file' && ARCHIVE_RE.test(node.name)
}

/**
 * 按显示范围过滤：目录视图保留目录与压缩包，文件视图只留文件
 * @param nodes 当前层节点
 * @param scope 显示范围
 * @returns 过滤后的节点
 */
export function filterByScope(
    nodes: ExplorerFacade.Node[],
    scope: ExplorerScope
): ExplorerFacade.Node[] {
    if (scope === 'folder') return nodes.filter(node => node.kind === 'folder' || isArchiveNode(node))
    if (scope === 'file') return nodes.filter(node => node.kind === 'file')
    return nodes
}

/**
 * 按关键字过滤：名称不区分大小写包含，空关键字原样返回
 * @param nodes 当前层节点
 * @param query 搜索词
 * @returns 过滤后的节点
 */
export function filterByQuery(
    nodes: ExplorerFacade.Node[],
    query: string
): ExplorerFacade.Node[] {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return nodes
    return nodes.filter(node => node.name.toLowerCase().includes(keyword))
}

/**
 * 排序：目录在前，同级按名称升序（Windows 默认顺序）
 * @param nodes 当前层节点
 * @returns 排序后的新数组
 */
export function sortItems(nodes: ExplorerFacade.Node[]): ExplorerFacade.Node[] {
    return [...nodes].sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
        return ZH_COLLATOR.compare(a.name, b.name)
    })
}

/**
 * 默认展开层级：初始只展开根层，避免大工程打开弹窗时一次展开过多导航节点
 * @param nodes 当前层节点
 * @param layers 需要展开的层数，缺省一层
 * @param depth 当前层级，根为 0
 * @returns 默认展开目录 key 集合
 */
export function defaultExpanded(
    nodes: ExplorerFacade.Node[],
    layers = 1,
    depth = 0
): Set<string> {
    const keys = new Set<string>()
    if (depth >= layers) return keys
    for (const node of nodes) {
        if (node.kind !== 'folder' || !node.children?.length) continue
        keys.add(node.key)
        for (const key of defaultExpanded(node.children, layers, depth + 1)) keys.add(key)
    }
    return keys
}

/// 弹窗状态：原始值放进对象容器，改属性即触发已挂载弹窗的订阅
const state = onRef({
    open: false as boolean,
    scope: 'all' as ExplorerScope
})

/// 资源管理器门面：logo 菜单 / 能力包在组件外部开合弹窗
export const explorerFacade: ExplorerApi = {

    /**
     * 读取弹窗开着没有，渲染期读取即建立订阅
     * onRef 会把原始值装箱，布尔值必须拆箱后再判断：
     * 装箱后的 false 是对象，直接 Boolean 会得到 true
     * @returns 是否打开
     */
    isOpen(): boolean {
        return Boolean(state.open.valueOf())
    },

    /**
     * 读取当前显示范围
     * @returns 显示范围
     */
    scope(): ExplorerScope {
        return String(state.scope) as ExplorerScope
    },

    /**
     * 按指定范围打开弹窗
     * @param scope 全部 / 只看文件 / 只看文件夹
     */
    open(scope: ExplorerScope): void {
        state.scope = scope
        state.open = true
    },

    /// 关闭弹窗：为了下次再开时能触发变化，open 置回 false
    close(): void {
        state.open = false
    }
}
