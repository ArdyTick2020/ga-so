/**--------------------------------------------
 * @author lyf
 * @since 2026-10-02
 * @description 编辑区主内容框架逻辑：文档开合门面 + 页签溢出 / 滚轮 / 更多菜单 + 分隔条拖动
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useEffect, useLayoutEffect, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react'
import { onRef } from '@/utils'
import { useAutoRef } from '../useAutoRef'
import {
    SIDE_PANEL_RIGHT_WIDTH_RANGE,
    SIDE_PANEL_RIGHT_WIDTH_VAR,
    SIDE_PANEL_WIDTH_RANGE,
    SIDE_PANEL_WIDTH_VAR
} from './declare'
import type { ContentProxyData, ContentSlotFacade } from './declare'

/// 侧边面板宽度基准（像素）：拖动时逐帧改写，写进 .work-bench 的 CSS 变量
let panelBase = SIDE_PANEL_WIDTH_RANGE.default

/// 右侧弹出栏宽度基准（像素）：与左侧同源，拖动时逐帧改写
let rightPanelBase = SIDE_PANEL_RIGHT_WIDTH_RANGE.default

/// 页签区元素引用：模板经 ref 回调写入，逻辑层据此判定溢出与滚轮横滚
const listRef: RefObject<HTMLElement | null> = { current: null }

/// 主内容区状态结构
interface ContentState {
    docs: ContentSlotFacade.Doc[]
    activeKey: string
    visible: boolean
    pushed: boolean
    pushedRight: boolean
    overflow: boolean
    actions: ContentSlotFacade.Action[]
    /** 顶部横幅：AI 改动确认条等，按注册顺序渲染首个 */
    banners: Array<{ key: string; render: () => ReactNode }>
    revision: number
}

/// 主内容区状态：统一放进响应式容器，改属性即触发订阅；revision 用于驱动挂载类副作用重跑
/// 引用返回的装箱代理只用来建响应式，读写一律落到它背后的原始响应式对象上
/// （装箱会把布尔 / 数值包成真值对象，直接读会让 false / 0 判断全部失真）
const state = (onRef<ContentState>({
    docs: [],
    activeKey: '',
    visible: false,
    pushed: false,
    pushedRight: false,
    overflow: false,
    actions: [],
    banners: [],
    revision: 0
}) as unknown as { toJSON(): ContentState }).toJSON()

/**
 * 取宽度变量宿主：优先工作台根，未挂载时退回文档根
 * @returns 承载 CSS 变量的元素
 */
const widthHost = (): HTMLElement => {
    return document.querySelector<HTMLElement>('.work-bench') ?? document.documentElement
}

/// 活动栏+间距基准宽度与主内容区保留最小宽度（未缩放 px）
const ACTIVITY_BAR_BASE = 43
const PANEL_GUTTER_BASE = 24
const MIN_EDITOR_BASE = 240

/**
 * 写入侧边面板宽度：像素基准乘等比缩放，写到 .work-bench 上供面板与内容区让位共用
 * @param base 宽度基准（px）
 */
const writePanelWidth = (base: number): void => {
    widthHost().style.setProperty(SIDE_PANEL_WIDTH_VAR, `calc(${base}px * var(--wb-scale))`)
}

/**
 * 写入右侧弹出栏宽度：同样乘等比缩放，面板宽度与内容区左侧让位同源
 * @param base 宽度基准（px）
 */
const writeRightPanelWidth = (base: number): void => {
    widthHost().style.setProperty(SIDE_PANEL_RIGHT_WIDTH_VAR, `calc(${base}px * var(--wb-scale))`)
}

/**
 * 计算当前视口下可分配给左右侧栏的宽度上限，避免双侧同开或缩窄视口时互相遮挡
 */
