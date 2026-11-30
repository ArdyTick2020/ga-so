import { useState } from 'react'
import { Input, message, Modal } from 'antd'
import { explorerFacade } from '@/ability/core/explorer'
import type { ExplorerContextEvent, ExplorerFacade, ExplorerScope } from '@/ability/core/explorer'
import { showContextMenu } from '@/components/context-menu'
import type { ContextMenuItem } from '@/components/context-menu'
import { sideActivityBarFacade } from '@/workbench/sidebar_action'
import type { SideActivityBarLogoMenuFacade } from '@/workbench/sidebar_action'
import { closeEditorFilesByPrefix, openEditorFile, registerReviewBar, restoreOpenTabs } from './editor_core_part'
import { registerEditorSettings } from './editor_settings_part'
import { openWorkspaceSidebar, restoreWorkspaceSidebar } from './editor_sidebar_part'
import { AI_PANEL_KEY, openAiPanel, registerAiPanel } from './editor_ai_part'
import { emitReferenceToChat } from './shared/bus'
import { createEntry, deleteEntry, extractArchive, findWorkspaceNode, refreshWorkspace, renameEntry } from './request'

export { handleWorkspaceSlotSelect } from './editor_sidebar_part'

// 模块加载即注册编辑器设置，并恢复上次工作区或默认展开根目录
// AI 侧栏常驻活动栏：不依赖工作区，随时可以开聊
registerEditorSettings()
registerAiPanel()
registerReviewBar()
sideActivityBarFacade.register({
    key: AI_PANEL_KEY,
    region: 'top',
    icon: 'Sparkles',
    title: 'AI 助手',
    order: -1
})
// 工作区就绪后恢复上次打开的编辑器页签
void restoreWorkspaceSidebar().then(() => restoreOpenTabs())

/**
 * 弹出资源管理器弹窗并指定显示范围：先刷新目录树，再按范围打开
 * @param scope 全部 / 只看文件夹 / 只看文件
 */
function openExplorer(scope: ExplorerScope): void {
    void refreshWorkspace()
    explorerFacade.open(scope)
}

/**
 * 弹窗输入名称：供资源管理器内的新建与重命名复用
 */
function promptEntryName(title: string, defaultValue: string, placeholder: string): Promise<string | null> {
    return new Promise(resolve => {
        let current = defaultValue
        let settled = false
        const done = (value: string | null) => {
            if (settled) return
            settled = true
            resolve(value)
        }
        const modal = Modal.confirm({
            title,
            icon: null,
            okText: '确定',
            cancelText: '取消',
            content: (
                <Input
                    autoFocus
                    defaultValue={defaultValue}
                    placeholder={placeholder}
                    onChange={event => {
                        current = event.target.value
                    }}
                    onPressEnter={() => {
                        done(current.trim())
                        modal.destroy()
                    }}
                />
            ),
            onOk: () => done(current.trim()),
            onCancel: () => done(null)
        })
    })
}

/// 可解压的压缩包后缀
const ARCHIVE_RE = /\.(zip|tar|tar\.gz|tgz)$/i

/**
 * 判断是否为可解压的压缩包
 * @param name 文件名
 * @returns 是压缩包返回 true
 */
export function isArchiveName(name: string): boolean {
    return ARCHIVE_RE.test(name)
}

/**
 * 解析用户输入的解压目标：相对工作区根，禁止 .. 与盘符，不允许跳出根目录
 * @param raw 用户输入
 * @param rootKey 工作区根 key
 * @returns 目标目录 key，非法返回空串
 */
function resolveExtractTarget(raw: string, rootKey: string): string {
    const clean = raw.trim().replace(/\\/g, '/').replace(/^\.\/+/, '')
    if (!clean || /(^|\/)\.\.(\/|$)/.test(clean) || /^[a-zA-Z]:/.test(clean)) return ''
    if (clean === rootKey || clean.startsWith(`${rootKey}/`)) return clean
    if (clean.startsWith('/')) return ''
    return `${rootKey}/${clean.replace(/^\/+/, '')}`
}

/**
 * 解压目标弹窗：默认以压缩包名在同目录新建文件夹，可改成工作区内的相对路径
 * @param props 压缩包节点、工作区根与关闭回调
 * @returns 弹窗节点
 */
