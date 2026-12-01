/**--------------------------------------------
 * @author lyf
 * @since 2026-10-02
 * @description 编辑区主内容框架契约：文档 / 标签栏动作 / 门面 / 视图素材与宽度常量
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from 'react'

export namespace ContentSlotFacade {

    /**
     * 编辑器文档：主内容区一条打开中的页签
     * - {@link key} 文档标识（同一框架内唯一，取文件路径）
     * - {@link label} 页签文字
     * - {@link icon} 页签图标名，缺省走默认文档图标
     * - {@link closable} 是否可关闭，缺省可关
     * - {@link dirty} 是否有未保存改动
     * - {@link preview} 是否预览态（VSCode 范式：单击开预览，再开新文件时顶掉；双击/编辑转正）
     * - {@link render} 正文工厂：渲染「当前激活文档」时调用，返回该文档的视图节点；缺省则帧内留空
     * - {@link onActivate} 被激活时回调（开页 / 切页），供贡献方同步自身状态
     * - {@link onDeactivate} 被切走后回调，供贡献方撤销激活态
     * - {@link onClose} 被关闭时回调，供贡献方回收自身状态
     */
    export interface Doc {
        key: string
        label: string
        icon?: string
        closable?: boolean
        dirty?: boolean
        preview?: boolean
        render?: () => ReactNode
        onActivate?: () => void
        onDeactivate?: () => void
        onClose?: () => void
    }

    /**
     * 标签栏动作：挂在页签区右侧的全局插位
     * 谁想在标签栏放一个按钮，就自己注册一条；点击事件由注册方持有，主内容区只负责渲染与转发
     * - {@link key} 动作标识（同一框架内唯一）
     * - {@link label} 悬浮提示文案
     * - {@link icon} 图标名
     * - {@link onSelect} 点击回调，由注册方提供
     */
    export interface Action {
        key: string
        label: string
        icon?: string
        onSelect: () => void
    }

    /** 规格：当前打开文档清单
     * - {@link docs} 打开文档清单
     * - {@link docs[0]} 当前激活文档
     */
    export interface Spec {
        docs: Doc[]
    }

    /**
     * 门面：文档开合与内容区让位入口
     * - {@link open} 打开并激活文档；已打开则仅激活（附带转正）；新 key 顶掉已有的预览页签
     * - {@link close} 关闭文档；关的是激活页时回落相邻页
     * - {@link activate} 激活已打开文档
     * - {@link update} 原地补丁已打开文档（脏位 / 改名后的 key 与 label），找不到静默跳过
     * - {@link setVisible} 内容区是否已启用：open 自动置真，关闭最后一页自动置假，一般不手工调用
     * - {@link setPushed} 与侧边弹出栏同步：左侧展开时内容区右移让位，收起时占满整块
     * - {@link setPushedRight} 右侧弹出栏展开时内容区左移让位，可与左侧同时生效
     * - {@link registerAction} 注册标签栏动作，同 key 覆盖
     * - {@link unregisterAction} 摘除标签栏动作
     * - {@link registerBanner} 注册内容区顶部横幅（AI 改动确认条），同 key 覆盖
     * - {@link unregisterBanner} 摘除顶部横幅
     *
     * 这是主内容区的全局插槽：任何模块都可直接 import 本门面，用 open 自带内容与回调挂入页签，
     * 无需经过侧边栏，也无需宿主转发
     */
    export interface Facade {
        open?: (doc: Doc, opts?: { preview?: boolean }) => void
        close?: (key: string) => void
        activate?: (key: string) => void
        activeKey?: () => string
        update?: (key: string, patch: Partial<Doc>) => void
        setVisible?: (visible: boolean) => void
        setPushed?: (pushed: boolean) => void
        setPushedRight?: (pushed: boolean) => void
        registerAction?: (action: Action) => void
        unregisterAction?: (key: string) => void
        registerBanner?: (key: string, render: () => ReactNode) => void
        unregisterBanner?: (key: string) => void
    }
}

/**
 * 侧边弹出栏宽度额度：像素基准，拖动分隔条时按实时缩放换算位移并钳制在区间内
 * - {@link default} 默认宽度（px）
 * - {@link min} 最小宽度（px）
 * - {@link max} 最大宽度（px）
 */
export const SIDE_PANEL_WIDTH_RANGE = {
    default: 279,
    min: 200,
    max: 440
}

/// 侧边面板宽度 CSS 变量名：写在 .work-bench 上，弹出栏面板宽度与内容区右移量同源，拖动分隔条即同步改两者
export const SIDE_PANEL_WIDTH_VAR = '--wb-panel-width'

/**
 * 右侧弹出栏宽度额度：与左侧同样按像素基准钳制，聊天面板需要更宽的可读区
 * - {@link default} 默认宽度（px）
 * - {@link min} 最小宽度（px）
 * - {@link max} 最大宽度（px）
 */
export const SIDE_PANEL_RIGHT_WIDTH_RANGE = {
    default: 420,
    min: 280,
    max: 640
}

/// 右侧面板宽度 CSS 变量名：与左侧同源写法，面板宽度与内容区左移量共用
export const SIDE_PANEL_RIGHT_WIDTH_VAR = '--wb-right-panel-width'

/// 弹出栏面板与内容区之间的缝隙（像素）：两面板边框不相贴，中间留一道可拖动的小缝
export const SIDE_PANEL_GAP = 4

/**
 * 主内容区视图契约（含顶部标签栏）
 * - {@link visible} 内容区是否已启用；内容区常驻显示，无页签时展示欢迎空态
 * - {@link pushed} 是否因左侧弹出栏展开而右移让位
 * - {@link pushedRight} 是否因右侧弹出栏展开而左移让位
 * - {@link activeKey} 当前激活文档 key（模板按文档清单回落首个）
 * - {@link overflow} 页签区是否溢出：为真才渲染「更多」触发器
 * - {@link banner} 内容区顶部横幅：有注册时渲染在页签栏之上
 * - {@link listRef} 页签区元素引用：逻辑层借此读 scrollWidth/clientWidth 判定溢出
 * - {@link actions} 标签栏动作插位：注册方挂上的动作清单
 * - {@link onActionSelect} 动作点击：转发给注册方自带的回调
 * - {@link onTabSelect} 页签点击：切换激活
 * - {@link onTabClose} 关闭位点击：关闭该文档
 * - {@link onResizeStart} 左侧分隔条按下：开始左右拖动调整左侧弹出栏宽度
 * - {@link onResizeRightStart} 右侧分隔条按下：开始左右拖动调整右侧弹出栏宽度
 */
export interface ContentProxyData {
    banner: () => ReactNode | null
    docs: () => ContentSlotFacade.Doc[]
    visible: () => boolean
    pushed: () => boolean
    pushedRight: () => boolean
    activeKey: () => string
    overflow: () => boolean
    listRef: RefObject<HTMLElement | null>
    actions: () => ContentSlotFacade.Action[]
    onActionSelect: (key: string) => void
    onTabSelect: (key: string) => void
    onTabClose: (key: string) => void
    onResizeStart: (e: ReactMouseEvent<HTMLElement>) => void
    onResizeRightStart: (e: ReactMouseEvent<HTMLElement>) => void
}

/**
 * 主内容区渲染工厂：由装配层注入，把渲染素材渲染成 React 节点
 * @param proxyData 主内容区视图契约
 * @returns 主内容区节点
 */
export type ContentRenderFactory = (proxyData: ContentProxyData) => ReactNode
