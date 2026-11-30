/**--------------------------------------------
 * @author lyf
 * @since 2026-11-15
 * @description 底部弹出层契约：顶部视图切换 + 可选左右分栏
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from 'react'

/// 底部弹出层注册表
export namespace FooterSlotFacade {

    /**
     * 视图：底部弹层顶部的一个标签页
     * - {@link left} 不给 → 单区，右区铺满整块（终端这类）
     * - {@link left} 给了 → 左区 + 拖动条 + 右区，左右互补分配宽度
     * - {@link right} 永远存在，是主区
     * - {@link closable} 是否可关闭，缺省可关
     * - {@link dirty} 未保存 / 未读标记
     * - {@link onActivate} 激活时触发
     * - {@link onDeactivate} 失去激活时触发
     * - {@link onClose} 关闭时触发
     */
    export interface View {
        key: string
        label: string
        icon?: string
        left?: () => ReactNode
        right: () => ReactNode
        closable?: boolean
        dirty?: boolean
        onActivate?: () => void
        onDeactivate?: () => void
        onClose?: () => void
    }

    /**
     * 门面：底部弹出层对外唯一入口
     *
     * - {@link open} 打开视图：同 key 覆盖、新 key 追加，并自动显示弹层
     * - {@link close} 关闭视图：关掉最后一页自动收起弹层
     * - {@link activate} 切换激活视图
     * - {@link update} 局部更新视图（如改 label / dirty）
     * - {@link setVisible} 显示 / 收起弹层（Esc、命令式收起用）
     * - {@link setHeight} 设置弹层高度（像素基准，自动夹取区间）
     */
    export interface Facade {
        open?: (view: View) => void
        close?: (key: string) => void
        activate?: (key: string) => void
        update?: (key: string, patch: Partial<View>) => void
        setVisible?: (visible: boolean) => void
        setHeight?: (base: number) => void
    }
}

/// 左区宽度比例变量：写在弹层根节点上，按视图切换重设
export const FOOT_SPLIT_VAR = '--wb-foot-split'
/// 弹层高度变量：以像素基准乘 --wb-scale 后写入
export const FOOT_HEIGHT_VAR = '--wb-foot-height'
/// 推挤量变量：写在 .work-bench 上，主内容区按它让出底部空间（像素）
export const FOOT_PUSH_VAR = '--wb-foot-push'
/// 左区比例区间：两侧都保最小宽度，任一侧都顶不住格
export const FOOT_SPLIT_RANGE = { default: 0.3, min: 0.2, max: 0.8 }
/// 弹层高度区间（像素基准，对应原来的 22 / 8 / 60 倍率 × 15px）
export const FOOT_HEIGHT_RANGE = { default: 257, min: 140, max: 900 }
/// 推挤上限：弹层最多把主内容区压到工作台高度的这个比例，超出部分改为覆盖
export const FOOT_PUSH_MAX_RATIO = 0.5

/**
 * 视图契约：模板只读这里的函数，所有写操作都回给逻辑层
 */
export interface FooterProxyData {
    views: () => FooterSlotFacade.View[]
    visible: () => boolean
    activeKey: () => string
    overflow: () => boolean
    listRef: RefObject<HTMLElement | null>
    bodyRef: RefObject<HTMLElement | null>
    rootRef: RefObject<HTMLElement | null>
    onTabSelect: (key: string) => void
    onTabClose: (key: string) => void
    onSplitStart: (e: ReactMouseEvent<HTMLElement>) => void
    onSplitReset: () => void
    onHeightStart: (e: ReactMouseEvent<HTMLElement>) => void
}
