/**--------------------------------------------
 * @author lyf
 * @since 2026-11-15
 * @description 工作台外壳组装：左侧活动栏 + 右侧顶栏
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useEffect } from 'react'
import { SideActivityBar, sideActivityBarFacade } from './sidebar_action'
import type { SideActivityBarLogoMenuFacade, SideActivityBarSlotFacade } from './sidebar_action'
import { Sidebar, SidebarRegistry } from './sidebar'
import { Mainland, ContentRegistry } from './content'
import { Footer } from './footer'
import { Topbar } from './topbar'
import type { FooterItem, TopbarSlotFacade } from './topbar'
import { useAutoRef } from './useAutoRef'
import { openSettings } from '@/ability/core/settings'
import './style/tokens.css'
import './style/surface.css'

/// 底部常驻的设置入口：弹窗形态，点击即开面板，不保留选中态
const SETTINGS_SLOT: SideActivityBarSlotFacade.Slot = {
    key: 'settings',
    region: 'bottom',
    icon: 'Settings',
    title: '设置',
    order: Number.MAX_SAFE_INTEGER
}

export interface SurfaceProps {
    activitySlots?: SideActivityBarSlotFacade.Slot[]
    topSlots?: TopbarSlotFacade.Slot[]
    branch?: string
    footerItems?: FooterItem[]
    caption?: (action: TopbarSlotFacade.WindowAction) => void
    onSelect?: (payload: SideActivityBarSlotFacade.SelectPayload) => void
    logoMenu?: SideActivityBarLogoMenuFacade.Item[]
}

/**
 * 工作台外壳
 * @param props 活动栏插槽 / 顶栏插槽 / 底栏条目 / 窗口控制执行器
 * @returns 外壳节点
 */
export function Surface({
    activitySlots = [],
    topSlots = [],
    branch = '',
    footerItems = [],
    caption,
    onSelect,
    logoMenu
}: SurfaceProps) {
    const leftOpen = useAutoRef(() => SidebarRegistry.openKey('left') !== '')
    const rightOpen = useAutoRef(() => SidebarRegistry.openKey('right') !== '')

    useEffect(() => {
        ContentRegistry.setPushed?.(leftOpen)
        ContentRegistry.setPushedRight?.(rightOpen)
        if (leftOpen || rightOpen) ContentRegistry.setVisible?.(true)
        else sideActivityBarFacade.clear('top')
    }, [leftOpen, rightOpen])

    const handleSelect = (payload: SideActivityBarSlotFacade.SelectPayload): void => {
        onSelect?.(payload)
        if (payload.key === SETTINGS_SLOT.key) {
            sideActivityBarFacade.clear('bottom')
            openSettings()
            return
        }
        if (payload.active) SidebarRegistry.toggle(payload.key, payload.region)
        else SidebarRegistry.close(payload.key, payload.region)
    }

    return (
        <div className="work-bench wb-flex">
            <SideActivityBar
                slots={[...activitySlots, SETTINGS_SLOT]}
                onSelect={handleSelect}
                logoMenu={logoMenu}
            />
            <div className="work-bench__main wb-flex">
                <Topbar
                    branch={branch}
                    footerItems={footerItems}
                    slots={topSlots}
                    caption={caption}
                />
                <Mainland />
            </div>
            <Sidebar />
            <Footer />
        </div>
    )
}

export type { FooterItem, SideActivityBarLogoMenuFacade, SideActivityBarSlotFacade, TopbarSlotFacade }
export default Surface
