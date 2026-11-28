/**--------------------------------------------
 * @author lyf
 * @since 2026-11-15
 * @description 侧边弹出层装配：开合状态与面板内容都在注册表，组件本身无必需属性
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import '../style/sidebar.css'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { SidebarLogic, SidebarRegistry } from './logic'
import { SidebarTemplete } from './templete'
import { useAutoRef } from '../useAutoRef'
import type { SidebarRenderFactory } from './declare'

export interface SidebarProps {
    /// 面板渲染工厂：缺省走内置模板
    renderFactory?: SidebarRenderFactory
}

/// 缺省渲染：停靠位面板交给内置模板
const defaultRenderFactory: SidebarRenderFactory = proxyData => <SidebarTemplete proxyData={proxyData} />

/**
 * 侧边弹出层：无必需属性，开合状态与内容全部来自注册表
 * @param props 面板渲染工厂（可选）
 * @returns 侧边弹出层节点
 */
export function Sidebar(props: SidebarProps = {}) {
    /// props 保持最新：渲染工厂可在运行期替换
    const propsRef = useRef(props)
    propsRef.current = props

    const [logic] = useState(
        () => new SidebarLogic(proxyData => (propsRef.current.renderFactory ?? defaultRenderFactory)(proxyData))
    )

    /// 订阅全部停靠位状态：开合 / 激活视图 / 注册表版本变化都触发重渲染
    const snapshot = useAutoRef(() => logic.track())

    /// 渲染后刷新边缘渐隐：开合 / 切视图 / 布局变化都会走到这里
    useLayoutEffect(() => {
        logic.syncFades()
    })

    /// 全局监听：Esc 收全部面板，窗口与宿主尺寸变化重算渐隐
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') SidebarRegistry.close()
        }
        const onResize = (): void => logic.syncFades()
        document.addEventListener('keydown', onKeyDown)
        window.addEventListener('resize', onResize)

        let observer: ResizeObserver | null = null
        const host = document.querySelector<HTMLElement>('.side-popup-host')
        if (host && typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(onResize)
            observer.observe(host)
        }

        return () => {
            document.removeEventListener('keydown', onKeyDown)
            window.removeEventListener('resize', onResize)
            observer?.disconnect()
        }
    }, [logic])

    return <>{logic.render(snapshot)}</>
}

export { SidebarRegistry } from './logic'
export type {
    SidebarSlotFacade,
    SidebarPanelData,
    SidebarProxyData,
    SidebarRenderFactory
} from './declare'
export default Sidebar
