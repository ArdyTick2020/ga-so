import { onRef } from '@/utils'
import type { SideActivityBarLogoMenuFacade, SideActivityBarSlotFacade } from './declare'

/// 能力包注册的图标：与 props.slots 合并后一起参与分区排序与容量裁剪
/// 插槽本体留在普通数组里，避免经代理取值时被装箱（字符串装箱后再进响应式容器会破坏 String 品牌检查）
const registeredSlots: SideActivityBarSlotFacade.Slot[] = []

/// 注册表版本号：只当订阅信号用，插槽本体不放进代理
const registryVersion = onRef<{ value: number }>({ value: 0 })

/// 组件挂载前收到的点亮请求：挂载时由组件取走，避免启动恢复时丢失选中态
let pendingActive: { key: string; region: SideActivityBarSlotFacade.Region } | null = null

/**
 * 取走挂载前的点亮请求：组件初始化时调用一次
 * @returns 待点亮的插槽，没有则 null
 */
export function takePendingActive(): { key: string; region: SideActivityBarSlotFacade.Region } | null {
    const pending = pendingActive
    pendingActive = null
    return pending
}

/// onRef 会把原始值装箱，读取时统一还原成原始值
function textOf(value: unknown): string {
    return typeof value === 'string' ? value : String(value)
}

/// 读取可缺省数值：缺省值经代理会变成空哨兵，统一按 undefined 处理
function optionalNumber(value: unknown): number | undefined {
    const num = Number(value)
    return Number.isNaN(num) ? undefined : num
}

/// 读取可缺省文本：缺省值经代理会变成空哨兵，统一按 undefined 处理
function optionalText(value: unknown): string | undefined {
    if (typeof value === 'string') return value
    const text = textOf(value)
    return text === 'undefined' || text === 'null' ? undefined : text
}

/**
 * 还原插槽：注册表里的插槽经代理后原值被装箱，这里统一拆回原始值
 * @param slot 插槽
 * @returns 原始值插槽
 */
function normalizeSlot(slot: SideActivityBarSlotFacade.Slot): SideActivityBarSlotFacade.Slot {
    const title = optionalText(slot.title)
    const order = optionalNumber(slot.order)
    const normalized: SideActivityBarSlotFacade.Slot = {
        key: textOf(slot.key),
        region: textOf(slot.region) === 'bottom' ? 'bottom' : 'top',
        icon: textOf(slot.icon)
    }
    if (title !== undefined) normalized.title = title
    if (order !== undefined) normalized.order = order
    return normalized
}

/**
 * 活动栏门面：能力包经 host.sideActivityBar 挂入 / 摘除图标
 * clear 由组件重写——高亮状态属于组件内部，只有它能清，避免按钮残留选中态
 */
export const sideActivityBarFacade: SideActivityBarSlotFacade.Facade = {
    register(slot: SideActivityBarSlotFacade.Slot): void {
        const rest = registeredSlots.filter(item => textOf(item.key) !== textOf(slot.key))
        registeredSlots.splice(0, registeredSlots.length, ...rest, slot)
        registryVersion.value = Number(registryVersion.value) + 1
    },
    unregister(key: string): void {
        const rest = registeredSlots.filter(item => textOf(item.key) !== key)
        if (rest.length === registeredSlots.length) return
        registeredSlots.splice(0, registeredSlots.length, ...rest)
        registryVersion.value = Number(registryVersion.value) + 1
    },
    slots(): SideActivityBarSlotFacade.Slot[] {
        return registeredSlots.map(normalizeSlot)
    },
    clear: (_region?: SideActivityBarSlotFacade.Region) => { },
    activate(key: string, region: SideActivityBarSlotFacade.Region = 'top'): void {
        pendingActive = { key, region }
    }
}

/**
 * 取某区的插槽，按 order 升序、同值保持声明顺序
 * @param declared 宿主声明的插槽
 * @param region 图标区
 * @returns 排好序的插槽列表
 */
export function regionSlots(
    declared: SideActivityBarSlotFacade.Slot[] | undefined,
    region: SideActivityBarSlotFacade.Region
): SideActivityBarSlotFacade.Slot[] {
    /// 读一次版本号，让 useAutoRef 的依赖收集挂上注册表
    void registryVersion.value

    const all: SideActivityBarSlotFacade.Slot[] = [
        ...(Array.isArray(declared) ? declared : []),
        ...registeredSlots
    ].map(normalizeSlot)
    return all
        .map((slot, index) => ({ slot, index }))
        .filter(entry => entry.slot.region === region)
        .sort((a, b) => (a.slot.order ?? 0) - (b.slot.order ?? 0) || a.index - b.index)
        .map(entry => entry.slot)
}

