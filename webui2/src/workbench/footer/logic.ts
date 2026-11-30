/**--------------------------------------------
 * @author lyf
 * @since 2026-11-15
 * @description 底部弹出层逻辑：视图注册、高度 / 分栏拖动、推挤量同步
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useEffect, useLayoutEffect, type MouseEvent as ReactMouseEvent, type RefObject } from 'react'
import { onRef } from '@/utils'
import { useAutoRef } from '../useAutoRef'
import {
    FOOT_HEIGHT_RANGE,
    FOOT_HEIGHT_VAR,
    FOOT_PUSH_MAX_RATIO,
    FOOT_PUSH_VAR,
    FOOT_SPLIT_RANGE,
    FOOT_SPLIT_VAR
} from './declare'
import type { FooterProxyData, FooterSlotFacade } from './declare'

/// 各视图左区比例：视图各自记一份，切走再切回不丢
const splitRatios: Record<string, number> = {}
/// 当前高度基准（像素）：门面在组件挂载前调用也能记住
let heightBase = FOOT_HEIGHT_RANGE.default

/// 弹层根节点 / 正文 / 页签列表：模板经 ref 回调写入
const rootRef: RefObject<HTMLElement | null> = { current: null }
const bodyRef: RefObject<HTMLElement | null> = { current: null }
const listRef: RefObject<HTMLElement | null> = { current: null }

/// 弹层状态结构
interface FooterState {
    views: FooterSlotFacade.View[]
    visible: boolean
    activeKey: string
    overflow: boolean
    revision: number
}

/// 弹层状态：统一放进响应式容器，改属性即触发订阅
/// 引用返回的装箱代理只用来建响应式，读写一律落到它背后的原始响应式对象上
/// （装箱会把布尔 / 数值包成真值对象，直接读会让 false / 0 判断全部失真）
const state = (onRef<FooterState>({
    views: [],
    visible: false,
    activeKey: '',
    overflow: false,
    revision: 0
}) as unknown as { toJSON(): FooterState }).toJSON()

/**
 * 高度基准转 CSS 值：像素基准乘等比缩放
 * @param base 高度基准（px）
 * @returns CSS 高度表达式
 */
const heightValue = (base: number): string => `calc(${base}px * var(--wb-scale))`

/**
 * 写入左区比例：只改 CSS 变量，不触发重渲，拖动时每帧都安全
 * @param ratio 左区比例
 */
const writeSplit = (ratio: number): void => {
    rootRef.current?.style.setProperty(FOOT_SPLIT_VAR, String(ratio))
}

/**
 * 写入弹层高度
 * @param base 高度基准（px）
 */
const writeHeight = (base: number): void => {
    rootRef.current?.style.setProperty(FOOT_HEIGHT_VAR, heightValue(base))
}

/**
 * 同步推挤量：主内容区按弹层实际高度让出底部空间，但最多让到工作台高度的一半，
 * 超出上限后不再继续压缩，转为覆盖在上面
 */
const syncPush = (): void => {
    const root = rootRef.current
    const host = root?.parentElement
    if (!root || !host) return
    const height = state.visible ? root.getBoundingClientRect().height : 0
    const cap = host.clientHeight * FOOT_PUSH_MAX_RATIO
    host.style.setProperty(FOOT_PUSH_VAR, `${Math.round(Math.min(height, cap))}px`)
}

/**
 * 重放根节点上的高度 / 分栏变量：弹层重新渲染后内联样式会丢，挂载与更新时补回
 */
const syncRootVars = (): void => {
    writeHeight(heightBase)
    writeSplit(splitRatios[state.activeKey] ?? FOOT_SPLIT_RANGE.default)
}

/**
 * 落记忆：松手 / 双击复位时把比例存进当前视图，切走再切回可还原
 * @param key 视图标识
 * @param ratio 左区比例
 */
const commitSplit = (key: string, ratio: number): void => {
    if (key) splitRatios[key] = ratio
    writeSplit(ratio)
}

/**
 * 切换激活视图：旧视图 onDeactivate → 换 key → 新视图 onActivate
 * 同时恢复该视图上次的左区比例
 * @param key 视图标识
 */
const activateView = (key: string): void => {
    if (key === state.activeKey) return
    state.views.find(item => item.key === state.activeKey)?.onDeactivate?.()
    state.activeKey = key
    state.revision += 1
    writeSplit(splitRatios[key] ?? FOOT_SPLIT_RANGE.default)
    state.views.find(item => item.key === key)?.onActivate?.()
}

/**
 * 关闭视图：关掉最后一页自动收起弹层，关掉当前页回落到相邻页
 * @param key 视图标识
 */
const closeView = (key: string): void => {
    const index = state.views.findIndex(item => item.key === key)
    if (index < 0) return
    const wasActive = state.activeKey === key
    state.views[index].onClose?.()
    state.views.splice(index, 1)
    state.revision += 1
    if (!state.views.length) {
        state.activeKey = ''
        state.visible = false
        syncPush()
        return
    }
    if (wasActive) {
        state.activeKey = ''
        activateView(state.views[Math.min(index, state.views.length - 1)].key)
        return
    }
    syncPush()
}

/**
 * 打开视图：同 key 覆盖、新 key 追加，并自动显示弹层
 * @param view 视图
 */
