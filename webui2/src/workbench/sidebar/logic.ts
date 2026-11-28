import type { ReactNode, WheelEvent } from 'react'
import { onRef } from '@/utils'
import type {
    SidebarPanelData,
    SidebarProxyData,
    SidebarRenderFactory,
    SidebarSlotFacade
} from './declare'

/// 全部停靠位
const DOCKS: SidebarSlotFacade.Dock[] = ['left', 'right', 'bottom']

/// 分区 → 注册项：顶部区与底部区分开维护，互不干扰
const panels: Record<SidebarSlotFacade.Region, Map<string, SidebarSlotFacade.Slot>> = {
    top: new Map(),
    bottom: new Map()
}

/// 停靠位状态：原始值统一放进对象容器，改属性即触发订阅
const state = onRef({
    openLeft: '' as string,
    openRight: '' as string,
    openBottom: '' as string,
    activeLeft: '' as string,
    activeRight: '' as string,
    activeBottom: '' as string,
    /// 注册表版本：登记 / 摘除时自增，驱动已打开面板刷新
    version: 0 as number
})

/// 分区可用的停靠位：顶部区左右互斥，底部区只有一个位置
const GROUPS: Record<SidebarSlotFacade.Region, SidebarSlotFacade.Dock[]> = {
    top: ['left', 'right'],
    bottom: ['bottom']
}

/// 停靠位状态快照：每次渲染取一份，读取即建立响应依赖
export interface SidebarSnapshot {
    open: Record<SidebarSlotFacade.Dock, string>
    active: Record<SidebarSlotFacade.Dock, string>
    version: number
}

/// onRef 会把原始值装箱，读取时统一还原成原始字符串
function textOf(value: unknown): string {
    return typeof value === 'string' ? value : String(value)
}

/**
 * 解析停靠位所属分区
 * @param dock 停靠位
 * @returns 分区
 */
function regionOf(dock: SidebarSlotFacade.Dock): SidebarSlotFacade.Region {
    return dock === 'bottom' ? 'bottom' : 'top'
}

/**
 * 解析注册项的停靠位：底部弹窗无左右之分，侧边弹出缺省停靠左侧
 * @param slot 注册项
 * @returns 停靠位
 */
function dockOf(slot: SidebarSlotFacade.Slot): SidebarSlotFacade.Dock {
    if (slot.region === 'bottom') return 'bottom'
    return slot.side === 'right' ? 'right' : 'left'
}

/**
 * 读取停靠位当前面板 key（读属性即建立响应依赖）
 * @param dock 停靠位
 * @returns 面板 key，未开为空串
 */
function readOpen(dock: SidebarSlotFacade.Dock): string {
    if (dock === 'left') return textOf(state.openLeft)
    if (dock === 'right') return textOf(state.openRight)
    return textOf(state.openBottom)
}

/**
 * 写入停靠位当前面板 key
 * @param dock 停靠位
 * @param key 面板 key
 */
function writeOpen(dock: SidebarSlotFacade.Dock, key: string): void {
    if (dock === 'left') state.openLeft = key
    else if (dock === 'right') state.openRight = key
    else state.openBottom = key
}

/**
 * 读取停靠位激活视图 key
 * @param dock 停靠位
 * @returns 激活视图 key，空串表示沿用首个视图
 */
function readActive(dock: SidebarSlotFacade.Dock): string {
    if (dock === 'left') return textOf(state.activeLeft)
    if (dock === 'right') return textOf(state.activeRight)
    return textOf(state.activeBottom)
}

/**
 * 写入停靠位激活视图 key
 * @param dock 停靠位
 * @param key 视图 key
 */
function writeActive(dock: SidebarSlotFacade.Dock, key: string): void {
    if (dock === 'left') state.activeLeft = key
    else if (dock === 'right') state.activeRight = key
    else state.activeBottom = key
}

/**
 * 清空停靠位：面板 key 与激活视图一并复位
 * @param dock 停靠位
 */