/**
 * 按组名归类 logo 菜单项：组名只用于分组，渲染时组间加横线
 * 同名组不连续出现时合并到首次出现的位置，保持首次出现的组序
 * @param items 外部传入的菜单项
 * @returns 分组后的菜单数据，空数组表示无菜单
 */
export function groupLogoMenu(
    items: SideActivityBarLogoMenuFacade.Item[] | undefined
): SideActivityBarLogoMenuFacade.Group[] {
    if (!Array.isArray(items)) return []
    const groups: SideActivityBarLogoMenuFacade.Group[] = []
    items.forEach(item => {
        const name = item.group ?? ''
        const exists = groups.find(entry => entry.group === name)
        if (exists) exists.items.push(item)
        else groups.push({ group: name, items: [item] })
    })
    return groups
}

/**
 * 顶部区可用格数：总格数先让给底部设置区（设置区不折叠），余量才归顶部
 * @param declared 宿主声明的插槽
 * @param maxTotal 整条活动栏能容纳的图标格总数
 * @returns 顶部区格数
 */
function topCap(declared: SideActivityBarSlotFacade.Slot[] | undefined, maxTotal: number): number {
    const bottomCount = regionSlots(declared, 'bottom').length
    return Math.max(0, maxTotal - Math.min(bottomCount, maxTotal))
}

/// 顶部区解析结果
export interface TopResolution {
    /// 可见项
    items: SideActivityBarSlotFacade.Slot[]
    /// 是否溢出（溢出时末位换成省略号）
    overflow: boolean
    /// 当前可用格数
    cap: number
    /// 被折叠进省略号的插槽
    hidden: SideActivityBarSlotFacade.Slot[]
}

/**
 * 顶部区可见项：溢出时末位换成省略号，即少显示一项
 * @param declared 宿主声明的插槽
 * @param maxTotal 整条活动栏能容纳的图标格总数
 * @returns 可见项、是否溢出、当前格数、被折叠项
 */
export function resolveTop(
    declared: SideActivityBarSlotFacade.Slot[] | undefined,
    maxTotal: number
): TopResolution {
    const slots = regionSlots(declared, 'top')
    const cap = topCap(declared, maxTotal)
    if (slots.length <= cap) return { items: slots, overflow: false, cap, hidden: [] }
    if (cap <= 0) return { items: [], overflow: false, cap, hidden: [] }
    return {
        items: slots.slice(0, cap - 1),
        overflow: true,
        cap,
        hidden: slots.slice(Math.max(0, cap - 1))
    }
}

/**
 * 底部区可见项：满了直接截断，不出现省略号
 * @param declared 宿主声明的插槽
 * @param maxTotal 整条活动栏能容纳的图标格总数
 * @returns 可见项
 */
export function resolveBottom(
    declared: SideActivityBarSlotFacade.Slot[] | undefined,
    maxTotal: number
): SideActivityBarSlotFacade.Slot[] {
    const slots = regionSlots(declared, 'bottom')
    return slots.length <= maxTotal ? slots : slots.slice(0, Math.max(0, maxTotal))
}

/**
 * 由常驻节点量出容量：只量不随图标增减变化的固件尺寸，避免观察器自激
 * @param bar 活动栏根节点
 * @param logo logo 节点（顶部区起点由它决定）
 * @param group 顶部图标组节点（单格高度 / 区内间距）
 * @returns 容量格数；尺寸尚未就绪返回 null
 */
export function measureCapacity(bar: HTMLElement, logo: HTMLElement, group: HTMLElement): number | null {
    const barStyle = getComputedStyle(bar)
    const barHeight = bar.getBoundingClientRect().height
    const padTop = parseFloat(barStyle.paddingTop) || 0
    const padBottom = parseFloat(barStyle.paddingBottom) || 0
    // 行距含 logo↔顶部区、顶部区↔底部区两段
    const regionGap = parseFloat(barStyle.rowGap) || 0
    const logoHeight = logo.getBoundingClientRect().height
    const groupStyle = getComputedStyle(group)
    const cellHeight = parseFloat(groupStyle.gridAutoRows) || 0
    const itemGap = parseFloat(groupStyle.rowGap) || 0
    if (!barHeight || !cellHeight) return null

    const available = barHeight - padTop - padBottom - logoHeight - regionGap * 2
    return Math.max(0, Math.floor((available + itemGap) / (cellHeight + itemGap)))
}
