/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 顶部栏（React 版）
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useRef } from 'react'
import '../style/topbar.css'
import { onRef } from '@/utils'
import { useAutoRef } from '../useAutoRef'
import type { TopbarProps, TopbarRenderFactory } from './declare'
import { createProxyData, DEFAULT_STARTUP, resolveSlots, type TopbarState } from './logic'
import { TopbarTemplete } from './templete'

/// 装配层注入的渲染工厂：视图契约 -> ReactNode
const renderTopbar: TopbarRenderFactory = (props, proxyData) =>
    new TopbarTemplete(props, proxyData).render()

/**
 * 顶部栏
 * @param props 分支 / 状态条目 / 外部插槽 / 窗口控制执行器
 * @returns 顶部栏节点
 */
export function Topbar(props: TopbarProps) {
    /**
     * props 用 ref 保持最新：useAutoRef 的订阅闭包只创建一次，
     * 后续 props 变化由 React 重渲染带进来，插槽序列按最新 props 重算。
     */
    const propsRef = useRef(props)
    propsRef.current = props

    /// 响应式状态用对象容器承载原始值
    const state = useRef(onRef<TopbarState>({ startupKey: DEFAULT_STARTUP, startupOpen: false })).current

    /// 订阅状态与注册表：任一变化触发重渲染，渲染期再取最新快照
    /// onRef 读取基本值会给装箱对象，这里在快照边界归一化成原始值
    const snapshot = useAutoRef(() => ({
        slots: resolveSlots(propsRef.current.slots),
        startupKey: String(state.startupKey),
        startupOpen: state.startupOpen.valueOf()
    }))

    const proxyData = createProxyData(state, snapshot)

    return <>{renderTopbar(propsRef.current, proxyData)}</>
}

export { TopbarRegistry } from './logic'
export type {
    FooterItem,
    TopbarProps,
    TopbarProxyData,
    TopbarRenderFactory,
    TopbarSlotFacade
} from './declare'
export default Topbar