export function ExtractTargetDialog(props: {
    archive: ExplorerFacade.Node
    rootKey: string
    onClose: () => void
}) {
    const { archive, rootKey, onClose } = props
    const defaultPath = archive.key.startsWith(`${rootKey}/`)
        ? archive.key.slice(rootKey.length + 1)
        : archive.name
    const [value, setValue] = useState(() => defaultPath.replace(ARCHIVE_RE, ''))
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)

    /**
     * 提交解压：路径非法时就地提示，不关闭弹窗
     */
    const submit = async (): Promise<void> => {
        const target = resolveExtractTarget(value, rootKey)
        if (!target) {
            setError('请输入工作区内的相对路径，不能超出根目录')
            return
        }
        setBusy(true)
        try {
            const result = await extractArchive({ key: archive.key, target })
            message.success(`已解压 ${result.files} 个文件`)
            onClose()
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : '解压失败')
        } finally {
            setBusy(false)
        }
    }

    return (
        <Modal
            open
            title={`解压「${archive.name}」`}
            width={460}
            okText="开始解压"
            cancelText="取消"
            confirmLoading={busy}
            onOk={() => void submit()}
            onCancel={onClose}
            destroyOnHidden
        >
            <div className="workspace-extract">
                <p className="workspace-extract__label">解压到工作区内的目录，默认以压缩包名新建文件夹：</p>
                <Input
                    autoFocus
                    value={value}
                    placeholder="例如 docs/archive"
                    onChange={event => {
                        setValue(event.target.value)
                        setError('')
                    }}
                    onPressEnter={() => void submit()}
                />
                <p className={`workspace-extract__hint${error ? ' is-error' : ''}`}>
                    {error || '路径相对工作区根目录，不能超出根目录'}
                </p>
            </div>
        </Modal>
    )
}

/**
 * 资源管理器右键菜单：与左侧目录树一致，支持新建文件/文件夹、重命名、删除、打开与添加到对话
 * @param event 资源管理器上下文事件
 * @param options 额外动作：压缩包「解压到…」
 */
