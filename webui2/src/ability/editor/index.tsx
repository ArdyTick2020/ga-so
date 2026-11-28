import { explorerFacade } from '@/ability/core/explorer'
import type { ExplorerFacade, ExplorerScope } from '@/ability/core/explorer'
import { sideActivityBarFacade } from '@/workbench/sidebar_action'
import type { SideActivityBarLogoMenuFacade } from '@/workbench/sidebar_action'
import { openEditorFile, registerReviewBar } from './editor_core_part'
import { registerEditorSettings } from './editor_settings_part'
import { openWorkspaceSidebar, restoreWorkspaceSidebar } from './editor_sidebar_part'
import { AI_PANEL_KEY, registerAiPanel } from './editor_ai_part'
import { refreshWorkspace } from './request'

export { handleWorkspaceSlotSelect } from './editor_sidebar_part'

// 模块加载即注册编辑器设置，并按上次记录的目录恢复工作区（目录取不到则不自动打开）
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
void restoreWorkspaceSidebar()

/**
 * 弹出资源管理器弹窗并指定显示范围：先刷新目录树，再按范围打开
 * @param scope 只看文件夹 / 只看文件
 */
function openExplorer(scope: ExplorerScope): void {
    void refreshWorkspace()
    explorerFacade.open(scope)
}

/**
 * 资源管理器点「确定」：
 * - 文件范围且选中的是文件：在主内容区打开编辑器
 * - 目录范围且选中的是目录：把该目录作为工作区打开侧边栏
 * 「取消」不会走到这里，所以点击取消什么都不会发生
 * @param node 当前选中 / 进入的节点
 * @param scope 弹窗的显示范围
 */
export function handleExplorerConfirm(node: ExplorerFacade.Node, scope: ExplorerScope): void {
    if (scope === 'file') {
        void openEditorFile(node)
        return
    }
    if (scope !== 'folder' || node.kind !== 'folder') return
    openWorkspaceSidebar(node)
}

/// 资源管理：同名 group 归为一组，菜单里组内顺序即数组顺序
export const EDITOR_LOGO_MENU: SideActivityBarLogoMenuFacade.Item[] = [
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
