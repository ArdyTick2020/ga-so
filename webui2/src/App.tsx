import { message } from 'antd'
import Surface from '@/workbench/surface'
import { useAutoRef } from '@/workbench/useAutoRef'
import { ExplorerDialog } from '@/ability/core/explorer'
import type { ExplorerUploadState } from '@/ability/core/explorer'
import { SettingsDialog } from '@/ability/core/settings'
import { ContextMenuHost } from '@/components/context-menu'
import {
    EDITOR_LOGO_MENU,
    handleExplorerConfirm,
    handleExplorerContextMenu,
    handleWorkspaceSlotSelect
} from '@/ability/editor'
// 公共设置：模块加载即注册「模型配置」分区
import '@/ability/core/setting_default'
import { loadWorkspaceChildren, readWorkspaceRoots, uploadWorkspaceFiles } from '@/ability/editor/request'

function App() {
    /// 工作区树由请求返回：资源管理器弹窗直接消费同一份缓存
    const roots = useAutoRef(() => readWorkspaceRoots())

    const handleExplorerUpload = async (
        dirKey: string,
        files: File[],
        onProgress: (state: ExplorerUploadState) => void
    ): Promise<void> => {
        const res = await uploadWorkspaceFiles(dirKey, files, true, progress => {
            if (progress.phase === 'uploading') {
                onProgress({
                    active: true,
                    phase: 'uploading',
                    fileName: progress.fileName,
                    percent: progress.percent
                })
            } else if (progress.phase === 'extracting') {
                onProgress({
                    active: true,
                    phase: 'extracting',
                    fileName: progress.fileName,
                    percent: progress.percent,
                    extractedEntries: progress.extractedEntries,
                    totalEntries: progress.totalEntries,
                    currentEntry: progress.currentEntry
                })
            } else if (progress.phase === 'done') {
                onProgress({
                    active: false,
                    phase: 'done',
                    fileName: progress.fileName,
                    percent: 100,
                    extractedEntries: progress.extractedEntries,
                    totalEntries: progress.totalEntries,
                    message: progress.createdFiles
                        ? `${progress.fileName} 已解压完成（共 ${progress.createdFiles} 个文件）`
                        : `${progress.fileName} 上传完成`
                })
            } else {
                onProgress({
                    active: false,
                    phase: 'error',
                    fileName: progress.fileName,
                    percent: 0,
                    message: progress.error || `${progress.fileName} 上传/解压失败`
                })
            }
        })
        if (res.errors.length) {
            message.error(res.errors[0])
        } else if (res.extractedFiles > 0) {
            message.success(`解压完成，共导入 ${res.extractedFiles} 个文件`)
        } else if (res.uploaded > 0) {
            message.success(`已上传 ${res.uploaded} 个文件`)
        }
    }

    return (
        <>
            <Surface logoMenu={EDITOR_LOGO_MENU} onSelect={handleWorkspaceSlotSelect} />
            <ExplorerDialog
                roots={roots}
                onConfirm={handleExplorerConfirm}
                onContextMenu={handleExplorerContextMenu}
                onLoadChildren={key => loadWorkspaceChildren(key)}
                onUploadFiles={handleExplorerUpload}
            />
            <SettingsDialog />
            <ContextMenuHost />
        </>
    )
}

export default App
