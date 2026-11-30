import { useLayoutEffect, useRef } from 'react'
import { Dropdown, Tooltip } from 'antd'
import { useAutoRef } from '../useAutoRef'
import { Lucide } from '@/components/lucide'
import type {
    SidebarPanelData,
    SidebarProxyData,
    SidebarSlotFacade
} from './declare'

const DOCKS: SidebarSlotFacade.Dock[] = ['left', 'right', 'bottom']

/// 「更多」菜单行：勾选态在每次渲染时重新读取
type MenuRow = Omit<SidebarSlotFacade.MoreItem, 'checked'> & { checked: boolean; checkable: boolean }

/**
 * 侧边弹出层模板：逐停靠位挂载当前面板
 * @param props 渲染素材
 * @returns 宿主节点
 */
export function SidebarTemplete({ proxyData }: { proxyData: SidebarProxyData }) {
    return (
        <div className="side-popup-host">
            {DOCKS.map(dock => {
                const panel = proxyData.panelOf(dock)
                return (
                    <div key={dock} className={`side-popup side-popup--${dock}`}>
                        {panel ? <PanelView key={panel.key} dock={dock} panel={panel} /> : null}
                    </div>
                )
            })}
        </div>
    )
}

/**
 * 渲染面板：标题栏 / 内容层 / 底部切换栏三层
 * @param props 停靠位与面板渲染素材
 * @returns 面板节点
 */
function PanelView({ dock, panel }: { dock: SidebarSlotFacade.Dock; panel: SidebarPanelData }) {
    const activeKey = panel.activeKey()
    const current = panel.views.some(view => view.key === activeKey)

    return (
        <section className="panel wb-outline-style" data-panel-key={panel.key}>
            <PanelHeader panel={panel} />
            {current ? <PanelBody views={panel.views} activeKey={activeKey} /> : null}
            {panel.views.length ? (
                <PanelTabs dock={dock} panel={panel} views={panel.views} activeKey={activeKey} />
            ) : null}
        </section>
    )
}

/**
 * 渲染标题栏：标题文本 + 快捷操作 + 「更多」菜单触发器
 * @param props 面板渲染素材
 * @returns 标题栏节点
 */
function PanelHeader({ panel }: { panel: SidebarPanelData }) {
    const panelRef = useRef(panel)
    panelRef.current = panel

    /// 读取操作与更多菜单：勾选态在每次渲染时重新求值，打开菜单即为最新
    const snapshot = useAutoRef(() => {
        const live = panelRef.current
        const more: MenuRow[] = live.more().map(item => ({
            ...item,
            checked: item.checked?.() ?? false,
            checkable: item.checked !== undefined
        }))
        return { actions: live.actions(), more }
    })

    const menu = {
        items: snapshot.more.map(item => ({
            key: item.key,
            icon: item.icon ? <Lucide icon={item.icon} size="1em" /> : null,
            label: item.checkable ? (
                <span className="wb-flex wb-align-center wb-gap-1">
                    <Lucide
                        icon="Check"
                        size="1em"
                        style={{ visibility: item.checked ? 'visible' : 'hidden' }}
                    />
                    <span>{item.label}</span>
                </span>
            ) : item.label
        })),
        onClick: ({ key }: { key: string }) => {
            const live = panelRef.current.more().find(entry => entry.key === key)
            if (live) panelRef.current.runMore(live)
        }
    }

    return (
        <header className="panel__header">
            <span className="panel__header-title wb-text-ellipsis wb-text-bold wb-c-text">
                {panel.title()}
            </span>
            <div className="wb-flex wb-align-center wb-gap-1">
                {snapshot.actions.length ? <span className="wb-v-divider" /> : null}
                {snapshot.actions.map(action => (
                    <Tooltip key={action.key} title={action.title} placement="bottomRight">
                        <button
                            type="button"
                            className="wb-icon-btn"
                            onClick={() => panelRef.current.runAction(action)}
                        >
                            <Lucide icon={action.icon} />
                        </button>
                    </Tooltip>
                ))}
                {snapshot.more.length ? (
                    <Dropdown menu={menu} trigger={['click']} placement="bottomRight">
                        <span
                            className="panel__more wb-flex wb-relative wb-cursor-pointer"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <button type="button" className="wb-icon-btn" aria-label="更多">
                                <Lucide icon="MoreHorizontal" />
                            </button>
                        </span>
                    </Dropdown>
                ) : null}
            </div>
        </header>
    )
}

/**
 * 渲染内容层：全部视图一次性挂载，仅激活视图显示（切换不丢滚动与展开态）
 * @param props 视图清单与激活视图 key
 * @returns 内容层节点
 */
function PanelBody({
    views,
    activeKey
}: {
    views: SidebarSlotFacade.View[]
    activeKey: string
}) {
    return (
        <div className="panel__content">
            {views.map(view => (
                <div
                    key={view.key}
                    className={view.key === activeKey ? 'panel__sheet panel__sheet--active' : 'panel__sheet'}
                >
                    {view.render()}
                </div>
            ))}
        </div>
    )
}

/**
 * 渲染底部切换栏：纯文字页签，滚轮转横向滚动，边缘渐隐由逻辑层写类
 * @param props 停靠位 / 面板素材 / 视图清单 / 激活视图 key
 * @returns 切换栏节点
 */
function PanelTabs({
    dock,
    panel,
    views,
    activeKey
}: {
    dock: SidebarSlotFacade.Dock
    panel: SidebarPanelData
    views: SidebarSlotFacade.View[]
    activeKey: string
}) {
    const tabsRef = useRef<HTMLDivElement>(null)

    /// 渲染后刷新一次边缘渐隐：切视图 / 页签宽度变化都会走到这里
    useLayoutEffect(() => {
        const el = tabsRef.current
        if (el) panel.tabScroll(el)
    })

    return (
        <div
            ref={tabsRef}
            className="panel__tabs"
            data-webdom={`side-tabs-${dock}`}
            onWheel={(e) => panel.tabWheel(e)}
            onScroll={(e) => panel.tabScroll(e.currentTarget)}
        >
            {views.map(view => {
                const active = view.key === activeKey
                return (
                    <button
                        key={view.key}
                        type="button"
                        className={active ? 'panel__tab panel__tab--active' : 'panel__tab'}
                        onClick={() => panel.switchView(view.key)}
                    >
                        {/* 加粗文字副本隐形撑宽，保证选中加粗后宽度不变 */}
                        <span className="panel__tab-ghost">{view.label}</span>
                        <span className="panel__tab-text">{view.label}</span>
                    </button>
                )
            })}
            <div className="panel__filler" />
        </div>
    )
}