const resolveSideBudget = (): number => {
    const scale = resolveScale()
    const viewportW = typeof window === 'undefined' ? 1440 : window.innerWidth
    const barActual = Math.max(40, ACTIVITY_BAR_BASE * scale)
    const minEditorActual = Math.max(240, MIN_EDITOR_BASE * scale)
    const availableActual = Math.max(200, viewportW - barActual - PANEL_GUTTER_BASE - minEditorActual)
    return Math.max(180, Math.floor(availableActual / scale))
}

/**
 * 按当前左右侧栏开关状态与视口宽度钳制实际应用宽度（保留 panelBase 用户偏好）
 */
const syncPanelWidths = (): void => {
    const budget = resolveSideBudget()
    let left = Math.min(SIDE_PANEL_WIDTH_RANGE.max, Math.max(SIDE_PANEL_WIDTH_RANGE.min, panelBase))
    let right = Math.min(SIDE_PANEL_RIGHT_WIDTH_RANGE.max, Math.max(SIDE_PANEL_RIGHT_WIDTH_RANGE.min, rightPanelBase))
    if (state.pushed && state.pushedRight && left + right > budget) {
        const ratio = budget / (left + right)
        left = Math.max(160, Math.floor(left * ratio))
        right = Math.max(180, Math.floor(budget - left))
    } else if (state.pushed && left > budget) {
        left = Math.max(180, Math.floor(budget))
    } else if (state.pushedRight && right > budget) {
        right = Math.max(200, Math.floor(budget))
    }
    writePanelWidth(left)
    writeRightPanelWidth(right)
}

/**
 * 确保右侧弹出栏宽度已写入：仅在变量缺失时补默认值，保留用户拖动后的宽度
 */
export function ensureRightPanelWidth(): void {
    syncPanelWidths()
}

/**
 * 读取当前等比缩放：像素位移换算基准值前要先除掉它
 * @returns 缩放系数
 */
const resolveScale = (): number => {
    const raw = Math.min(window.innerWidth / 1440, window.innerHeight / 900)
    return Math.min(1.25, Math.max(0.8, raw))
}

/**
 * 绑定 window 事件并返回解绑函数
 * @param type 事件名
 * @param handler 处理器
 * @returns 解绑函数
 */
const onWindow = (type: string, handler: (event: Event) => void): (() => void) => {
    window.addEventListener(type, handler)
    return () => window.removeEventListener(type, handler)
}

/**
 * 激活文档：仅对已打开文档生效；切走旧激活页时回调其 onDeactivate，再回调新激活页的 onActivate
 * @param key 待激活文档 key
 */
const activateDoc = (key: string): void => {
    const list = state.docs
    const next = list.find(item => item.key === key)
    if (!next) return
    const prevKey = state.activeKey
    if (prevKey !== key) {
        list.find(item => item.key === prevKey)?.onDeactivate?.()
        state.activeKey = key
    }
    next.onActivate?.()
}

/**
 * 打开文档：同 key 已打开则激活并按需转正；新 key 顶掉已有的预览页签后追加
 * @param doc 待打开文档
 * @param preview 是否以预览态打开（单击），缺省固定打开
 */
const openDoc = (doc: ContentSlotFacade.Doc, preview: boolean): void => {
    const list = state.docs
    const existing = list.find(item => item.key === doc.key)
    if (existing) {
        // 已打开：固定打开负责转正（双击/快捷键/菜单），预览打开不降级已固定的
        if (!preview) existing.preview = false
    } else {
        // 新 key：先顶掉已有的预览页签（VSCode 同位替换），再按传入形态追加
        const previewIndex = list.findIndex(item => item.preview)
        if (previewIndex >= 0) list.splice(previewIndex, 1)
        list.push({ ...doc, preview })
    }
    state.revision += 1
    // 统一走激活：切走旧激活页并触发双方激活 / 失活回调
    activateDoc(doc.key)
}

/**
 * 关闭文档：移除页签；关的是激活页时激活位回落相邻页（右退一位、右端回退左邻）
 * 移除后回调 onClose 供贡献方回收，激活位变更后回调新激活页的 onActivate
 * @param key 待关闭文档 key
 */
