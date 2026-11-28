/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 设置面板类型契约：目录节点、分区注册、搜索与门面
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { ReactNode } from 'react'
import type { TreeNode } from '@/components/tree'

/// 设置目录节点：沿用树组件的数据结构
export type SettingsCatalogNode = TreeNode

/// 搜索结果节点：target 指向真正的设置项 key
export interface SettingsSearchNode extends TreeNode {
    target?: string
    /// 设置项在内容区的 DOM 标识，选中搜索结果后滚动并聚焦
    itemId?: string
}

/// 外部模块往设置目录里挂的子节点
export interface SettingsCatalogSection {
    /// 父目录节点的 key，空串表示挂到根级
    parent: string
    node: SettingsCatalogNode
    /// 同级排序，缺省排末尾
    order?: number
}

/**
 * 设置弹窗插位：能力包可替换目录区 / 内容区，并登记搜索索引
 */
export namespace SettingsSlotFacade {
    /// 目录区渲染参数
    export interface CatalogFace {
        treeData: SettingsCatalogNode[]
        selectedKey: string
        onSelect: (key: string) => void
    }

    /// 内容区渲染参数
    export interface ContentFace {
        selectedKey: string
    }

    export interface Facade {
        /// 替换默认目录树
        catalog?: Array<(face: CatalogFace) => ReactNode>
        /// 按顺序取第一个非空内容渲染；返回空则显示空态
        content?: Array<(face: ContentFace) => ReactNode | null>
        /// 搜索索引：每项返回一棵可搜索的节点树
        searchIndex?: Array<() => SettingsSearchNode[]>
        /// 外部模块追加的目录分区
        sections?: SettingsCatalogSection[]
    }
}

/// 打开设置面板的选项
export interface SettingsOptions {
    /// 目录数据，缺省为空目录
    treeData?: SettingsCatalogNode[]
    /// 面板关闭后的回调
    onClose?: () => void
}

/// 搜索下拉项：value 为节点 key，label 为带路径的展示文本
export interface SettingsSearchOption {
    value: string
    label: string
}

/// 目录区宽度范围，单位是 14px 的倍数（再乘 --wb-scale）
export const CATALOG_WIDTH_RANGE = {
    default: 13,
    min: 8,
    max: 22
} as const

/// 目录区拖动事件：只依赖 React 鼠标事件里的这两个字段
export interface SettingsResizeEvent {
    preventDefault: () => void
    clientX: number
}

/**
 * 设置面板门面：外部通过它开合弹窗并读写面板状态
 */
export interface SettingsFacade {
    open: (options?: SettingsOptions) => void
    close: () => void
    isOpen: () => boolean
    selectedKey: () => string
    keyword: () => string
    widthRatio: () => number
    treeData: () => SettingsCatalogNode[]
    searchOptions: () => SettingsSearchOption[]
    setKeyword: (value: string) => void
    pickSearch: (value: string) => void
    select: (key: string) => void
    startResize: (event: SettingsResizeEvent) => void
}

/// 设置弹窗视图属性
export interface SettingsDialogProps {
    /// 面板关闭后的额外回调
    onClose?: () => void
}
