/**--------------------------------------------
 * @author lyf
 * @since 2026-09-18
 * @description 侧边活动栏组件装配（React 版）
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { onRef } from '@/utils'
import { useAutoRef } from '../useAutoRef'
import { measureCapacity, groupLogoMenu, resolveBottom, resolveTop, sideActivityBarFacade, takePendingActive } from './logic'
import { SideActivityBarTemplete } from './templete'
import type {
    SideActivityBarLogoMenuFacade,
    SideActivityBarProps,
    SideActivityBarProxyData,
    SideActivityBarSlotFacade
} from './declare'
import '../style/sidebar-action.css'

/// 活动栏本地响应式状态
interface BarState {
    activeTop: string
    activeBottom: string
    maxTotal: number
    overflowOpen: boolean
    tipKey: string
    logoMenuOpen: boolean
}

/**
 * 侧边活动栏：左侧图标区，顶部常规区溢出时折叠进省略号，底部设置区保留常驻入口
 * @param props 插槽列表与选中回调
 * @returns 活动栏节点
 */
export function SideActivityBar(props: SideActivityBarProps) {
    /// 组件内部响应式状态：原始值必须放进对象容器才能触发订阅
    const stateRef = useRef(onRef<BarState>({
        activeTop: '',
        activeBottom: '',
        maxTotal: Number.POSITIVE_INFINITY,
        overflowOpen: false,
        tipKey: '',
        logoMenuOpen: false
    }))
    const state = stateRef.current

    /// props 用 ref 保留最新值，测量与事件回调始终读到当前插槽
    const propsRef = useRef(props)
    propsRef.current = props

    const barRef = useRef<HTMLElement>(null)
    const logoRef = useRef<HTMLDivElement>(null)
    const groupRef = useRef<HTMLDivElement>(null)
    const [, setMeasureEpoch] = useState(0)

    const snap = useAutoRef(() => {
        // onRef 会把原始值装箱，快照统一拆回原始值再参与计算
        const maxTotal = state.maxTotal.valueOf()
        const activeTop = String(state.activeTop)
        const activeBottom = String(state.activeBottom)
        const top = resolveTop(propsRef.current.slots, maxTotal)
        const bottom = resolveBottom(propsRef.current.slots, maxTotal)
        return {
            topItems: top.items,
            topOverflows: top.overflow,
            topHidden: top.hidden,
            bottomItems: bottom,
            overflowActive: top.hidden.some(slot => slot.key === activeTop),
            activeTop,
            activeBottom,
            overflowOpen: state.overflowOpen.valueOf(),
            tipKey: String(state.tipKey),
            logoMenuGroups: groupLogoMenu(propsRef.current.logoMenu),
            logoMenuOpen: state.logoMenuOpen.valueOf()
        }
    })

    /**
     * 插槽是否处于该区选中态
     * @param slot 插槽
     * @returns 是否选中
     */
    const isActive = (slot: SideActivityBarSlotFacade.Slot): boolean =>
        String(slot.region === 'top' ? state.activeTop : state.activeBottom) === slot.key

    /**
     * 点击图标：区内互斥、跨区共存，再点已选中项熄灭
     * @param slot 被点击的插槽
     */
    const select = (slot: SideActivityBarSlotFacade.Slot): void => {
        const active = isActive(slot) ? '' : slot.key
        if (slot.region === 'top') state.activeTop = active
        else state.activeBottom = active
        state.overflowOpen = false
        state.tipKey = ''
        state.logoMenuOpen = false
        props.onSelect({ key: slot.key, region: slot.region, active: active !== '' })
    }

    /**
     * 悬浮提示：选中项不提示，避免和常驻选中态重复
     * @param slot 插槽
     */
    const showTip = (slot: SideActivityBarSlotFacade.Slot): void => {
        if (isActive(slot)) return
        state.tipKey = slot.key
    }

    const hideTip = (): void => {
        state.tipKey = ''
    }

    const setOverflowOpen = (open: boolean): void => {
        state.overflowOpen = open
        if (open) {
            state.tipKey = ''
            state.logoMenuOpen = false
        }
    }

    /**
     * logo 菜单开合：外部没传菜单项时无菜单可开
     * @param open 是否展开
     */
    const setLogoMenuOpen = (open: boolean): void => {
        if (open && groupLogoMenu(propsRef.current.logoMenu).length === 0) return
        state.logoMenuOpen = open
        if (open) {
            state.overflowOpen = false
            state.tipKey = ''
        }
    }

    /**
     * 执行菜单项：先收起菜单再抛事件，避免外部弹窗被残留浮层遮住
     * @param item 被点击的菜单项
     */
    const runLogoMenu = (item: SideActivityBarLogoMenuFacade.Item): void => {
        state.logoMenuOpen = false
        item.onSelect?.()
    }

    const itemCls = (slot: SideActivityBarSlotFacade.Slot): string => {
        const active = slot.region === 'top'
            ? snap.activeTop === slot.key
            : snap.activeBottom === slot.key
        return active
            ? 'side-bar__cell side-bar__cell--active'
            : 'side-bar__cell'
    }

    /**
     * 由常驻节点量出容量并写回状态
     */
    const measure = (): void => {
        const bar = barRef.current
        const logo = logoRef.current
        const group = groupRef.current
        if (!bar || !logo || !group) return
        const total = measureCapacity(bar, logo, group)
        if (total === null || total === state.maxTotal.valueOf()) return
        state.maxTotal = total
        // 布局阶段测量时 useAutoRef 尚未订阅，补一次重渲染让容量立即生效
        setMeasureEpoch(epoch => epoch + 1)
    }

    useLayoutEffect(() => {
        measure()
        const bar = barRef.current
        if (!bar) return
        const observer = new ResizeObserver(() => measure())
        observer.observe(bar)
        // BASE-SIZE 跟视口宽度走，宽度变化时单格尺寸变了但活动栏高度未必变，需要额外听窗口
        window.addEventListener('resize', measure)
        return () => {
            observer.disconnect()
            window.removeEventListener('resize', measure)
        }
        // 只挂一次：测量函数内部读 ref，始终拿最新节点
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
        // 启动恢复等早于挂载的点亮请求，在这里补一次选中态
        const pending = takePendingActive()
        if (pending) {
            if (pending.region === 'bottom') state.activeBottom = pending.key
            else state.activeTop = pending.key
        }
        sideActivityBarFacade.clear = (region?: SideActivityBarSlotFacade.Region) => {
            if (!region || region === 'top') state.activeTop = ''
            if (!region || region === 'bottom') state.activeBottom = ''
        }
        // 外部打开面板时同步选中态：只改高亮，不触发点击回调
        sideActivityBarFacade.activate = (key: string, region: SideActivityBarSlotFacade.Region = 'top') => {
            if (region === 'bottom') state.activeBottom = key
            else state.activeTop = key
        }
        return () => {
            sideActivityBarFacade.clear = () => { }
            sideActivityBarFacade.activate = () => { }
        }
        // 高亮状态属于组件内部，只有当前实例能清
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const proxyData: SideActivityBarProxyData = {
        topItems: snap.topItems,
        topOverflows: snap.topOverflows,
        bottomItems: snap.bottomItems,
        overflowItems: snap.topHidden,
        overflowActive: snap.overflowActive,
        overflowOpen: snap.overflowOpen,
        activeTop: snap.activeTop,
        activeBottom: snap.activeBottom,
        tipKey: snap.tipKey,
        logoMenuGroups: snap.logoMenuGroups,
        logoMenuOpen: snap.logoMenuOpen,
        setLogoMenuOpen,
        runLogoMenu,
        itemCls,
        select,
        showTip,
        hideTip,
        setOverflowOpen
    }

    return (
        <SideActivityBarTemplete
            proxyData={proxyData}
            refs={{ bar: barRef, logo: logoRef, group: groupRef }}
        />
    )
}

export { sideActivityBarFacade } from './logic'
export type { SideActivityBarLogoMenuFacade, SideActivityBarSlotFacade } from './declare'
export default SideActivityBar
