/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器装配：把 CodeMirror 文档挂进主内容区插槽，支持跨文件跳转行范围定位
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { ContentRegistry } from '@/workbench/content'
import type { ExplorerFacade } from '@/ability/core/explorer'
import { findWorkspaceNode, readFileContent, resolveWorkspaceFile, resolveWorkspaceKey } from '../request'
import { CodeEditor } from './templete'
import { ReviewBar } from './review-bar'
import { openDiffTab } from './diff-tab'
import {
    activeDocKey,
    dropDraft,
    initEditorWatchSync,
    loadDraft,
    registerStagedNavigator,
    revealEditorLines,
    setActiveDocument
} from './logic'

/// 顶部确认条的插槽 key
const REVIEW_BANNER_KEY = 'editor-review'

/**
 * 注册内容区顶部确认条：AI 有待确认改动时出现，并开启外部磁盘热同步
 */
export function registerReviewBar(): void {
    initEditorWatchSync()
    registerStagedNavigator({
        openDiff: edit => openDiffTab({
            path: edit.path,
            title: edit.title,
            before: edit.before,
            after: edit.after
        }),
        openFile: async (path, startLine, endLine) => {
            await openFileAtLocation(path, startLine, endLine)
        }
    })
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
        onActivate: () => setActiveDocument(meta),
        onDeactivate: () => {
            if (activeDocKey() === node.key) setActiveDocument(null)
        },
        // 页签关闭时回收草稿，下次打开重新开始
        onClose: () => {
            if (activeDocKey() === node.key) setActiveDocument(null)
            dropDraft(node.key)
        }
    })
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
    let node = key ? findWorkspaceNode(key) : null
    if (!node && key) {
        try {
            const file = await readFileContent(key)
            const name = file.path.split('/').pop() || file.path
            node = { key: file.path, name, kind: 'file', ext: file.ext }
        } catch {
            node = null
        }
    }
    if (!node) {
        // 懒加载未展开深层目录或裸文件名/后缀路径时，向后端工作区索引解析真实路径
        const resolved = await resolveWorkspaceFile(rawPath)
        if (resolved) {
            node = { key: resolved.key, name: resolved.name, kind: 'file', ext: resolved.ext }
        }
    }
    if (!node || node.kind !== 'file') return false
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
    listStagedChangePoints,
    readStagedNavState,
    jumpToStagedChange,
    navigateStagedChange,
    focusStagedFileChange,
    closeEditorFile,
    closeEditorFilesByPrefix
} from './logic'
export type { CodeEditorProps, EditorDraft } from './declare'
export type { StagedEdit, StagedEditInput } from './logic'
