import Surface from '@/workbench/surface'
import { useAutoRef } from '@/workbench/useAutoRef'
import { ExplorerDialog } from '@/ability/core/explorer'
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
import { loadWorkspaceChildren, readWorkspaceRoots } from '@/ability/editor/request'

function App() {
    /// 工作区树由请求返回：资源管理器弹窗直接消费同一份缓存
    const roots = useAutoRef(() => readWorkspaceRoots())

    return (
        <>
            <Surface logoMenu={EDITOR_LOGO_MENU} onSelect={handleWorkspaceSlotSelect} />
            <ExplorerDialog
                roots={roots}
                onConfirm={handleExplorerConfirm}
                onContextMenu={handleExplorerContextMenu}
                onLoadChildren={key => loadWorkspaceChildren(key)}
            />
            <SettingsDialog />
            <ContextMenuHost />
        </>
    )
}

export default App
