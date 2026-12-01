/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 工作区侧边栏模板：目录树 + 按需懒加载 + 快捷键 + 节点/空白处右键增删改查 + 添加到对话
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useEffect, useMemo, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import { message, Modal } from 'antd'
import { useAutoRef } from '@/workbench/useAutoRef'
import { Tree } from '@/components/tree'
import type { TreeNode } from '@/components/tree'
import { showContextMenu } from '@/components/context-menu'
import type { ContextMenuItem } from '@/components/context-menu'
import { emitReferenceToChat } from '../shared/bus'
import { closeEditorFilesByPrefix, openEditorFile } from '../editor_core_part'
import { createEntry, deleteEntry, loadWorkspaceChildren, refreshWorkspace, renameEntry } from '../request'
import {
    beginWorkspaceCreate,
    cancelWorkspaceCreate,
    findWorkspaceNode,
    isWorkspaceNameTaken,
    readExpandedKeys,
    readWorkspaceDraft,
    readWorkspaceRoot,
    toTreeData,
    writeExpandedKeys,
    writeWorkspaceSelection
} from './logic'
import './style.css'

/**
 * 双击树节点：命中文件时在主内容区打开编辑器，目录不处理
 * @param node 被双击的树节点
 */
function handleDoubleClick(node: TreeNode): void {
    if (!node.isFile) return
    const hit = findWorkspaceNode(node.key)
    if (hit) void openEditorFile(hit)
}

/**
 * 提交待命名行：空名取消，重名保留输入行（边框已标红），成功后选中新建节点
 * @param name 输入的名称
 */
async function handleCreate(name: string): Promise<void> {
    const value = name.trim()
    const draft = readWorkspaceDraft()
    if (!draft) return
    if (!value) {
        cancelWorkspaceCreate()
        return
    }
    if (isWorkspaceNameTaken(value)) return
    try {
        const node = await createEntry({ parent: draft.parentKey, name: value, kind: draft.kind })
        cancelWorkspaceCreate()
        writeWorkspaceSelection(node.key)
        if (node.kind === 'file') void openEditorFile(node)
    } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '新建失败')
        cancelWorkspaceCreate()
    }
}

/**
 * 拷到剪贴板的路径文本：key 去掉工作区根的虚拟层级，得到人能直接用的相对路径
 * @param key 节点 key
 * @returns 相对路径
 */
function displayPath(key: string): string {
    const root = readWorkspaceRoot()
    return root && key.startsWith(`${root.key}/`) ? key.slice(root.key.length + 1) : key
}

/**
 * 工作区目录树：根目录变化时重建，支持展开懒加载、虚拟滚动、实时增量同步与右键快捷键
 * @returns 目录树节点
 */
