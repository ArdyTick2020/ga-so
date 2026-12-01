/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 右键菜单宿主：固定定位 + 视口内自动翻折，点击空白或 Esc 关闭
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { createPortal } from 'react-dom'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAutoRef } from '@/workbench/useAutoRef'
import { Lucide } from '@/components/lucide'
import { hideContextMenu } from './logic'
import { readContextMenu } from './logic'
import type { ContextMenuHostProps } from './declare'
import './style.css'

/// 菜单与视口边缘的安全距离
const EDGE = 8
/// 单项高度估算：用于首帧未测量时先粗定位，避免先闪到屏幕外
const ITEM_HEIGHT = 30

/**
 * 菜单宿主：挂在应用根部，全局只有一个
 * @param props 层级配置
 * @returns 菜单节点；未打开时为 null
 */
export function ContextMenuHost({ zIndex = 1600 }: ContextMenuHostProps) {
    /// 逐字段读取建立依赖：readContextMenu 返回响应式代理，直接返回对象不会触发订阅
    const snap = useAutoRef(() => {
        const menu = readContextMenu()
        return {
            open: menu.open,
            x: menu.x,
            y: menu.y,
            title: menu.title,
            items: menu.items.slice()
        }
    })
    const menuRef = useRef<HTMLDivElement>(null)
    const [pos, setPos] = useState({ x: snap.x, y: snap.y, ready: false })

    useEffect(() => {
        if (!snap.open) return
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') hideContextMenu()
        }
        const onPointer = (event: MouseEvent): void => {
            if (menuRef.current?.contains(event.target as Node)) return
            hideContextMenu()
        }
        window.addEventListener('keydown', onKey, true)
        window.addEventListener('mousedown', onPointer, true)
        window.addEventListener('resize', hideContextMenu)
        window.addEventListener('blur', hideContextMenu)
        return () => {
            window.removeEventListener('keydown', onKey, true)
            window.removeEventListener('mousedown', onPointer, true)
            window.removeEventListener('resize', hideContextMenu)
            window.removeEventListener('blur', hideContextMenu)
        }
    }, [snap.open])

    // 打开后按真实尺寸翻折：右侧空间不足时向左展开，底部不足时向上收起
    useLayoutEffect(() => {
        if (!snap.open) {
            setPos({ x: 0, y: 0, ready: false })
            return
        }
        const el = menuRef.current
        const width = el?.offsetWidth ?? 220
        const height = el?.offsetHeight ?? (snap.items.length * ITEM_HEIGHT + 12)
        const maxX = window.innerWidth - width - EDGE
        const maxY = window.innerHeight - height - EDGE
        const next = {
            x: Math.max(EDGE, Math.min(snap.x, maxX)),
            y: Math.max(EDGE, Math.min(snap.y, maxY)),
            ready: true
        }
        // 仅在像素位置变化时写状态：items 每次渲染都是新数组，不能进依赖，否则会自激
        setPos(prev => (prev.x === next.x && prev.y === next.y && prev.ready ? prev : next))
    }, [snap.open, snap.x, snap.y, snap.items.length])

    if (!snap.open) return null

    return createPortal(
        <div
            ref={menuRef}
            className="wb-context-menu"
            style={{
                left: pos.x,
                top: pos.y,
                zIndex,
                visibility: pos.ready ? 'visible' : 'hidden'
            }}
            onContextMenu={event => event.preventDefault()}
        >
            {snap.title ? <div className="wb-context-menu__title">{snap.title}</div> : null}
            {snap.items.map((item, index) => {
                if (item.divider) return <div key={`${item.key}-${index}`} className="wb-context-menu__divider" />
                return (
                    <button
                        key={`${item.key}-${index}`}
                        type="button"
                        className={[
                            'wb-context-menu__item',
                            item.danger ? 'wb-context-menu__item--danger' : '',
                            item.disabled ? 'wb-context-menu__item--disabled' : ''
                        ].filter(Boolean).join(' ')}
                        disabled={item.disabled}
                        onClick={() => {
                            if (item.disabled) return
                            hideContextMenu()
                            item.onSelect?.()
                        }}
                    >
                        <span className="wb-context-menu__icon">
                            {item.icon ? <Lucide icon={item.icon} size="0.95em" /> : null}
                        </span>
                        <span className="wb-context-menu__label">{item.label}</span>
                        {item.shortcut ? <span className="wb-context-menu__shortcut">{item.shortcut}</span> : null}
                    </button>
                )
            })}
        </div>,
        document.body
    )
}
