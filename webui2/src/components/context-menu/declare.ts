/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 右键菜单契约：菜单项、显示入参与宿主组件属性
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { MouseEvent as ReactMouseEvent } from 'react'

/**
 * 一条菜单项
 * - {@link key} 唯一标识
 * - {@link label} 文案
 * - {@link icon} 图标名，取自 Lucide 映射
 * - {@link shortcut} 右侧快捷键提示，仅展示
 * - {@link danger} 危险操作：红色文字
 * - {@link disabled} 禁用
 * - {@link divider} 作为分隔线渲染
 * - {@link onSelect} 点击回调；宿主会先关闭菜单
 */
export interface ContextMenuItem {
    key: string
    label?: string
    icon?: string
    shortcut?: string
    danger?: boolean
    disabled?: boolean
    divider?: boolean
    onSelect?: () => void
}

/// 菜单显示状态
export interface ContextMenuState {
    open: boolean
    x: number
    y: number
    items: ContextMenuItem[]
    title?: string
}

/// 宿主组件属性
export interface ContextMenuHostProps {
    /// 菜单层级，默认 1200：高于面板与浮层，低于 antd 模态
    zIndex?: number
}

/// 触发方式：原生鼠标事件或坐标
export type MenuAnchor = ReactMouseEvent<HTMLElement> | { clientX: number; clientY: number }
