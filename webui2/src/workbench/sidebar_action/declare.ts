import type { ReactNode } from 'react'

/// 侧边活动栏统一暴露门面
export namespace SideActivityBarSlotFacade {

    /// 图标区：top是顶部常规区，bottom是底部设置区
    export type Region = 'top' | 'bottom'

    /**
     * 活动栏图标插槽
     * - {@link key} 唯一标识，区内互斥与选中态都以它为准
     * - {@link region} 归属区，决定排布位置与溢出策略
     * - {@link icon} 字符串图标名，由 Lucide 映射到图标组件
     * - {@link title} 悬浮提示与省略号下拉里的条目名，缺省回退 key
     * - {@link order} 区内排序权重，越小越靠上；同值按数组顺序
     */
    export interface Slot {
        key: string
        region: Region
        icon: string
        title?: string
        order?: number
    }

    /**
     * 选中事件负载
     * - {@link key} 被点击的插槽标识
     * - {@link region} 所属图标区（宿主据此决定弹哪一层）
     * - {@link active} 点击后是否处于选中态；再点已选中项为 false，宿主可据此收起弹层
     */
    export interface SelectPayload {
        key: string
        region: Region
        active: boolean
    }

    /**
     * 门面：活动栏图标对外唯一入口，能力包经 host.sideActivityBar 挂入 / 摘除图标
     * - {@link register} 注册图标，同 key 覆盖
     * - {@link unregister} 按 key 摘除
     * - {@link slots} 当前已注册图标（含宿主内置项之外的外部贡献）
     * - {@link clear} 清空指定区的选中高亮（外部收起弹层时回写），缺省清两区
     */
    export interface Facade {
        register: (slot: Slot) => void
        unregister: (key: string) => void
        slots: () => Slot[]
        clear: (region?: Region) => void
        /**
         * 以编程方式点亮图标：用于外部打开面板时同步选中态，不触发点击回调
         * @param key 插槽标识
         * @param region 所属图标区，缺省为顶部
         */
        activate: (key: string, region?: Region) => void
    }
}

/// 活动栏 logo 菜单：桌面右键 / 移动端长按唤出，默认空，内容全部由外部注入
export namespace SideActivityBarLogoMenuFacade {

    /**
     * 菜单项
     * - {@link group} 组名，仅用于归类，菜单里不渲染，组与组之间用横线隔开
     * - {@link label} 菜单项文案
     * - {@link icon} 图标名，由 Lucide 映射，缺省不显示图标
     * - {@link shortcut} 快捷键文案，仅展示不绑定
     * - {@link onSelect} 点击事件
     */
    export interface Item {
        group?: string
        label: string
        icon?: string
        shortcut?: string
        onSelect?: () => void
    }

    /// 归好组的渲染素材：组名只作标识，不显示
    export interface Group {
        group: string
        items: Item[]
    }
}

/**
 * 活动栏组件属性
 * - {@link slots} 宿主声明的插槽，与能力包注册项合并后参与排序与容量裁剪
 * - {@link onSelect} 点击图标的回调，负载见 {@link SideActivityBarSlotFacade.SelectPayload}
 * - {@link logoMenu} logo 菜单数据，缺省或空数组时 logo 上不弹菜单
 */
export interface SideActivityBarProps {
    slots: SideActivityBarSlotFacade.Slot[]
    onSelect: (payload: SideActivityBarSlotFacade.SelectPayload) => void
    logoMenu?: SideActivityBarLogoMenuFacade.Item[]
}

/**
 * 活动栏渲染素材：逻辑层算好可见项与交互，模板层只负责拼 JSX
 * - {@link topItems} 顶部常规区可见项（已按容量裁剪，溢出时由模板补省略号）
 * - {@link topOverflows} 顶部常规区是否溢出
 * - {@link bottomItems} 底部设置区可见项（已按容量截断）
 * - {@link overflowItems} 被折叠进省略号的插槽，作下拉菜单数据源
 * - {@link overflowActive} 被折叠进省略号的项里有选中项 → 省略号本身显示选中态
 * - {@link overflowOpen} 省略号下拉是否展开
 * - {@link activeTop} 顶部区当前选中标识
 * - {@link activeBottom} 底部区当前选中标识
 * - {@link tipKey} 当前悬浮提示的插槽标识，空串表示不提示
 * - {@link itemCls} 图标格类名（含选中背景 / 指示条）
 * - {@link select} 点击图标：区内互斥、跨区共存，再点已选中项熄灭
 * - {@link showTip} 悬浮显示提示：选中项不显示
 * - {@link hideTip} 移出隐藏提示
 * - {@link setOverflowOpen} 省略号下拉开合
 */
export interface SideActivityBarProxyData {
    topItems: SideActivityBarSlotFacade.Slot[]
    topOverflows: boolean
    bottomItems: SideActivityBarSlotFacade.Slot[]
    overflowItems: SideActivityBarSlotFacade.Slot[]
    overflowActive: boolean
    overflowOpen: boolean
    activeTop: string
    activeBottom: string
    tipKey: string
    logoMenuGroups: SideActivityBarLogoMenuFacade.Group[]
    logoMenuOpen: boolean
    setLogoMenuOpen: (open: boolean) => void
    runLogoMenu: (item: SideActivityBarLogoMenuFacade.Item) => void
    itemCls: (slot: SideActivityBarSlotFacade.Slot) => string
    select: (slot: SideActivityBarSlotFacade.Slot) => void
    showTip: (slot: SideActivityBarSlotFacade.Slot) => void
    hideTip: () => void
    setOverflowOpen: (open: boolean) => void
}

/**
 * 活动栏渲染工厂：逻辑层注入，模板层实现
 * @param props 组件属性
 * @param proxyData 渲染素材
 * @returns 活动栏节点
 */
export type SideActivityBarRenderFactory = (
    props: SideActivityBarProps,
    proxyData: SideActivityBarProxyData
) => ReactNode
