/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 右键菜单状态：全局单例，任何模块调用 showContextMenu 即可弹出
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { onRef } from '@/utils'
import type { ContextMenuState, ContextMenuItem, MenuAnchor } from './declare'

/// 初始状态：关闭
const state = (onRef<ContextMenuState>({
    open: false,
    x: 0,
    y: 0,
    items: [],
    title: ''
}) as unknown as { toJSON(): ContextMenuState }).toJSON()

/**
 * 弹出菜单
 * @param anchor 鼠标事件或坐标
 * @param items 菜单项
 * @param title 菜单顶部标题，可省略
 */
export function showContextMenu(anchor: MenuAnchor, items: ContextMenuItem[], title?: string): void {
    if (!items.length) return
    state.items = items
    state.x = Number(anchor.clientX)
    state.y = Number(anchor.clientY)
    state.title = title ?? ''
    state.open = true
}

/**
 * 关闭菜单
 */
export function hideContextMenu(): void {
    if (!state.open) return
    state.open = false
    state.items = []
    state.title = ''
}

/**
 * 读取菜单状态：渲染期读取即建立订阅
 * @returns 当前状态
 */
export function readContextMenu(): ContextMenuState {
    return state
}
