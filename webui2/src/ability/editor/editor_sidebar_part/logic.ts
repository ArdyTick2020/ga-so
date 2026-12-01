/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 工作区侧边栏逻辑：根目录状态、缓存排序与按需懒加载树转换
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { onRef } from '@/utils'
import type { ExplorerFacade } from '@/ability/core/explorer'
import type { TreeNode } from '@/components/tree'
import { findWorkspaceNode as findInWorkspace, loadWorkspaceChildren } from '../request'

/// 侧边栏注册 key：与 workbench/sidebar 注册表同源
export const WORKSPACE_SIDEBAR_KEY = 'editor.workspace'

/// 面板内的视图 key
export const WORKSPACE_VIEW_KEY = 'tree'

/// 复用单一 Collator，避免大目录每次排序重复构造造成卡顿
const ZH_COLLATOR = new Intl.Collator('zh-Hans-CN')

/// 版本号只负责驱动订阅，根目录本体不装箱，避免整棵树被代理包裹
const state = onRef({
    version: 0 as number
})

/// 当前工作区根目录 key：节点本体从请求缓存里取，刷新后自动跟随
let rootKey = ''

/// 待命名行的固定前缀：与真实节点 key 区分
const DRAFT_KEY = '__draft__'

/// 待命名行：记录新建落在哪个目录下以及新建类型
export interface WorkspaceDraft {
    parentKey: string
    kind: 'folder' | 'file'
}

/// 待命名行状态：只驱动订阅，草稿本体不装箱
const draftState = onRef({
    version: 0 as number
})

/// 当前待命名行，无新建操作时为 null
let draft: WorkspaceDraft | null = null

/// 最近一次选中的节点 key：决定新建落在哪个目录
let selectedKey = ''

/// 展开状态持久化：切面板 / 重挂 / 刷新页面不丢失已展开节点
const EXPANDED_STORAGE_PREFIX = 'ardy.workbench.tree.expanded:'
const expandedByRoot = new Map<string, Set<string>>()
const expandedState = onRef({ version: 0 as number })

export function readExpandedKeys(targetRootKey: string): Set<string> {
    Number(expandedState.version)
    if (!targetRootKey) return new Set()
    const cached = expandedByRoot.get(targetRootKey)
    if (cached) return new Set(cached)
    try {
        const raw = window.localStorage.getItem(`${EXPANDED_STORAGE_PREFIX}${targetRootKey}`)
        if (raw !== null) {
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed)) {
                const next = new Set(parsed.filter((item): item is string => typeof item === 'string'))
                expandedByRoot.set(targetRootKey, next)
                return new Set(next)
            }
        }
    } catch {
        // 忽略损坏的本地缓存
    }
    const fallback = new Set([targetRootKey])
    expandedByRoot.set(targetRootKey, fallback)
    return new Set(fallback)
}

export function writeExpandedKeys(targetRootKey: string, keys: ReadonlySet<string>): void {
    if (!targetRootKey) return
    const next = new Set(keys)
    expandedByRoot.set(targetRootKey, next)
    try {
        window.localStorage.setItem(`${EXPANDED_STORAGE_PREFIX}${targetRootKey}`, JSON.stringify([...next]))
    } catch {
        // 忽略存储配额限制
    }
    expandedState.version = Number(expandedState.version) + 1
}

/**
 * 读取工作区根目录：渲染期读取即建立订阅
 * @returns 根目录，未选择过为 null
 */
export function readWorkspaceRoot(): ExplorerFacade.Node | null {
    Number(state.version)
    return rootKey ? findInWorkspace(rootKey) : null
}

/**
 * 写入工作区根目录并通知订阅
 * @param next 选中的目录节点
 */
export function writeWorkspaceRoot(next: ExplorerFacade.Node): void {
    rootKey = next.key
    state.version = Number(state.version) + 1
}

/**
 * 读取当前待命名行：渲染期读取即建立订阅
 * @returns 待命名行，无则 null
 */
export function readWorkspaceDraft(): WorkspaceDraft | null {
    Number(draftState.version)
    return draft
}

