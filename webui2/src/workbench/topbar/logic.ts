import { onRef } from '@/utils'
import type { TopbarProxyData, TopbarSlotFacade } from './declare'

/// 启动项菜单：文案与 key 一一对应，选中后按钮显示 label
export interface StartupItem {
    key: string
    label: string
}

export const STARTUP_ITEMS: StartupItem[] = [
    { key: 'app-entry', label: 'ApplicationEntry' },
    { key: 'app-main', label: 'ApplicationMain' }
]
export const DEFAULT_STARTUP = STARTUP_ITEMS[0].label ?? ''

/// 顶部栏本地响应式状态：对象容器承载原始值，交给 useAutoRef 订阅
export type TopbarState = {
    startupKey: string
    startupOpen: boolean
}

/// 每帧快照：插槽序列 + 启动项状态
export interface TopbarSnapshot {
    slots: TopbarSlotFacade.Slot[]
    startupKey: string
    startupOpen: boolean
}

/// 内置插槽位置表：只给位置，渲染由模板按 key 兜底；内部装配细节，不进门面
const BUILTIN_SLOTS: TopbarSlotFacade.Slot[] = [
    { key: 'git', order: 10 },
    { key: 'startup', order: 20 },
    { key: 'status', order: 290 }
]

/// 弹性占位槽：把左区推左、右区推右；中区项（101–199）落在两者之间
const SPACER_SLOTS: TopbarSlotFacade.Slot[] = [
    { key: 'spacer-left', order: 100, spacer: true },
    { key: 'spacer-right', order: 200, spacer: true }
]

/// 能力包注册的插槽：与 props.slots 合并后一起参与同 key 覆盖与排序
const registeredSlots: TopbarSlotFacade.Slot[] = []

/// 注册表版本号：只当订阅信号用，插槽本体留在普通数组里，避免取值时被包装
const registryVersion = onRef<{ value: number }>({ value: 0 })

/**
 * 顶部栏插槽注册表：能力包经 host.topbar 挂入 / 摘除插槽，同 key 覆盖
 */
export const TopbarRegistry: TopbarSlotFacade.Facade = {
    register(slot: TopbarSlotFacade.Slot): void {
        const rest = registeredSlots.filter(item => item.key !== slot.key)
        registeredSlots.splice(0, registeredSlots.length, ...rest, slot)
        registryVersion.value = Number(registryVersion.value) + 1
    },
    unregister(key: string): void {
        const index = registeredSlots.findIndex(item => item.key === key)
        if (index >= 0) {
            registeredSlots.splice(index, 1)
            registryVersion.value = Number(registryVersion.value) + 1
        }
    },
    slots(): TopbarSlotFacade.Slot[] {
        return [...registeredSlots]
    }
}

/**
 * 合并插槽序列：内置位置 + 外部插槽 + 两个弹性占位槽，按 order 升序排
 *
 * 同 key 覆盖——外部只给 key 时沿用内置的 order，给了 order 则以外部为准；
 * 排序用带下标的稳定比较，同 order 时按“内置在前、外部按数组顺序在后”。
 * @param declared 外部声明插槽
 * @returns 可直接渲染的插槽序列
 */
export function resolveSlots(declared?: TopbarSlotFacade.Slot[]): TopbarSlotFacade.Slot[] {
    /// 读一次版本号，让 useAutoRef 的依赖收集挂上注册表
    void registryVersion.value

    const incoming: TopbarSlotFacade.Slot[] = [
        ...(Array.isArray(declared) ? declared : []),
        ...registeredSlots
    ]
    const overrides = new Map<string, TopbarSlotFacade.Slot>(
        incoming.map(slot => [slot.key, slot] as const)
    )
    const builtinKeys = new Set(BUILTIN_SLOTS.map(slot => slot.key))

    const merged: TopbarSlotFacade.Slot[] = BUILTIN_SLOTS.map(base => {
        const patch = overrides.get(base.key)
        return patch ? { ...base, ...patch, key: base.key, order: patch.order ?? base.order } : base
    })
    merged.push(...incoming.filter(slot => !builtinKeys.has(slot.key)))
    merged.push(...SPACER_SLOTS)

    return merged
        .map((slot, index) => ({ slot, index }))
        .sort((a, b) => (a.slot.order ?? 0) - (b.slot.order ?? 0) || a.index - b.index)
        .map(entry => entry.slot)
}

/**
 * 视图契约组装：把启动项状态与触发行为打包成模板要的 proxyData
 *
 * Git / 状态卡片本轮不移植，对应开关保持空实现，按钮外观与 hover 提示保留；
 * 箭头旋转不在 JS 里改样式，只由 --open 态经 CSS 承担。
 * @param state 响应式状态容器
 * @param snapshot 当前渲染快照
 * @returns 给 TopbarTemplete 的视图契约
 */
export function createProxyData(state: TopbarState, snapshot: TopbarSnapshot): TopbarProxyData {
    return {
        slots: () => snapshot.slots,
        gitCls: () => 'top-bar__git',
        startupCls: () => snapshot.startupOpen
            ? 'top-bar__startup-select top-bar__startup-select--open'
            : 'top-bar__startup-select',
        startupLabel: () => snapshot.startupKey,
        toggleGitCard: () => { },
        toggleStatusCard: () => { },
        setStartupOpen: (open: boolean) => {
            state.startupOpen = open
        },
        selectStartup: (key: string) => {
            const picked = STARTUP_ITEMS.find(item => item.key === key)
            state.startupKey = picked?.label ?? DEFAULT_STARTUP
            state.startupOpen = false
        }
    }
}
