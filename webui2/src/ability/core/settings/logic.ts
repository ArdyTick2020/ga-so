/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 设置面板状态：目录数据、搜索索引、宽度拖动与开合门面
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { onRef } from '@/utils'
import { CATALOG_WIDTH_RANGE } from './declare'
import type {
    SettingsCatalogNode,
    SettingsFacade,
    SettingsOptions,
    SettingsSearchNode,
    SettingsSearchOption,
    SettingsSlotFacade
} from './declare'

/// 目录宽度的换算基准：一个比例单位等于 14px（再乘 --wb-scale）
const BASE_SIZE = 14

/// 外部模块注册的设置目录区 / 内容区 / 搜索索引
export const SettingsRegistry: SettingsSlotFacade.Facade = {}

/// 本次打开传入的选项
let options: SettingsOptions = {}

/// 弹窗状态：原始值放进对象容器，改属性即触发已挂载弹窗的订阅
const state = onRef({
    open: false as boolean,
    selectedKey: '' as string,
    keyword: '' as string,
    widthRatio: CATALOG_WIDTH_RANGE.default as number
})

/// 搜索结果：path 为带层级路径的展示文本，target 为真正的设置项 key
interface SearchRecord {
    key: string
    path: string
    target: string
    itemId?: string
}

/**
 * 深拷贝目录节点：追加外部区块前先克隆，避免改到调用方的数据
 * @param node 原始节点
 * @returns 克隆后的节点
 */
function cloneNode(node: SettingsCatalogNode): SettingsCatalogNode {
    return { ...node, children: node.children?.map(cloneNode) }
}

/**
 * 按 key 查找目录节点
 * @param nodes 目录节点列表
 * @param key 目标 key
 * @returns 命中的节点，找不到为 undefined
 */
function findNode(nodes: SettingsCatalogNode[], key: string): SettingsCatalogNode | undefined {
    for (const node of nodes) {
        if (node.key === key) return node
        const hit = node.children ? findNode(node.children, key) : undefined
        if (hit) return hit
    }
    return undefined
}

/**
 * 把外部注册的分区挂到对应父节点下：父级为空串时挂到根级
 * @param nodes 已克隆的目录节点
 */
function appendSections(nodes: SettingsCatalogNode[]): void {
    const sections = [...(SettingsRegistry.sections ?? [])]
        .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
    for (const section of sections) {
        if (!section.parent) {
            nodes.push(cloneNode(section.node))
            continue
        }
        const parent = findNode(nodes, section.parent)
        if (!parent) continue
        parent.children = [...(parent.children ?? []), cloneNode(section.node)]
    }
}

/**
 * 组装实际展示的目录：外部数据 + 注册分区
 * @param nodes 外部传入的目录数据
 * @returns 克隆后的目录数据
 */
export function buildCatalog(nodes: SettingsCatalogNode[]): SettingsCatalogNode[] {
    const cloned = nodes.map(cloneNode)
    appendSections(cloned)
    return cloned
}

/**
 * 取第一个叶子节点 key，打开面板时默认选中
 * @param nodes 目录节点列表
 * @returns 叶子 key，空目录返回空串
 */
function firstLeafKey(nodes: SettingsCatalogNode[]): string {
    for (const node of nodes) {
        if (node.children?.length) {
            const key = firstLeafKey(node.children)
            if (key) return key
            continue
        }
        return node.key
    }
    return ''
}

/**
 * 递归铺平搜索树，保留父级路径作为展示文本
 * @param nodes 搜索节点
 * @param trail 已走过的父级标题
 * @param out 收集结果
 */
function flattenSearch(nodes: SettingsSearchNode[], trail: string[], out: SearchRecord[]): void {
    for (const node of nodes) {
        const path = [...trail, node.label]
        if (node.target) {
            out.push({ key: node.key, path: path.join(' / '), target: node.target, itemId: node.itemId })
        }
        if (node.children?.length) flattenSearch(node.children, path, out)
    }
}

/**
 * 汇总所有模块登记的搜索节点
 * @returns 铺平后的搜索记录
 */
function searchRecords(): SearchRecord[] {
    const records: SearchRecord[] = []
    for (const build of SettingsRegistry.searchIndex ?? []) {
        flattenSearch(build(), [], records)
    }
    return records
}

