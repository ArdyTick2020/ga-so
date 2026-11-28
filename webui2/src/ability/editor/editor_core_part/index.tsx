/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器装配：把 CodeMirror 文档挂进主内容区插槽
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { ContentRegistry } from '@/workbench/content'
import type { ExplorerFacade } from '@/ability/core/explorer'
import { CodeEditor } from './templete'
import { ReviewBar } from './review-bar'
import { dropDraft, loadDraft, activeDocKey, setActiveDocument } from './logic'

/// 顶部确认条的插槽 key
const REVIEW_BANNER_KEY = 'editor-review'

/**
 * 注册内容区顶部确认条：AI 有待确认改动时出现
 */
export function registerReviewBar(): void {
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

export { CodeEditor } from './templete'
export { ReviewBar } from './review-bar'
export { openDiffTab, closeDiffTab } from './diff-tab'
export type { DiffTabInput } from './diff-tab'
export {
    applyEditorText,
    activeDocKey,
    readActiveDocument,
    setActiveDocument,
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