const openView = (view: FooterSlotFacade.View): void => {
    const index = state.views.findIndex(item => item.key === view.key)
    if (index < 0) state.views.push(view)
    else state.views[index] = view
    state.visible = true
    state.revision += 1
    activateView(view.key)
}

/**
 * 局部更新视图
 * @param key 视图标识
 * @param patch 局部字段
 */
const updateView = (key: string, patch: Partial<FooterSlotFacade.View>): void => {
    const target = state.views.find(item => item.key === key)
    if (!target) return
    Object.assign(target, patch)
    state.revision += 1
}

/**
 * 显示 / 收起弹层
 * @param visible 是否显示
 */
const setVisible = (visible: boolean): void => {
    state.visible = visible
    state.revision += 1
    syncPush()
}

/**
 * 设置弹层高度：自动夹取区间
 * @param base 高度基准（px）
 */
const setHeight = (base: number): void => {
    heightBase = Math.min(FOOT_HEIGHT_RANGE.max, Math.max(FOOT_HEIGHT_RANGE.min, base))
    writeHeight(heightBase)
    syncPush()
}

/// 底部弹出层门面：任何模块 import 后即可把自己的视图挂进来
export const footerFacade: FooterSlotFacade.Facade = {
    open: openView,
    close: closeView,
    activate: activateView,
    update: updateView,
    setVisible,
    setHeight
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
 * 拖动结束还原全局光标 / 文本选择
 */
const resetBodyCursor = (): void => {
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
}

/**
 * 左右分栏拖动：按内容区实际宽度换算比例，两侧都夹在区间内，不允许顶格
 * @param e 按下事件
 */
const startSplitDrag = (e: ReactMouseEvent<HTMLElement>): void => {
    const root = rootRef.current
    const body = bodyRef.current
    if (!root || !body) return
    e.preventDefault()
    const rect = body.getBoundingClientRect()
    if (!rect.width) return
    const key = state.activeKey
    const clampRatio = (value: number) => Math.min(FOOT_SPLIT_RANGE.max, Math.max(FOOT_SPLIT_RANGE.min, value))
    const stopMove = onWindow('mousemove', event => {
        const ratio = clampRatio(((event as MouseEvent).clientX - rect.left) / rect.width)
        splitRatios[key] = ratio
        writeSplit(ratio)
    })
    const stopUp = onWindow('mouseup', () => {
        stopMove()
        stopUp()
        commitSplit(key, splitRatios[key] ?? FOOT_SPLIT_RANGE.default)
        resetBodyCursor()
    })
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
}

/**
 * 弹层高度拖动：向上拖变高，像素位移除以当前缩放后换算成基准值
 * 每帧同时刷新推挤量，主内容区随拖动实时让位
 * @param e 按下事件
 */
const startHeightDrag = (e: ReactMouseEvent<HTMLElement>): void => {
    const root = rootRef.current
    if (!root) return
    e.preventDefault()
    const scale = resolveScale()
    const startY = e.clientY
    const startBase = root.getBoundingClientRect().height / scale
    const stopMove = onWindow('mousemove', event => {
        const next = startBase + (startY - (event as MouseEvent).clientY) / scale
        heightBase = Math.min(FOOT_HEIGHT_RANGE.max, Math.max(FOOT_HEIGHT_RANGE.min, next))
        writeHeight(heightBase)
        syncPush()
    })
    const stopUp = onWindow('mouseup', () => {
        stopMove()
        stopUp()
        resetBodyCursor()
    })
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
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
    el.classList.toggle('foot-popup__list--canleft', el.scrollLeft > 0)
    el.classList.toggle('foot-popup__list--canright', max > 0 && el.scrollLeft < max - 1)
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
 * 底部弹出层 Hook：挂载测量、事件绑定，返回模板所需的视图契约
 * @returns 视图契约
 */
export function useFooter(): FooterProxyData {
    const revision = useAutoRef(() => state.revision)

    useLayoutEffect(() => {
        syncRootVars()
        syncOverflow()
        syncPush()
        updateShadows(listRef.current)
        // 基准尺寸随视口变化，窗口缩放后重算推挤上限
        const onResize = (): void => {
            syncOverflow()
            syncPush()
        }
        window.addEventListener('resize', onResize)
        return () => {
            window.removeEventListener('resize', onResize)
            rootRef.current?.parentElement?.style.removeProperty(FOOT_PUSH_VAR)
        }
    }, [])

    useEffect(() => {
        const el = listRef.current
        syncRootVars()
        syncOverflow()
        syncPush()
        updateShadows(el)
        if (!el) return
        // 视图增删不改页签区宽度，尺寸观察负责溢出重判
        const observer = new ResizeObserver(() => syncOverflow())
        observer.observe(el)
        const onWheel = (event: WheelEvent): void => scrollTabs(el, event)
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => {
            observer.disconnect()
            el.removeEventListener('wheel', onWheel)
        }
    }, [revision])

    return {
        views: () => state.views,
        visible: () => state.visible,
        activeKey: () => state.activeKey,
        overflow: () => state.overflow,
        listRef,
        bodyRef,
        rootRef,
        onTabSelect: activateView,
        onTabClose: closeView,
        onSplitStart: startSplitDrag,
        onSplitReset: () => commitSplit(state.activeKey, FOOT_SPLIT_RANGE.default),
        onHeightStart: startHeightDrag
    }
}
