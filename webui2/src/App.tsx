import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { message } from 'antd'
import Surface from '@/workbench/surface'
import { useAutoRef } from '@/workbench/useAutoRef'
import { ExplorerDialog } from '@/ability/core/explorer'
import type { ExplorerFacade } from '@/ability/core/explorer'
import { SettingsDialog } from '@/ability/core/settings'
import { ContextMenuHost } from '@/components/context-menu'
import { Lucide } from '@/components/lucide'
import {
    EDITOR_LOGO_MENU,
    ExtractTargetDialog,
    handleExplorerConfirm,
    handleExplorerContextMenu,
    handleWorkspaceSlotSelect
} from '@/ability/editor'
// 公共设置：模块加载即注册「模型配置」分区
import '@/ability/core/setting_default'
import {
    loadWorkspaceChildren,
    readWorkspaceRoots,
    uploadWorkspaceFile
} from '@/ability/editor/request'

/// 单文件上传上限：与后端保持一致，超出直接在前端拦下
const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024

/// 上传进度：一次只跑一个批次，逐个文件推进
interface UploadState {
    running: boolean
    name: string
    index: number
    total: number
    percent: number
}

const IDLE_UPLOAD: UploadState = {
    running: false,
    name: '',
    index: 0,
    total: 0,
    percent: 0
}

function App() {
    /// 工作区树由请求返回：资源管理器弹窗直接消费同一份缓存
    const roots = useAutoRef(() => readWorkspaceRoots())
    const rootKey = roots[0]?.key ?? ''

    /// 弹窗当前目录：上传目标始终跟随它
    const currentDir = useRef('')
    const fileInputRef = useRef<HTMLInputElement>(null)
    const folderInputRef = useRef<HTMLInputElement>(null)

    const [upload, setUpload] = useState<UploadState>(IDLE_UPLOAD)
    const [notice, setNotice] = useState('')
    /// 待解压的压缩包：非空时显示目标路径弹窗
    const [extractNode, setExtractNode] = useState<ExplorerFacade.Node | null>(null)

    /// 文件夹选择框需要 webkitdirectory 属性，React 没有对应声明，挂载后手动补上
    useEffect(() => {
        const el = folderInputRef.current
        if (!el) return
        el.setAttribute('webkitdirectory', '')
        el.setAttribute('directory', '')
    }, [])

    /**
     * 依次流式上传：目标为弹窗当前目录，文件夹上传按 webkitRelativePath 保留层级
     * @param files 系统选择框返回的文件列表
     */
    const startUpload = async (files: File[]): Promise<void> => {
        const dir = currentDir.current || rootKey
        if (!dir) {
            message.error('请先打开一个工作区目录')
            return
        }
        if (upload.running) return
        const list = files.filter(file => file.name)
        if (!list.length) return

        const oversized = list.find(file => file.size > MAX_UPLOAD_BYTES)
        if (oversized) {
            message.error(`「${oversized.name}」超过 1GB，已取消上传`)
            return
        }

        setNotice('')
        setUpload({ running: true, name: '', index: 0, total: list.length, percent: 0 })
        let done = 0
        try {
            for (let i = 0; i < list.length; i += 1) {
                const file = list[i]
                const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
                setUpload(previous => ({ ...previous, index: i + 1, name: relative, percent: 0 }))
                await uploadWorkspaceFile({
                    dir,
                    name: relative,
                    file,
                    onProgress: percent => {
                        // 按整数百分比节流，避免大文件上传时每个分片都触发一次重渲染
                        setUpload(previous => (
                            previous.running && Math.round(previous.percent) !== Math.round(percent)
                                ? { ...previous, percent }
                                : previous
                        ))
                    }
                })
                done += 1
            }
            setNotice(`已上传 ${done} 个文件到当前目录`)
            await loadWorkspaceChildren(dir, true).catch(() => [])
        } catch (cause) {
            setNotice('')
            message.error(cause instanceof Error ? cause.message : '上传失败')
        } finally {
            setUpload(IDLE_UPLOAD)
        }
    }

    /**
     * 系统选择框确认后开始上传，随后清空 input 以便重复选同一个文件
     * @param event 文件选择事件
     */
    const handleUploadChange = (event: ChangeEvent<HTMLInputElement>): void => {
        const files = Array.from(event.target.files ?? [])
        event.target.value = ''
        void startUpload(files)
    }

    /// 整体进度：已完成文件数 + 当前文件百分比
    const overall = upload.total
        ? Math.min(100, Math.round(((upload.index - 1 + upload.percent / 100) / upload.total) * 100))
        : 0

    /// 命令条右侧：上传入口
    const toolbarExtra = (
        <div className="explorer__upload-actions">
            <button
                type="button"
                className="explorer__cmd"
                title="上传文件（单个不超过 1GB）"
                disabled={upload.running}
                onClick={() => fileInputRef.current?.click()}
            >
                <Lucide icon="Upload" />
                <span>上传文件</span>
            </button>
            <button
                type="button"
                className="explorer__cmd"
                title="上传文件夹（保留目录结构）"
                disabled={upload.running}
                onClick={() => folderInputRef.current?.click()}
            >
                <Lucide icon="FolderUp" />
                <span>上传文件夹</span>
            </button>
        </div>
    )

    /// 内容区与状态栏之间：上传进度 / 完成提示
    const footerExtra = upload.running ? (
        <div className="workspace-upload">
            <div className="workspace-upload__row">
                <Lucide icon="Upload" className="workspace-upload__icon" />
                <span className="workspace-upload__name" title={upload.name}>{upload.name || '准备上传…'}</span>
                <span className="workspace-upload__count">
                    {upload.index}/{upload.total} · {overall}%
                </span>
            </div>
            <div className="workspace-upload__bar">
                <i style={{ width: `${overall}%` }} />
            </div>
        </div>
    ) : notice ? (
        <div className="workspace-upload workspace-upload--done">
            <Lucide icon="Check" className="workspace-upload__icon" />
            <span>{notice}</span>
        </div>
    ) : null

    return (
        <>
            <Surface logoMenu={EDITOR_LOGO_MENU} onSelect={handleWorkspaceSlotSelect} />
            <ExplorerDialog
                roots={roots}
                onConfirm={handleExplorerConfirm}
                onContextMenu={event => handleExplorerContextMenu(event, { onExtract: setExtractNode })}
                onLoadChildren={key => loadWorkspaceChildren(key)}
                onPathChange={node => {
                    currentDir.current = node.key
                }}
                toolbarExtra={toolbarExtra}
                footerExtra={footerExtra}
            />
            <input ref={fileInputRef} type="file" multiple hidden onChange={handleUploadChange} />
            <input ref={folderInputRef} type="file" multiple hidden onChange={handleUploadChange} />
            {extractNode ? (
                <ExtractTargetDialog
                    archive={extractNode}
                    rootKey={rootKey}
                    onClose={() => setExtractNode(null)}
                />
            ) : null}
            <SettingsDialog />
            <ContextMenuHost />
        </>
    )
}

export default App
