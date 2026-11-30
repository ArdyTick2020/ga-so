import type { ReactNode } from 'react'

/// 顶部栏Genkit插槽门面
export namespace TopbarSlotFacade {

    /// 窗口操作
    export type WindowAction = 'minimize' | 'maximize' | 'close'

    /**
     * 顶部栏插槽
     * - {@link key} 插槽键：与内置项同键时覆盖内置渲染
     * - {@link order} 排序权重，越小越靠左；同值按数组顺序，缺省取内置项的权重或 0
     * - {@link spaceBefore} 与左侧相邻项之间的间距倍数（单位间距的 N 倍），缺省 1，0 表示完全贴边
     * - {@link spacer} 弹性占位槽：吃掉剩余宽度，用来把后面的项推到右侧或让中段居中
     * - {@link render} 槽内容；spacer 槽与内置项可省略
     */
    export interface Slot {
        key: string
        order?: number
        spaceBefore?: number
        spacer?: boolean
        render?: () => ReactNode
    }

    /**
     * 门面：顶部栏插槽对外唯一入口，能力包经 host.topbar 挂入 / 摘除插槽
     * - {@link register} 注册插槽，同 key 覆盖
     * - {@link unregister} 按 key 摘除
     * - {@link slots} 当前已注册插槽
     */
    export interface Facade {
        register: (slot: Slot) => void
        unregister: (key: string) => void
        slots: () => Slot[]
    }
}

/**
 * 顶栏状态条目：状态卡片分组内的一行
 *
 * - {@link key} 条目键：卡片按它归类（branch / sync / issues / notifications 等）
 * - {@link label} 行文案
 * - {@link icon} 行首图标名，省略则该行只有文案
 * - {@link title} hover 文字提示，省略则不挂浮层
 * - {@link tone} 图标色调，省略为次级色
 * - {@link align} 归属侧，'right' 表示状态图标区（编辑器组）
 */
export interface FooterItem {
    key: string
    label: string
    icon?: string
    title?: string
    tone?: 'error' | 'warning'
    align?: 'left' | 'right'
}

/**
 * 顶部栏组件属性
 * - {@link branch} 当前分支名（Git 卡片本轮不移植，仅保留契约）
 * - {@link footerItems} 状态条目（状态卡片本轮不移植，仅保留契约）
 * - {@link slots} 外部插槽；与内置项同 key 覆盖，按 order 排序
 * - {@link caption} 窗口控制执行器：只有桌面外壳传入时才渲染尾区按钮
 */
export interface TopbarProps {
    branch?: string
    footerItems?: FooterItem[]
    slots?: TopbarSlotFacade.Slot[]
    caption?: (action: TopbarSlotFacade.WindowAction) => void
}

/**
 * 顶部栏视图契约
 * - {@link slots} 已合并、已排序的插槽序列（含弹性占位槽）
 * - {@link gitCls} 版本控制按钮 class（Git 卡片本轮不移植，恒为静态 class）
 * - {@link startupCls} 启动项选择器 class：菜单打开时带 --open，箭头旋转交 CSS
 * - {@link startupLabel} 当前启动项名（菜单选中后驱动按钮文案）
 * - {@link toggleGitCard} 点击版本控制按钮：本轮空实现，不弹卡片
 * - {@link toggleStatusCard} 点击状态图标：本轮空实现，不弹卡片
 * - {@link setStartupOpen} 启动项菜单开合同步（驱动 --open 类）
 * - {@link selectStartup} 启动项菜单选中：更新按钮文案并收起菜单
 */
export interface TopbarProxyData {
    slots: () => TopbarSlotFacade.Slot[]
    gitCls: () => string
    startupCls: () => string
    startupLabel: () => string
    toggleGitCard: () => void
    toggleStatusCard: () => void
    setStartupOpen: (open: boolean) => void
    selectStartup: (key: string) => void
}

/**
 * 顶部栏渲染工厂：由装配层注入，把视图契约渲染成 ReactNode
 * @param props 组件属性（branch / footerItems / slots / caption）
 * @param proxyData 顶部栏视图契约
 * @returns 顶部栏 ReactNode
 */
export type TopbarRenderFactory = (props: TopbarProps, proxyData: TopbarProxyData) => ReactNode