function clearDock(dock: SidebarSlotFacade.Dock): void {
    writeOpen(dock, '')
    writeActive(dock, '')
}

/**
 * 注册表版本自增：登记 / 摘除后通知已订阅的渲染刷新
 */
function bumpVersion(): void {
    state.version = Number(state.version) + 1
}

export const SidebarRegistry: SidebarSlotFacade.Facade = {

    /**
     * 登记面板：同一分区内 key 唯一
     * @param slot 面板描述
     */
    register(slot: SidebarSlotFacade.Slot): void {
        panels[slot.region].set(slot.key, slot)
        bumpVersion()
    },

    /**
     * 摘除面板：若正挂在停靠位上则一并关闭
     * @param region 所属分区
     * @param key 面板 key
     */
    unregister(region: SidebarSlotFacade.Region, key: string): void {
        panels[region].delete(key)
        for (const dock of GROUPS[region]) {
            if (readOpen(dock) === key) clearDock(dock)
        }
        bumpVersion()
    },

    /**
     * 打开面板：顶部区的左右停靠位互不影响，可同时存在（如左侧目录 + 右侧 AI）
     * @param key 面板 key
     * @param region 所属分区
     */
    open(key: string, region: SidebarSlotFacade.Region = 'top'): void {
        const slot = panels[region].get(key)
        if (!slot) return
        const dock = dockOf(slot)
        if (readOpen(dock) !== key) writeActive(dock, '')
        writeOpen(dock, key)
    },

    /**
     * 开合切换：目标停靠位已是该面板则关闭，否则打开
     * @param key 面板 key
     * @param region 所属分区
     */
    toggle(key: string, region: SidebarSlotFacade.Region = 'top'): void {
        const slot = panels[region].get(key)
        if (!slot) return
        const dock = dockOf(slot)
        if (readOpen(dock) === key) {
            clearDock(dock)
            return
        }
        SidebarRegistry.open(key, region)
    },

    /**
     * 关闭面板
     * @param key 面板 key，缺省表示关闭本分区全部
     * @param region 所属分区，缺省表示所有分区
     */
    close(key?: string, region?: SidebarSlotFacade.Region): void {
        const regions: SidebarSlotFacade.Region[] = region ? [region] : ['top', 'bottom']
        for (const current of regions) {
            for (const dock of GROUPS[current]) {
                if (key === undefined || readOpen(dock) === key) clearDock(dock)
            }
        }
    },

    /**
     * 查询面板是否挂在停靠位上
     * @param key 面板 key
     * @param region 所属分区
     * @returns 是否已打开
     */
    isOpen(key: string, region: SidebarSlotFacade.Region = 'top'): boolean {
        const slot = panels[region].get(key)
        if (!slot) return false
        return readOpen(dockOf(slot)) === key
    },

    /**
     * 读取停靠位当前面板 key
     * @param dock 停靠位
     * @returns 面板 key，未开为空串
     */
    openKey(dock: SidebarSlotFacade.Dock): string {
        return readOpen(dock)
    },

    /**
     * 读取停靠位当前面板描述
     * @param dock 停靠位
     * @returns 面板描述，未开为 null
     */
    slotOf(dock: SidebarSlotFacade.Dock): SidebarSlotFacade.Slot | null {
        const key = readOpen(dock)
        if (!key) return null
        return panels[regionOf(dock)].get(key) ?? null
    }
}

export class SidebarLogic {

    constructor(private readonly renderFactory: SidebarRenderFactory) { }

    /**
     * 取停靠位状态快照：开合 / 激活视图 / 注册表版本，在渲染期读取即建立响应依赖
     * @returns 状态快照
     */
    track(): SidebarSnapshot {
        return {
            open: {
                left: readOpen('left'),
                right: readOpen('right'),
                bottom: readOpen('bottom')
            },
            active: {
                left: readActive('left'),
                right: readActive('right'),
                bottom: readActive('bottom')
            },
            version: Number(state.version)
        }
    }