/**
 * 选中设置项后滚动并聚焦到内容区对应元素
 * @param itemId 设置项的 DOM 标识
 */
function focusSettingItem(itemId: string): void {
    window.setTimeout(() => {
        const element = document.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(itemId)}"]`)
        if (!element) return
        element.scrollIntoView({ block: 'center' })
        element.focus()
    }, 0)
}

/**
 * 读取页面缩放比例：与工作台其他拖动逻辑同源
 * @returns --wb-scale 数值，取不到按 1
 */
function resolveScale(): number {
    const raw = window.getComputedStyle(document.documentElement).getPropertyValue('--wb-scale')
    const value = Number.parseFloat(raw)
    return Number.isFinite(value) && value > 0 ? value : 1
}

/**
 * 设置面板门面
 */
export const settingsFacade: SettingsFacade = {

    /**
     * 打开面板：重置搜索词并默认选中首个叶子
     * @param next 目录数据与关闭回调
     */
    open(next?: SettingsOptions): void {
        options = next ?? {}
        state.keyword = ''
        state.open = true
        state.selectedKey = firstLeafKey(buildCatalog(options.treeData ?? []))
    },

    /**
     * 关闭面板：重复调用不会重复触发送回调
     */
    close(): void {
        if (!Boolean(state.open.valueOf())) return
        state.open = false
        const onClose = options.onClose
        options = {}
        onClose?.()
    },

    /**
     * 读取面板是否打开
     * @returns 是否打开
     */
    isOpen(): boolean {
        return Boolean(state.open.valueOf())
    },

    /**
     * 读取当前选中的设置项
     * @returns 设置项 key
     */
    selectedKey(): string {
        return String(state.selectedKey)
    },

    /**
     * 读取搜索词
     * @returns 搜索词
     */
    keyword(): string {
        return String(state.keyword)
    },

    /**
     * 读取目录区宽度比例
     * @returns 比例值，渲染时乘 14px 与 --wb-scale
     */
    widthRatio(): number {
        return Number(state.widthRatio)
    },

    /**
     * 读取目录数据（已合并注册分区）
     * @returns 目录节点列表
     */
    treeData(): SettingsCatalogNode[] {
        return buildCatalog(options.treeData ?? [])
    },

    /**
     * 读取搜索下拉项：无搜索词时给空数组，不弹下拉
     * @returns 下拉选项
     */
    searchOptions(): SettingsSearchOption[] {
        const keyword = String(state.keyword).trim().toLowerCase()
        if (!keyword) return []
        return searchRecords()
            .filter(record => record.path.toLowerCase().includes(keyword))
            .map(record => ({ value: record.key, label: record.path }))
    },

    /**
     * 更新搜索词：选中项回写的是节点 key，这里忽略，避免覆盖输入框
     * @param value 输入值
     */
    setKeyword(value: string): void {
        if (searchRecords().some(record => record.key === value)) return
        state.keyword = value
    },

    /**
     * 选中搜索结果：跳转到设置项并清空搜索词
     * @param value 节点 key
     */
    pickSearch(value: string): void {
        const record = searchRecords().find(item => item.key === value)
        if (!record) return
        state.selectedKey = record.target
        state.keyword = ''
        if (record.itemId) focusSettingItem(record.itemId)
    },

    /**
     * 选中目录节点
     * @param key 节点 key
     */
    select(key: string): void {
        state.selectedKey = key
    },

    /**
     * 开始拖动目录与内容之间的分隔条
     * @param event 鼠标按下事件
     */
    startResize(event): void {
        event.preventDefault()
        const startX = event.clientX
        const startRatio = Number(state.widthRatio)
        const basePx = BASE_SIZE * resolveScale()

        const onMove = (move: MouseEvent): void => {
            const ratio = startRatio + (move.clientX - startX) / basePx
            state.widthRatio = Math.min(CATALOG_WIDTH_RANGE.max, Math.max(CATALOG_WIDTH_RANGE.min, ratio))
        }
        const onUp = (): void => {
            window.removeEventListener('mousemove', onMove)
            window.removeEventListener('mouseup', onUp)
            document.body.style.cursor = ''
            document.body.style.userSelect = ''
        }

        document.body.style.cursor = 'col-resize'
        document.body.style.userSelect = 'none'
        window.addEventListener('mousemove', onMove)
        window.addEventListener('mouseup', onUp)
    }
}