/**
 * 记录选中节点：新建时据此决定父目录
 * @param key 选中节点 key
 */
export function writeWorkspaceSelection(key: string): void {
    selectedKey = key
}

/**
 * 取父目录 key：文件取其所在目录，目录取自身
 * @param key 节点 key
 * @param rootKeyValue 工作区根 key
 * @returns 父目录 key
 */
function parentKeyOf(key: string, rootKeyValue: string): string {
    const index = key.lastIndexOf('/')
    return index > 0 ? key.slice(0, index) : rootKeyValue
}

/**
 * 开始新建：选中目录建在其下，选中文件建在同级，未选中建在根上
 * 若目标目录尚未懒加载，先补拉子项再插入待命名行
 * @param kind 新建类型
 */
export function beginWorkspaceCreate(kind: 'folder' | 'file'): void {
    const root = readWorkspaceRoot()
    if (!root) return
    const selected = selectedKey ? findInWorkspace(selectedKey) : null
    const parentKey = selected
        ? selected.kind === 'folder' ? selected.key : parentKeyOf(selected.key, root.key)
        : root.key
    const parentNode = findInWorkspace(parentKey)
    if (parentNode && parentNode.loaded === false) {
        void loadWorkspaceChildren(parentKey).finally(() => {
            draft = { parentKey, kind }
            draftState.version = Number(draftState.version) + 1
        })
        return
    }
    draft = { parentKey, kind }
    draftState.version = Number(draftState.version) + 1
}

/**
 * 取消待命名行
 */
export function cancelWorkspaceCreate(): void {
    if (!draft) return
    draft = null
    draftState.version = Number(draftState.version) + 1
}

/**
 * 校验名称是否与同层节点重名（忽略大小写）
 * @param name 输入的名称
 * @returns 重名返回 true
 */
export function isWorkspaceNameTaken(name: string): boolean {
    Number(draftState.version)
    if (!draft) return false
    const parent = findInWorkspace(draft.parentKey)
    if (!parent?.children) return false
    const target = name.trim().toLowerCase()
    return parent.children.some(child => child.name.toLowerCase() === target)
}

/**
 * 按 key 查找当前工作区内的原始节点：用于双击文件时交给编辑器
 * @param key 树节点 key
 * @returns 命中的节点，未命中为 null
 */
export function findWorkspaceNode(key: string): ExplorerFacade.Node | null {
    return findInWorkspace(key)
}

/**
 * 同级排序：目录在前，名称按中文比较（与资源管理器保持一致）
 * @param nodes 当前层节点
 * @returns 排序后的新数组
 */
function sortNodes(nodes: ExplorerFacade.Node[]): ExplorerFacade.Node[] {
    return [...nodes].sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
        return ZH_COLLATOR.compare(a.name, b.name)
    })
}

/**
 * 资源管理器节点 → 目录树数据：默认仅展开根节点，子目录支持按需懒加载
 * @param node 当前节点
 * @param draftInfo 待命名行：命中父目录时插入首行
 * @param activeRootKey 当前工作区根 key
 * @returns 通用树组件可直接消费的节点
 */
export function toTreeData(
    node: ExplorerFacade.Node,
    draftInfo?: WorkspaceDraft | null,
    activeRootKey = node.key
): TreeNode {
    const children = node.children ? sortNodes(node.children).map(child => toTreeData(child, draftInfo, activeRootKey)) : []
    if (draftInfo && draftInfo.parentKey === node.key) {
        children.unshift({
            key: `${DRAFT_KEY}|${draftInfo.parentKey}|${draftInfo.kind}`,
            label: '',
            isFile: draftInfo.kind === 'file',
            draft: true
        })
    }
    const isFolder = node.kind === 'folder'
    return {
        key: node.key,
        label: node.name,
        isFile: !isFolder,
        loaded: isFolder ? node.loaded : true,
        hasChildren: isFolder ? (node.hasChildren ?? (children.length > 0 || node.loaded === false)) : false,
        // 默认只展开工作区根层，避免大工程初始全量展开造成卡顿
        isExpanded: isFolder && node.key === activeRootKey,
        ...(children.length ? { children } : {})
    }
}
