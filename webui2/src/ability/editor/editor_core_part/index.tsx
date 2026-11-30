/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器装配：把 CodeMirror 文档挂进主内容区插槽，支持跨文件跳转行范围定位
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { ContentRegistry } from '@/workbench/content'
import type { ExplorerFacade } from '@/ability/core/explorer'
import { findWorkspaceNode, readFileContent, resolveWorkspaceKey } from '../request'
import { CodeEditor } from './templete'
import { ReviewBar } from './review-bar'
import {
    activeDocKey,
    dropDraft,
    initEditorWatchSync,
    loadDraft,
    revealEditorLines,
    setActiveDocument
} from './logic'

/// 顶部确认条的插槽 key
const REVIEW_BANNER_KEY = 'editor-review'

/// 页签持久化键：刷新或重启后按上次顺序恢复编辑器页签
const OPEN_TABS_KEY = 'ardy.workbench.open-tabs'

/// 持久化的页签条目：key 为工作区路径，name / ext 用于重建节点
interface SavedTab {
    key: string
    name: string
    ext?: string
}

/// 当前打开的页签：数组顺序即页签顺序，diff 等临时页签不入列
const openTabs: SavedTab[] = []

/// 最近一次激活的页签 key
let activeTabKey = ''

/**
 * 写入页签快照：顺序与激活位一并保存，供下次启动恢复
 */
function persistTabs(): void {
    try {
        window.localStorage.setItem(OPEN_TABS_KEY, JSON.stringify({ tabs: openTabs, active: activeTabKey }))
    } catch {
        // 隐私模式下写入失败不影响本次使用
    }
}

/**
 * 记录已打开的页签：已存在时只刷新名称，不改变顺序
 * @param tab 页签条目
 */
function rememberTab(tab: SavedTab): void {
    const hit = openTabs.find(item => item.key === tab.key)
    if (hit) {
        hit.name = tab.name
        hit.ext = tab.ext
    } else {
        openTabs.push(tab)
    }
    persistTabs()
}

/**
 * 从快照移除页签
 * @param key 页签标识
 */
function forgetTab(key: string): void {
    const index = openTabs.findIndex(item => item.key === key)
    if (index < 0) return
    openTabs.splice(index, 1)
    if (activeTabKey === key) activeTabKey = ''
    persistTabs()
}

/**
 * 读取上次的页签快照
 * @returns 页签列表与激活位
 */
function readTabSnapshot(): { tabs?: SavedTab[]; active?: string } | null {
    try {
        const raw = window.localStorage.getItem(OPEN_TABS_KEY)
        return raw ? JSON.parse(raw) : null
    } catch {
        return null
    }
}

/**
 * 恢复上次打开的页签：按原顺序重新打开，最后回到上次停留的那一页
 * 文件已删除或无权限时跳过该页签，不影响其余恢复
 */
export async function restoreOpenTabs(): Promise<void> {
    const snapshot = readTabSnapshot()
    if (!snapshot?.tabs?.length) return
    for (const tab of snapshot.tabs) {
        if (!tab?.key) continue
        try {
            const indexed = findWorkspaceNode(tab.key)
            const node: ExplorerFacade.Node = indexed?.kind === 'file'
                ? indexed
                : { key: tab.key, name: tab.name, kind: 'file', ext: tab.ext }
            await openEditorFile(node)
        } catch {
            // 文件已被删除或读取失败：跳过该页签
        }
    }
    if (snapshot.active) {
        activeTabKey = snapshot.active
        ContentRegistry.activate?.(snapshot.active)
    }
    persistTabs()
}

/**
 * 注册内容区顶部确认条：AI 有待确认改动时出现，并开启外部磁盘热同步
 */
export function registerReviewBar(): void {
    initEditorWatchSync()
    ContentRegistry.registerBanner?.(REVIEW_BANNER_KEY, () => <ReviewBar />)
}

/**
 * 打开文件：先向后端拉取内容，再在主内容区创建（或激活）编辑器页签
 * @param node 资源管理器里的文件节点
 */
export async function openEditorFile(node: ExplorerFacade.Node): Promise<void> {
    if (node.kind !== 'file') return
    await loadDraft(node.key)
    const meta = { key: node.key, name: node.name, ext: node.ext ?? '' }
    ContentRegistry.open?.({
        key: node.key,
        label: node.name,
        icon: 'FileText',
        render: () => <CodeEditor docKey={node.key} ext={node.ext} />,
        // 激活 / 失活同步给 AI 面板，作为「当前文件」上下文
        onActivate: () => {
            setActiveDocument(meta)
            activeTabKey = node.key
            persistTabs()
        },
        onDeactivate: () => {
            if (activeDocKey() === node.key) setActiveDocument(null)
        },
        // 页签关闭时回收草稿并从快照移除，下次打开重新开始
        onClose: () => {
            if (activeDocKey() === node.key) setActiveDocument(null)
            dropDraft(node.key)
            forgetTab(node.key)
        }
    })
    rememberTab({ key: node.key, name: node.name, ext: node.ext })
}

/**
 * 解析路径并打开工作区文件（支持懒加载未展开的深层路径），可选跳转高亮指定行范围
 * @param rawPath 文件路径或名称
 * @param startLine 起始行号（1 起）
 * @param endLine 结束行号
 */
export async function openFileAtLocation(
    rawPath: string,
    startLine?: number,
    endLine?: number
): Promise<boolean> {
    const key = resolveWorkspaceKey(rawPath)
    if (!key) return false
    let node = findWorkspaceNode(key)
    if (!node) {
        try {
            const file = await readFileContent(key)
            const name = file.path.split('/').pop() || file.path
            node = { key: file.path, name, kind: 'file', ext: file.ext }
        } catch {
            return false
        }
    }
    if (node.kind !== 'file') return false
    await openEditorFile(node)
    ContentRegistry.activate?.(node.key)
    if (startLine && startLine >= 1) {
        revealEditorLines(node.key, startLine, endLine)
    }
    return true
}

export { CodeEditor } from './templete'
export { ReviewBar } from './review-bar'
export { openDiffTab, closeDiffTab } from './diff-tab'
export type { DiffTabInput } from './diff-tab'
export {
    applyEditorText,
    activeDocKey,
    readActiveDocument,
    setActiveDocument,
    readDraft,
    readEditorSelection,
    revealEditorLines,
    applyStagedEdit,
    discardStagedEdit,
    readStagedEdit,
    readStagedEdits,
    hasStagedEdits,
    applyAllStagedEdits,
    discardAllStagedEdits,
    stageEditorText,
    stageCodeToActiveEditor,
    closeEditorFile,
    closeEditorFilesByPrefix
} from './logic'
export type { CodeEditorProps, EditorDraft } from './declare'
export type { StagedEdit, StagedEditInput } from './logic'
