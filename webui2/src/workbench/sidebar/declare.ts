import type { ReactNode, WheelEvent } from 'react'

/// 侧边弹出层统一暴露门面
export namespace SidebarSlotFacade {

    /// 停靠位：左侧、右侧承载侧边弹出，底部承载底部弹窗
    export type Dock = 'left' | 'right' | 'bottom'

    /// 活动栏分区：顶部区驱动侧边弹出，底部区驱动底部弹窗，两者互不冲突
    export type Region = 'top' | 'bottom'

    /** 标题栏快捷操作：一次性按钮，只执行事件
     * - {@link key} 操作 key，用于切换操作时重建内容
     * - {@link icon} 操作图标，显示在标题栏上
     * - {@link title} 操作标题，显示在标题栏上
     * - {@link onClick} 操作点击事件，执行时传递操作对象
     */
    export interface Action {
        key: string
        icon: string
        title: string
        onClick?: (action: Action) => void
    }

    /**
     * 「更多」菜单项：下拉菜单里的一条
     * - 无 {@link checked} 视为一次性按钮，点一次执行一次
     * - 有 {@link checked} 视为持续存在的选项，勾选态由外部持有，每次打开菜单重新读取
     */
    export interface MoreItem {
        key: string
        label: string
        icon?: string
        checked?: () => boolean
        onSelect?: (item: MoreItem) => void
    }

    /** 内容视图：一份视图同时供给内容块与底部切换项
     * - {@link key} 视图 key，用于切换视图时重建内容
     * - {@link label} 视图标签，显示在切换项上
     * - {@link title} 视图标题，显示在内容块上
     * - {@link actions} 视图操作，显示在内容块上
     * - {@link more} 视图更多操作，显示在内容块上
     * - {@link render} 视图渲染函数，返回渲染节点
     */
    export interface View {
        key: string
        label: string
        title?: string
        actions?: Action[]
        more?: MoreItem[]
        render: () => ReactNode
    }

    /**
     * 面板注册项：描述一块可弹出的面板
     * - {@link region} 决定由哪一区的按钮驱动
     * - {@link side} 仅侧边弹出有效，缺省停靠左侧
     * - {@link actions} / {@link more} 是面板级缺省，视图内可各自覆盖
     */
    export interface Slot {
        key: string
        region: Region
        side?: 'left' | 'right'
        title: string
        actions?: Action[]
        more?: MoreItem[]
        views: View[]
    }

    /**
     * 门面：侧边弹出层对外唯一入口，能力包经 host.sidebar 注册面板并驱动开合
     * - {@link register} 注册面板，同停靠位同 key 覆盖
     * - {@link unregister} 摘除面板；摘的是当前打开的面板则一并收起
     * - {@link open} 打开指定面板，已在打开则仅切换
     * - {@link toggle} 开者关、关者开
     * - {@link close} 不传 key 收全部，传 key 只收该面板
     * - {@link isOpen} 指定面板是否打开
     * - {@link openKey} 停靠位当前打开的面板 key，空串为未开
     * - {@link slotOf} 停靠位当前打开的面板注册项，未开为 null
     */
    export interface Facade {
        register: (slot: Slot) => void
        unregister: (region: Region, key: string) => void
        open: (key: string, region?: Region) => void
        toggle: (key: string, region?: Region) => void
        close: (key?: string, region?: Region) => void
        isOpen: (key: string, region?: Region) => boolean
        openKey: (dock: Dock) => string
        slotOf: (dock: Dock) => Slot | null
    }
}

/**
 * 停靠位上面板的渲染素材：标题 / 操作 / 更多菜单优先取视图覆盖，缺省回落面板级配置
 * - {@link key} 面板 key，用于切换面板时重建内容
 * - {@link activeKey} 当前激活视图 key
 * - {@link runMore} 执行「更多」菜单项，执行时传递菜单项对象
 * - {@link tabScroll} 刷新切换栏边缘渐隐，参数为切换栏元素
 */
export interface SidebarPanelData {
    key: string
    views: SidebarSlotFacade.View[]
    activeKey: () => string
    title: () => string
    actions: () => SidebarSlotFacade.Action[]
    more: () => SidebarSlotFacade.MoreItem[]
    switchView: (key: string) => void
    runAction: (action: SidebarSlotFacade.Action) => void
    runMore: (item: SidebarSlotFacade.MoreItem) => void
    tabWheel: (e: WheelEvent<HTMLElement>) => void
    tabScroll: (el: HTMLElement) => void
}

/**
 * 侧边弹出层渲染素材：逐停靠位给出当前面板
 * - {@link panelOf} 返回停靠位上的面板渲染素材，未开为 null
 */
export interface SidebarProxyData {
    panelOf: (dock: SidebarSlotFacade.Dock) => SidebarPanelData | null
}

/**
 * 侧边弹出层渲染工厂：根据渲染素材生成渲染节点
 * @param proxyData 渲染素材
 * @returns 渲染节点
 */
export type SidebarRenderFactory = (proxyData: SidebarProxyData) => ReactNode