const closeDoc = (key: string): void => {
    const index = state.docs.findIndex(item => item.key === key)
    if (index < 0) return
    const [removed] = state.docs.splice(index, 1)
    removed.onClose?.()
    state.revision += 1
    if (state.activeKey !== key) return
    const nextKey = state.docs[Math.min(index, state.docs.length - 1)]?.key ?? ''
    state.activeKey = nextKey
    state.docs.find(item => item.key === nextKey)?.onActivate?.()
}

/**
 * 原地补丁文档：脏位翻转 / 重命名后的 key 与 label 就地改，不断页签顺序；
 * key 不存在时静默跳过（插件竞态下调用方无需预检）
 * @param key 待补丁文档 key
 * @param patch 补丁字段
 */
const updateDoc = (key: string, patch: Partial<ContentSlotFacade.Doc>): void => {
    const doc = state.docs.find(item => item.key === key)
    if (!doc) return
    Object.assign(doc, patch)
    state.revision += 1
}

/**
 * 溢出判定：内容宽超出可视宽才置位；值未变不落写，避免自触发重渲
 */
const syncOverflow = (): void => {
    const el = listRef.current
    if (!el) return
    const next = el.scrollWidth > el.clientWidth
    if (next !== state.overflow) state.overflow = next
}

/**
 * 页签区阴影：还能向左 / 向右滚动时加对应状态类，两侧都顶住则不显示
 * @param el 页签列表
 */
const updateShadows = (el: HTMLElement | null): void => {
    if (!el) return
    const max = el.scrollWidth - el.clientWidth
    el.classList.toggle('editor-tabs__list--canleft', el.scrollLeft > 0)
    el.classList.toggle('editor-tabs__list--canright', max > 0 && el.scrollLeft < max - 1)
}

/**
 * 页签区滚轮横向滚动：把纵向滚动量叠加到横向滚动位置，并刷新滚动阴影
 * @param el 页签列表
 * @param event 原生滚轮事件
 */
const scrollTabs = (el: HTMLElement, event: WheelEvent): void => {
    if (el.scrollWidth > el.clientWidth) {
        const delta = event.deltaY !== 0 ? event.deltaY : event.deltaX
        if (delta !== 0) {
            event.preventDefault()
            el.scrollLeft += delta
        }
    }
    updateShadows(el)
}

/**
 * 拖动分隔条：按住后监听窗口移动，按水平位移实时改写对应侧弹出栏宽度并钳制在区间内
 * 位移先除以当前缩放换算成像素基准；右侧面板向左拖才变宽，故位移取反
 * 写进 .work-bench 的 CSS 变量即同步面板与内容区让位；拖动期间锁定全局光标与文本选择
 * @param e 按下事件
 * @param side 拖动哪一侧的分隔条
 */
const startResize = (e: ReactMouseEvent<HTMLElement>, side: 'left' | 'right'): void => {
    e.preventDefault()
    const isRight = side === 'right'
    const startX = e.clientX
    const startBase = isRight ? rightPanelBase : panelBase
    const range = isRight ? SIDE_PANEL_RIGHT_WIDTH_RANGE : SIDE_PANEL_WIDTH_RANGE
    const scale = resolveScale()
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    const stopMove = onWindow('mousemove', event => {
        const delta = ((event as MouseEvent).clientX - startX) / scale
        const next = startBase + (isRight ? -delta : delta)
        const otherUsed = isRight
            ? (state.pushed ? panelBase : 0)
            : (state.pushedRight ? rightPanelBase : 0)
        const maxAllowed = Math.max(range.min, Math.min(range.max, resolveSideBudget() - otherUsed))
        const width = Math.min(maxAllowed, Math.max(range.min, next))
        if (isRight) rightPanelBase = width
        else panelBase = width
        syncPanelWidths()
    })
    const finish = (): void => {
        stopMove()
        window.removeEventListener('mouseup', finish)
        document.body.style.cursor = prevCursor
        document.body.style.userSelect = prevSelect
    }
    window.addEventListener('mouseup', finish)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
}