export function WorkspaceTree() {
    /// 渲染期读取根目录、持久化展开集与待命名行：确认新目录 / 新建 / WS 推送后自动更新
    const root = useAutoRef(() => readWorkspaceRoot())
    const draft = useAutoRef(() => readWorkspaceDraft())
    const expandedKeys = useAutoRef(() => readExpandedKeys(root?.key ?? ''))
    /// 当前选中、正在重命名与正在按需加载的目录集合
    const [selectedKey, setSelectedKey] = useState('')
    const [editingKey, setEditingKey] = useState('')
    const [loadingKeys, setLoadingKeys] = useState<Set<string>>(() => new Set())

    const treeData = useMemo(
        () => (root ? [toTreeData(root, draft, root.key)] : []),
        [root, draft]
    )

    // 恢复已展开但尚未懒加载的子目录（例如页面刷新后从 localStorage 还原的深层目录）
    useEffect(() => {
        if (!root) return
        for (const key of expandedKeys) {
            const node = findWorkspaceNode(key)
            if (node && node.kind === 'folder' && node.loaded === false) {
                void loadWorkspaceChildren(key).catch(() => [])
            }
        }
    }, [root, expandedKeys])

    if (!root) return null

    /**
     * 展开目录时按需拉取子项（已加载过的目录静默重校验同步磁盘最新内容）
     */
    const handleExpand = (node: TreeNode): void => {
        if (node.isFile) return
        if (node.loaded !== false) {
            void loadWorkspaceChildren(node.key, true).catch(() => [])
            return
        }
        setLoadingKeys(prev => {
            const next = new Set(prev)
            next.add(node.key)
            return next
        })
        void loadWorkspaceChildren(node.key)
            .catch(cause => {
                message.error(cause instanceof Error ? cause.message : '展开目录失败')
            })
            .finally(() => {
                setLoadingKeys(prev => {
                    if (!prev.has(node.key)) return prev
                    const next = new Set(prev)
                    next.delete(node.key)
                    return next
                })
            })
    }

    /**
     * 重命名：成功后关闭受影响页签（含目录下的文件）并局部刷新目录树
     * @param key 节点 key
     * @param name 新名称
     */
    const commitRename = async (key: string, name: string): Promise<void> => {
        const value = name.trim()
        setEditingKey('')
        if (!value || value === (findWorkspaceNode(key)?.name ?? '')) return
        try {
            await renameEntry({ path: key, name: value })
            closeEditorFilesByPrefix(key)
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : '重命名失败')
        }
    }

    /**
     * 删除：二次确认后移除节点（目录连同子项），并关闭受影响的页签
     * @param target 节点信息
     */
    const removeNode = (target: { key: string; label: string; isFile?: boolean }): void => {
        Modal.confirm({
            title: `删除「${target.label}」？`,
            content: target.isFile ? '文件将从磁盘移除，此操作不可撤销。' : '目录及其下所有内容都会被删除，此操作不可撤销。',
            okText: '删除',
            okButtonProps: { danger: true },
            cancelText: '取消',
            onOk: async () => {
                try {
                    await deleteEntry(target.key)
                    closeEditorFilesByPrefix(target.key)
                } catch (cause) {
                    message.error(cause instanceof Error ? cause.message : '删除失败')
                }
            }
        })
    }

    /**
     * 节点右键菜单：文件与目录都可用，精简为生产常用项
     * @param node 树节点
     * @param event 鼠标事件
     */
    const openMenu = (node: TreeNode, event: ReactMouseEvent): void => {
        event.preventDefault()
        event.stopPropagation()
        setSelectedKey(node.key)
        writeWorkspaceSelection(node.key)

        const items: ContextMenuItem[] = [
            ...(node.isFile ? [{
                key: 'open',
                label: '打开',
                icon: 'FileText',
                onSelect: () => {
                    const hit = findWorkspaceNode(node.key)
                    if (hit) void openEditorFile(hit)
                }
            }] : []),
            {
                key: 'new-file',
                label: '新建文件',
                icon: 'FilePlus',
                onSelect: () => {
                    writeWorkspaceSelection(node.key)
                    beginWorkspaceCreate('file')
                }
            },
            {
                key: 'new-folder',
                label: '新建文件夹',
                icon: 'FolderPlus',
                onSelect: () => {
                    writeWorkspaceSelection(node.key)
                    beginWorkspaceCreate('folder')
                }
            },
            { key: 'divider-1', divider: true },
            {
                key: 'rename',
                label: '重命名',
                icon: 'Pencil',
                shortcut: 'F2',
                onSelect: () => setEditingKey(node.key)
            },
            {
                key: 'delete',
                label: '删除',
                icon: 'Trash2',
                danger: true,
                onSelect: () => removeNode(node)
            },
            { key: 'divider-2', divider: true },
            {
                key: 'copy-path',
                label: '复制相对路径',
                icon: 'Copy',
                onSelect: () => {
                    void navigator.clipboard.writeText(displayPath(node.key))
                        .then(() => message.success('已复制路径'))
                        .catch(() => message.warning('浏览器拦截了剪贴板访问'))
                }
            },
            {
                key: 'add-to-chat',
                label: '添加到对话',
                icon: 'MessageSquarePlus',
                onSelect: () => emitReferenceToChat({
                    path: node.key,
                    name: node.label,
                    kind: node.isFile ? 'file' : 'folder'
                })
            }
        ]

        showContextMenu(event, items, node.label)
    }

    /**
     * 空白区域右键菜单：针对工作区根目录提供新建、刷新与添加到对话
     */
    const openBlankMenu = (event: ReactMouseEvent): void => {
        event.preventDefault()
        writeWorkspaceSelection(root.key)
        const items: ContextMenuItem[] = [
            {
                key: 'blank-new-file',
                label: '新建文件',
                icon: 'FilePlus',
                onSelect: () => {
                    writeWorkspaceSelection(root.key)
                    beginWorkspaceCreate('file')
                }
            },
            {
                key: 'blank-new-folder',
                label: '新建文件夹',
                icon: 'FolderPlus',
                onSelect: () => {
                    writeWorkspaceSelection(root.key)
                    beginWorkspaceCreate('folder')
                }
            },
            { key: 'divider-1', divider: true },
            {
                key: 'blank-refresh',
                label: '刷新目录',
                icon: 'RefreshCw',
                onSelect: () => void refreshWorkspace()
            },
            {
                key: 'blank-add-to-chat',
                label: '添加工作区到对话',
                icon: 'MessageSquarePlus',
                onSelect: () => emitReferenceToChat({
                    path: root.key,
                    name: root.name,
                    kind: 'folder'
                })
            }
        ]
        showContextMenu(event, items, root.name)
    }

    /**
     * 键盘快捷操作：F2 重命名选中项，Delete 删除选中项
     */
    const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
        if (editingKey || draft || !selectedKey) return
        if (event.key === 'F2') {
            event.preventDefault()
            setEditingKey(selectedKey)
        } else if (event.key === 'Delete' && selectedKey !== root.key) {
            const node = findWorkspaceNode(selectedKey)
            if (node) {
                event.preventDefault()
                removeNode({ key: node.key, label: node.name, isFile: node.kind === 'file' })
            }
        }
    }

    return (
        <div
            className="workspace-tree"
            tabIndex={0}
            onKeyDown={handleKeyDown}
            onContextMenu={openBlankMenu}
        >
            <Tree
                key={root.key}
                treeData={treeData}
                selectedKey={selectedKey}
                expandedKeys={expandedKeys}
                editingKey={editingKey}
                loadingKeys={loadingKeys}
                draftValidate={name => !name.trim() || !isWorkspaceNameTaken(name)}
                onExpandedChange={next => writeExpandedKeys(root.key, next)}
                onCreateCommit={name => void handleCreate(name)}
                onCreateCancel={() => cancelWorkspaceCreate()}
                onEditCommit={(key, name) => void commitRename(key, name)}
                onEditCancel={() => setEditingKey('')}
                onSelect={key => {
                    setSelectedKey(key)
                    writeWorkspaceSelection(key)
                }}
                onExpand={handleExpand}
                onDoubleClick={handleDoubleClick}
                onContextMenu={openMenu}
            />
        </div>
    )
}
