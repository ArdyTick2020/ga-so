/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 工作区侧边栏装配：把选中目录注册成 workbench/sidebar 面板
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { SidebarRegistry } from '@/workbench/sidebar'
import { sideActivityBarFacade } from '@/workbench/sidebar_action'
import type { SideActivityBarSlotFacade } from '@/workbench/sidebar_action'
import type { ExplorerFacade } from '@/ability/core/explorer'
import { readWorkspaceRootKey, writeWorkspaceRootKey } from '@/store'
import { connectWorkspaceWatch, findWorkspaceNode, readWorkspaceRoots, refreshWorkspace } from '../request'
import { ensureRightPanelWidth } from '@/workbench/content'
import { AI_PANEL_KEY, closeAiPanel, openAiPanel, toggleAiPanel } from '../editor_ai_part'
import {
    beginWorkspaceCreate,
    cancelWorkspaceCreate,
    WORKSPACE_SIDEBAR_KEY,
    WORKSPACE_VIEW_KEY,
    writeWorkspaceRoot
} from './logic'
import { WorkspaceTree } from './templete'

/// 面板标题：没有选过目录时不显示
const PANEL_TITLE = '工作区'

/**
 * 按选中目录打开工作区侧边栏
 * 只在资源管理器弹窗点击「确定」后调用，取消不触发
 * @param root 选中的目录节点
 */
export function openWorkspaceSidebar(root: ExplorerFacade.Node): void {
    writeWorkspaceRoot(root)
    // 换目录时丢弃尚未命名的行
    cancelWorkspaceCreate()
    // 记录本次打开的目录，刷新 / 重进时按它恢复
    writeWorkspaceRootKey(root.key)

    // 活动栏图标：与面板同 key，点击即开合工作区；打开时同步点亮
    sideActivityBarFacade.register({
        key: WORKSPACE_SIDEBAR_KEY,
        region: 'top',
        icon: 'Folder',
        title: PANEL_TITLE
    })
    sideActivityBarFacade.activate(WORKSPACE_SIDEBAR_KEY, 'top')

    // 同名 key 重复注册即覆盖，标题与内容始终跟随最近一次选中的目录
    SidebarRegistry.register({
        key: WORKSPACE_SIDEBAR_KEY,
        region: 'top',
        side: 'left',
        title: PANEL_TITLE,
        actions: [
            {
                key: 'ai',
                icon: 'Sparkles',
                title: 'AI 助手',
                onClick: () => toggleAiPanel()
            },
            {
                key: 'refresh',
                icon: 'RefreshCw',
                title: '刷新工作区',
                onClick: () => void refreshWorkspace()
            },
            {
                key: 'new-folder',
                icon: 'FolderPlus',
                title: '新建文件夹',
                onClick: () => beginWorkspaceCreate('folder')
            },
            {
                key: 'new-file',
                icon: 'FilePlus',
                title: '新建文件',
                onClick: () => beginWorkspaceCreate('file')
            }
        ],
        views: [
            {
                key: WORKSPACE_VIEW_KEY,
                label: '目录',
                title: root.name,
                render: () => <WorkspaceTree />
            }
        ]
    })

    SidebarRegistry.open(WORKSPACE_SIDEBAR_KEY, 'top')
    // AI 侧栏跟随工作区侧边栏一起出现
    openAiPanel()
}

/**
 * 活动栏点击：工作区图标开合时 AI 侧栏跟随；AI 图标可单独开合，不依赖工作区
 * @param payload 活动栏点击事件
 */
export function handleWorkspaceSlotSelect(payload: SideActivityBarSlotFacade.SelectPayload): void {
    // AI 图标由工作台直接 toggle，这里只补默认宽度，避免首次从活动栏打开时过窄
    if (payload.key === AI_PANEL_KEY) {
        if (payload.active) ensureRightPanelWidth()
        return
    }
    if (payload.key !== WORKSPACE_SIDEBAR_KEY) return
    if (payload.active) openAiPanel()
    else closeAiPanel()
}

/**
 * 恢复上次打开的工作区：首次进入默认展开服务端根目录，并建立磁盘实时监听
 */
export async function restoreWorkspaceSidebar(): Promise<void> {
    connectWorkspaceWatch()
    await refreshWorkspace()
    const key = readWorkspaceRootKey()
    const saved = key ? findWorkspaceNode(key) : null
    if (saved && saved.kind === 'folder') {
        openWorkspaceSidebar(saved)
        return
    }
    const fallback = readWorkspaceRoots()[0]
    if (fallback && fallback.kind === 'folder') {
        openWorkspaceSidebar(fallback)
    }
}
