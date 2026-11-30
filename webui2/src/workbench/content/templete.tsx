/**--------------------------------------------
 * @author lyf
 * @since 2026-10-02
 * @description 编辑区主内容框架模板：顶部标签栏（更多 / 页签 / 动作插位）+ 正文帧 + 右侧分隔条
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { Dropdown } from 'antd'
import type { MenuProps } from 'antd'
import { useAutoRef } from '../useAutoRef'
import { Lucide } from '@/components/lucide'
import type { ContentProxyData } from './declare'

/// 默认文档图标
const DEFAULT_DOC_ICON = 'FileText'
/// 默认动作图标：注册方未指定时使用
const DEFAULT_ACTION_ICON = 'Circle'

interface MainlandTempleteProps {
    data: ContentProxyData
}

/**
 * 主内容区：常驻显示，无页签时整块铺满并展示欢迎空态，「更多」仅在页签区溢出时出现
 * @param props 视图契约
 * @returns 主内容区节点
 */
export function MainlandTemplete({ data }: MainlandTempleteProps) {
    const snap = useAutoRef(() => ({
        docs: data.docs().map(doc => ({
            key: doc.key,
            label: doc.label,
            icon: doc.icon,
            closable: doc.closable,
            dirty: doc.dirty,
            preview: doc.preview,
            render: doc.render
        })),
        activeKey: data.activeKey(),
        visible: data.visible(),
        pushed: data.pushed(),
        pushedRight: data.pushedRight(),
        overflow: data.overflow(),
        actions: data.actions().map(action => ({
            key: action.key,
            label: action.label,
            icon: action.icon
        })),
        banner: data.banner()
    }))

    const active = snap.docs.find(doc => doc.key === snap.activeKey)
    const rootCls = [
        'mainland',
        snap.pushed ? 'mainland--pushed' : '',
        snap.pushedRight ? 'mainland--pushed-right' : ''
    ].filter(Boolean).join(' ')

    return (
        <section className={rootCls}>
            {/* 分隔条：内容面板与两侧弹出栏之间的拖动热区，仅对应侧让位时出现 */}
            {snap.visible && snap.pushed ? resizerRender(data, 'left') : null}
            {snap.visible && snap.pushedRight ? resizerRender(data, 'right') : null}
            <div className="mainland__panel">
                {snap.banner ? <div className="mainland__banner">{snap.banner}</div> : null}
                {snap.docs.length ? tabsRender(data, snap) : null}
                {/* 正文帧：有页签只渲染当前激活文档，无页签时铺满并展示欢迎空态 */}
                {snap.docs.length ? (
                    <div className="mainland__frame">{active?.render?.() ?? null}</div>
                ) : (
                    <div className="mainland__frame mainland__frame--empty">欢迎使用Ropos</div>
                )}
            </div>
        </section>
    )
}

/**
 * 分隔条：内容面板与侧边弹出栏之间的拖动热区
 * @param data 视图契约
 * @param side 分隔条所在侧
 * @returns 分隔条节点
 */
function resizerRender(data: ContentProxyData, side: 'left' | 'right') {
    const isRight = side === 'right'
    return (
        <div
            className={isRight ? 'mainland__resizer mainland__resizer--right' : 'mainland__resizer'}
            onMouseDown={isRight ? data.onResizeRightStart : data.onResizeStart}
        >
            <div className="mainland__grip">
                {[0, 1, 2].map(dot => <i key={dot} className="mainland__grip-dot" />)}
            </div>
        </div>
    )
}

/**
 * 顶部标签栏：「更多」触发器（仅溢出时）+ 页签区 + 动作插位
 * @param data 视图契约
 * @param snap 当前快照
 * @returns 标签栏节点
 */
function tabsRender(
    data: ContentProxyData,
    snap: {
        docs: { key: string; label: string; icon?: string; closable?: boolean; dirty?: boolean; preview?: boolean }[]
        activeKey: string
        overflow: boolean
        actions: { key: string; label: string; icon?: string }[]
    }
) {
    const moreItems: MenuProps['items'] = snap.docs.map(doc => ({
        key: doc.key,
        label: doc.label,
        icon: <Lucide icon={doc.icon ?? DEFAULT_DOC_ICON} size="var(--wb-font-size-sm)" />
    }))

    return (
        <div className="editor-tabs">
            {snap.overflow ? (
                <Dropdown
                    menu={{ items: moreItems, onClick: info => data.onTabSelect(info.key) }}
                    placement="bottomLeft"
                    trigger={['click']}
                >
                    <div className="editor-tabs__more">
                        <Lucide icon="Ellipsis" className="wb-icon-btn" size="var(--wb-font-size-sm)" />
                    </div>
                </Dropdown>
            ) : null}
            <div
                ref={el => { data.listRef.current = el }}
                className="editor-tabs__list"
            >
                {snap.docs.map(doc => (
                    <div
                        key={doc.key}
                        className={[
                            'editor-tabs__tab',
                            doc.key === snap.activeKey ? 'editor-tabs__tab--active' : '',
                            doc.preview ? 'editor-tabs__tab--preview' : '',
                            doc.dirty ? 'editor-tabs__tab--dirty' : ''
                        ].filter(Boolean).join(' ')}
                        onClick={() => data.onTabSelect(doc.key)}
                    >
                        <span className="editor-tabs__icon">
                            <Lucide icon={doc.icon ?? DEFAULT_DOC_ICON} size="var(--wb-font-size-sm)" />
                        </span>
                        <span className="editor-tabs__label">{doc.label}</span>
                        {doc.closable === false ? null : (
                            <span
                                className="editor-tabs__close"
                                onClick={e => {
                                    e.stopPropagation()
                                    data.onTabClose(doc.key)
                                }}
                            >
                                <i className="editor-tabs__dot" />
                                <Lucide icon="X" size="var(--wb-font-size-xs)" />
                            </span>
                        )}
                    </div>
                ))}
            </div>
            {snap.actions.length ? (
                <div className="editor-tabs__actions">
                    {snap.actions.map(action => (
                        <div
                            key={action.key}
                            className="editor-tabs__action"
                            title={action.label}
                            onClick={() => data.onActionSelect(action.key)}
                        >
                            <Lucide
                                icon={action.icon ?? DEFAULT_ACTION_ICON}
                                className="wb-icon-btn"
                                size="var(--wb-font-size-sm)"
                            />
                        </div>
                    ))}
                </div>
            ) : null}
        </div>
    )
}