export function handleExplorerContextMenu(
    event: ExplorerContextEvent,
    options?: { onExtract?: (node: ExplorerFacade.Node) => void }
): void {
    const target = event.node
    const parentKey = target
        ? (target.kind === 'folder' ? target.key : (event.currentDir?.key ?? ''))
        : (event.currentDir?.key ?? '')

    const runCreate = async (kind: 'file' | 'folder') => {
        if (!parentKey) return
        const name = await promptEntryName(
            kind === 'file' ? '新建文件' : '新建文件夹',
            '',
            kind === 'file' ? '输入文件名，例如 utils.ts' : '输入文件夹名称'
        )
        if (!name) return
        try {
            const created = await createEntry({ parent: parentKey, name, kind })
            if (created.kind === 'file') {
                await openEditorFile(created)
                explorerFacade.close()
            } else {
                message.success(`已创建文件夹 ${created.name}`)
            }
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '新建失败')
        }
    }

    const runRename = async (node: ExplorerFacade.Node) => {
        const nextName = await promptEntryName('重命名', node.name, '输入新名称')
        if (!nextName || nextName === node.name) return
        try {
            await renameEntry({ path: node.key, name: nextName })
            closeEditorFilesByPrefix(node.key)
            await refreshWorkspace()
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '重命名失败')
        }
    }

    const runDelete = (node: ExplorerFacade.Node) => {
        Modal.confirm({
            title: `删除「${node.name}」？`,
            content: node.kind === 'file' ? '文件将从磁盘移除，此操作不可撤销。' : '目录及其下所有内容都会被删除，此操作不可撤销。',
            okText: '删除',
            okButtonProps: { danger: true },
            cancelText: '取消',
            onOk: async () => {
                try {
                    await deleteEntry(node.key)
                    closeEditorFilesByPrefix(node.key)
                    await refreshWorkspace()
                } catch (cause) {
                    message.error(cause instanceof Error ? cause.message : '删除失败')
                }
            }
        })
    }

    const items: ContextMenuItem[] = []
    if (target) {
        if (target.kind === 'file') {
            items.push({
                key: 'exp-open',
                label: '在编辑器打开',
                icon: 'FileText',
                onSelect: () => {
                    explorerFacade.close()
                    void openEditorFile(target)
                }
            })
            if (options?.onExtract && isArchiveName(target.name)) {
                items.push({
                    key: 'exp-extract',
                    label: '解压到…',
                    icon: 'FileArchive',
                    onSelect: () => options.onExtract?.(target)
                })
            }
        } else {
            items.push({
                key: 'exp-enter',
                label: '进入目录',
                icon: 'FolderOpen',
                onSelect: () => event.navigate(target.key)
            })
            items.push({
                key: 'exp-open-ws',
                label: '设为工作区',
                icon: 'Folder',
                onSelect: () => {
                    explorerFacade.close()
                    openWorkspaceSidebar(target)
                }
            })
        }
    }

    if (parentKey) {
        items.push(
            {
                key: 'exp-new-file',
                label: '新建文件',
                icon: 'FilePlus',
                onSelect: () => void runCreate('file')
            },
            {
                key: 'exp-new-folder',
                label: '新建文件夹',
                icon: 'FolderPlus',
                onSelect: () => void runCreate('folder')
            }
        )
    }

    if (target) {
        items.push(
            { key: 'exp-div-1', divider: true },
            {
                key: 'exp-rename',
                label: '重命名',
                icon: 'Pencil',
                onSelect: () => void runRename(target)
            },
            {
                key: 'exp-delete',
                label: '删除',
                icon: 'Trash2',
                danger: true,
                onSelect: () => runDelete(target)
            },
            { key: 'exp-div-2', divider: true },
            {
                key: 'exp-chat',
                label: '添加到对话',
                icon: 'MessageSquarePlus',
                onSelect: () => {
                    emitReferenceToChat({
                        path: target.key,
                        name: target.name,
                        kind: target.kind
                    })
                    openAiPanel()
                    message.success(`已将「${target.name}」添加到对话`)
                }
            }
        )
    } else if (event.currentDir) {
        const dir = event.currentDir
        items.push(
            { key: 'exp-div-1', divider: true },
            {
                key: 'exp-refresh',
                label: '刷新',
                icon: 'RefreshCw',
                onSelect: () => void refreshWorkspace()
            },
            {
                key: 'exp-dir-chat',
                label: '添加当前目录到对话',
                icon: 'MessageSquarePlus',
                onSelect: () => {
                    emitReferenceToChat({ path: dir.key, name: dir.name, kind: 'folder' })
                    openAiPanel()
                    message.success(`已将「${dir.name}」添加到对话`)
                }
            }
        )
    }

    showContextMenu({ clientX: event.x, clientY: event.y }, items, target?.name ?? event.currentDir?.name)
}

/**
 * 资源管理器点「确定」：
 * - 文件范围且选中的是文件：在主内容区打开编辑器
 * - 目录范围且选中的是目录：把该目录作为工作区打开侧边栏
 * - 全部范围：文件打开编辑器，目录设为工作区
 * @param node 当前选中 / 进入的节点
 * @param scope 弹窗的显示范围
 */
export function handleExplorerConfirm(node: ExplorerFacade.Node, scope: ExplorerScope): void {
    const resolved = findWorkspaceNode(node.key) ?? node
    if (resolved.kind === 'file' && (scope === 'file' || scope === 'all')) {
        void openEditorFile(resolved)
        return
    }
    if ((scope === 'folder' || scope === 'all') && resolved.kind === 'folder') {
        openWorkspaceSidebar(resolved)
    }
}

/// 资源管理：同名 group 归为一组，菜单里组内顺序即数组顺序
export const EDITOR_LOGO_MENU: SideActivityBarLogoMenuFacade.Item[] = [
    {
        group: '资源管理',
        label: '资源管理器',
        icon: 'LayoutGrid',
        onSelect: () => openExplorer('all')
    },
    {
        group: '资源管理',
        label: '打开工作区',
        icon: 'Folder',
        shortcut: 'Ctrl+K O',
        // 工作区视图只列目录，不列文件
        onSelect: () => openExplorer('folder')
    },
    {
        group: '资源管理',
        label: '打开文件',
        icon: 'FileText',
        shortcut: 'Ctrl+O',
        // 文件视图只列最细一层的文件，目录仅作递归通道
        onSelect: () => openExplorer('file')
    }
]
