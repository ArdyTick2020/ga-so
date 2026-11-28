/**--------------------------------------------
 * @author lyf
 * @since 2026-11-15
 * @description 底部弹出层模板：顶边高度拖动条 + 视图切换栏 + 左右分栏
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { Dropdown } from 'antd'
import type { MenuProps } from 'antd'
import { useAutoRef } from '../useAutoRef'
import { Lucide } from '@/components/lucide'
import type { FooterProxyData } from './declare'

/// 默认视图图标
const DEFAULT_VIEW_ICON = 'Terminal'

interface FooterTempleteProps {
    data: FooterProxyData
}

/**
 * 底部弹出层
 * @param props 视图契约
 * @returns 弹层节点；无视图时整体不渲染
 */
export function FooterTemplete({ data }: FooterTempleteProps) {
    const snap = useAutoRef(() => ({
        views: [...data.views()],
        visible: data.visible(),
        activeKey: data.activeKey(),
        overflow: data.overflow()
    }))

    if (!snap.visible || !snap.views.length) return null

    const active = snap.views.find(view => view.key === snap.activeKey)
    const left = active?.left
    const right = active ? active.right() : null
    const moreItems: MenuProps['items'] = snap.views.map(view => ({
        key: view.key,
        label: view.label,
        icon: <Lucide icon={view.icon ?? DEFAULT_VIEW_ICON} size="var(--wb-font-size-sm)" />
    }))

    return (
        <section
            ref={el => { data.rootRef.current = el }}
            className="foot-popup"
        >
            {/* 高度拖动条：弹层顶边热区，向上拖变高 */}
            <div
                className="foot-popup__resizer"
                title="拖动调整高度"
                onMouseDown={data.onHeightStart}
            />
            {/* 顶部视图切换：溢出时才出现「更多」触发器 */}
            <div className="foot-popup__tabs">
                {snap.overflow && (
                    <Dropdown
                        menu={{ items: moreItems, onClick: info => data.onTabSelect(info.key) }}
                        placement="topLeft"
                        trigger={['click']}
                    >
                        <div className="foot-popup__more" title="全部视图">
                            <Lucide icon="Ellipsis" size="var(--wb-font-size-sm)" />
                        </div>
                    </Dropdown>
                )}
                <div
                    ref={el => { data.listRef.current = el }}
                    className="foot-popup__list"
                >
                    {snap.views.map(view => (
                        <div
                            key={view.key}
                            className={[
                                'foot-popup__tab',
                                view.key === snap.activeKey ? 'foot-popup__tab--active' : '',
                                view.dirty ? 'foot-popup__tab--dirty' : ''
                            ].filter(Boolean).join(' ')}
                            onClick={() => data.onTabSelect(view.key)}
                        >
                            <span className="foot-popup__icon">
                                <Lucide icon={view.icon ?? DEFAULT_VIEW_ICON} size="var(--wb-font-size-xs)" />
                            </span>
                            <span className="foot-popup__label">{view.label}</span>
                            {view.closable === false ? null : (
                                <span
                                    className="foot-popup__close"
                                    onClick={e => {
                                        e.stopPropagation()
                                        data.onTabClose(view.key)
                                    }}
                                >
                                    <i className="foot-popup__dot" />
                                    <Lucide icon="X" size="var(--wb-font-size-xs)" />
                                </span>
                            )}
                        </div>
                    ))}
                </div>
            </div>
            {/* 正文：左区可选 -> 拖动条 -> 右区（主区）永远存在 */}
            <div
                ref={el => { data.bodyRef.current = el }}
                className="foot-popup__body"
            >
                {left && (
                    <>
                        <div className="foot-popup__pane foot-popup__pane--left">{left()}</div>
                        <div
                            className="foot-popup__split"
                            title="拖动调整宽度，双击复位"
                            onMouseDown={data.onSplitStart}
                            onDoubleClick={data.onSplitReset}
                        />
                    </>
                )}
                <div className="foot-popup__pane foot-popup__pane--main">{right}</div>
            </div>
        </section>
    )
}
