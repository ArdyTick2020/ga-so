/**--------------------------------------------
 * @author lyf
 * @since 2026-09-18
 * @description Lucide 图标渲染
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { CSSProperties } from 'react'
import { resolveIcon, toCSSLength } from './logic'
import type { CSSLength } from './logic'

export interface LucideProps {
    /// 字符串图标名
    icon: string
    /// 尺寸：数字按 px，字符串可传 var(--wb-font-size-sm) 之类的表达式
    size?: CSSLength
    className?: string
    style?: CSSProperties
}

/**
 * 渲染一个 Lucide 图标，颜色与描边跟随 currentColor
 * @param props 图标名 / 尺寸 / 类名 / 行内样式
 * @returns Lucide 图标节点
 */
export function LucideTemplete({ icon, size, className, style }: LucideProps) {
    const Cmp = resolveIcon(icon)
    const cssSize = toCSSLength(size)
    return (
        <Cmp
            className={className}
            style={{ width: cssSize, height: cssSize, ...style }}
        />
    )
}