/// 文档开合门面：外部经此打开 / 关闭主内容区文档
export const ContentRegistry: ContentSlotFacade.Facade = {
    open(doc, opts) {
        state.visible = true
        openDoc(doc, opts?.preview ?? false)
    },
    close(key) {
        closeDoc(key)
        // 最后一页关掉即整层收起，调用方无需关心可见性
        if (!state.docs.length) state.visible = false
    },
    activate: activateDoc,
    activeKey: () => state.activeKey,
    update: updateDoc,
    setVisible(visible) {
        state.visible = visible
    },
    setPushed(pushed) {
        state.pushed = pushed
        syncPanelWidths()
    },
    setPushedRight(pushed) {
        state.pushedRight = pushed
        syncPanelWidths()
    },
    // 动作插位：同 key 覆盖（便于重复注册时刷新回调），新 key 追加
    registerAction(action) {
        const index = state.actions.findIndex(item => item.key === action.key)
        if (index >= 0) state.actions[index] = action
        else state.actions.push(action)
        state.revision += 1
    },
    unregisterAction(key) {
        const index = state.actions.findIndex(item => item.key === key)
        if (index >= 0) state.actions.splice(index, 1)
        state.revision += 1
    },
    registerBanner(key, render) {
        const index = state.banners.findIndex(item => item.key === key)
        if (index >= 0) state.banners[index] = { key, render }
        else state.banners.push({ key, render })
        state.revision += 1
    },
    unregisterBanner(key) {
        const index = state.banners.findIndex(item => item.key === key)
        if (index >= 0) state.banners.splice(index, 1)
        state.revision += 1
    }
}

/// 视图契约：模板只读这里的函数，所有写操作都回给逻辑层
const proxyData: ContentProxyData = {
    banner: () => state.banners[0]?.render?.() ?? null,
    docs: () => state.docs,
    visible: () => state.visible,
    pushed: () => state.pushed,
    pushedRight: () => state.pushedRight,
    activeKey: () => state.activeKey,
    overflow: () => state.overflow,
    listRef,
    actions: () => state.actions,
    onActionSelect: key => state.actions.find(item => item.key === key)?.onSelect?.(),
    onTabSelect: activateDoc,
    onTabClose: closeDoc,
    onResizeStart: e => startResize(e, 'left'),
    onResizeRightStart: e => startResize(e, 'right')
}

/**
 * 主内容区 Hook：挂载溢出观察、滚轮横滚与窗口缩放重判，返回模板所需的视图契约
 * @returns 视图契约
 */
export function useMainland(): ContentProxyData {
    const revision = useAutoRef(() => state.revision)
    const visible = useAutoRef(() => state.visible)

    // 页签增删不改页签区宽度（flex:1），尺寸观察不触发，改由每次状态更新后重判
    useLayoutEffect(() => {
        syncOverflow()
        updateShadows(listRef.current)
    }, [revision, visible])

    useLayoutEffect(() => {
        // 基准尺寸随视口变化，窗口缩放后重判溢出并钳制左右侧栏宽度
        const onResize = (): void => {
            syncPanelWidths()
            syncOverflow()
            updateShadows(listRef.current)
        }
        syncPanelWidths()
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
    }, [])

    useEffect(() => {
        const el = listRef.current
        if (!el) return
        syncOverflow()
        updateShadows(el)
        // 面板宽度变化（分隔条拖动 / 窗口缩放）时重判溢出
        const observer = new ResizeObserver(() => syncOverflow())
        observer.observe(el)
        const onWheel = (event: WheelEvent): void => scrollTabs(el, event)
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => {
            observer.disconnect()
            el.removeEventListener('wheel', onWheel)
        }
    }, [revision, visible])

    return proxyData
}