    /**
     * 渲染整层：按快照组装素材，渲染期不再重复读取响应状态
     * @param snapshot 状态快照
     * @returns 渲染节点
     */
    render(snapshot: SidebarSnapshot): ReactNode {
        return this.renderFactory(this.createProxyData(snapshot))
    }

    /**
     * 刷新全部停靠位的边缘渐隐：元素不在页面上则跳过
     */
    syncFades(): void {
        for (const dock of DOCKS) {
            const el = document.querySelector<HTMLElement>(`[data-webdom="side-tabs-${dock}"]`)
            if (el) this.fade(el)
        }
    }

    /**
     * 组装渲染素材：开合与激活视图取自快照，其它渲染期临时数据直读注册表
     * @param snapshot 状态快照
     * @returns 渲染素材
     * @private
     */
    private createProxyData(snapshot: SidebarSnapshot): SidebarProxyData {
        return {
            panelOf: (dock: SidebarSlotFacade.Dock) => this.panelOf(dock, snapshot)
        }
    }

    /**
     * 组装单个停靠位的面板渲染素材
     * @param dock 停靠位
     * @param snapshot 状态快照
     * @returns 面板渲染素材，未开为 null
     * @private
     */
    private panelOf(dock: SidebarSlotFacade.Dock, snapshot: SidebarSnapshot): SidebarPanelData | null {
        const key = snapshot.open[dock]
        if (!key) return null
        const slot = panels[regionOf(dock)].get(key)
        if (!slot) return null

        return {
            key,
            views: slot.views,
            activeKey: () => this.activeKeyOf(snapshot.active[dock], slot),
            title: () => this.currentView(snapshot.active[dock], slot)?.title ?? slot.title,
            actions: () => this.currentView(snapshot.active[dock], slot)?.actions ?? slot.actions ?? [],
            more: () => this.currentView(snapshot.active[dock], slot)?.more ?? slot.more ?? [],
            switchView: (viewKey: string) => writeActive(dock, viewKey),
            runAction: (action: SidebarSlotFacade.Action) => action.onClick?.(action),
            runMore: (item: SidebarSlotFacade.MoreItem) => item.onSelect?.(item),
            tabWheel: (e: WheelEvent<HTMLElement>) => this.tabWheel(e),
            tabScroll: (el: HTMLElement) => this.fade(el)
        }
    }

    /**
     * 解析激活视图 key：契约未给出或已不在清单内时回落首个视图
     * @param active 快照里的激活视图 key
     * @param slot 面板描述
     * @returns 激活视图 key
     * @private
     */
    private activeKeyOf(active: string, slot: SidebarSlotFacade.Slot): string {
        return slot.views.some(view => view.key === active) ? active : slot.views[0]?.key ?? ''
    }

    /**
     * 解析当前视图：清单为空时返回 null
     * @param active 快照里的激活视图 key
     * @param slot 面板描述
     * @returns 当前视图
     * @private
     */
    private currentView(active: string, slot: SidebarSlotFacade.Slot): SidebarSlotFacade.View | null {
        return slot.views.find(view => view.key === this.activeKeyOf(active, slot)) ?? null
    }

    /**
     * 切换栏滚轮：竖向滚轮转为横向滚动，避免切换项横向溢出后无法滚动
     * （React 的滚轮监听是 passive，这里不再阻止默认行为，工作台本身不滚动）
     * @param e 滚轮事件
     * @private
     */
    private tabWheel(e: WheelEvent<HTMLElement>): void {
        const el = e.currentTarget
        if (el.scrollWidth <= el.clientWidth) return

        const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX
        if (!delta) return

        el.scrollLeft += delta
        this.fade(el)
    }

    /**
     * 刷新两侧渐隐：只有确实还能滚的一侧才让文字淡出
     * @param el 切换栏元素
     * @private
     */
    private fade(el: HTMLElement): void {
        const max = el.scrollWidth - el.clientWidth
        el.classList.toggle('panel__tabs--canleft', el.scrollLeft > 0)
        el.classList.toggle('panel__tabs--canright', max > 1 && el.scrollLeft < max - 1)
    }
}
