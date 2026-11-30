/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 资源管理器模板：工具条 + 导航树 + 图标视图（分片增量加载）+ 状态栏
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { Fragment, useEffect, useRef } from 'react'
import { Lucide } from '@/components/lucide'
import { isArchiveNode } from './logic'
import type { ExplorerProxyData } from './declare'

/// 导航每层缩进
const INDENT = 'var(--wb-space-lg)'

/**
 * 资源管理器模板：导航负责进入目录，内容区负责选中与打开
 * @param props 渲染素材
 * @returns 资源管理器节点
 */
export function ExplorerTemplete({ proxyData }: { proxyData: ExplorerProxyData }) {
    const { view, crumbs, navRows, items, totalCount, hasMore, loading } = proxyData
    const sentinelRef = useRef<HTMLDivElement>(null)
    const contentRef = useRef<HTMLElement>(null)

    useEffect(() => {
        if (!hasMore) return
        const sentinel = sentinelRef.current
        const root = contentRef.current
        if (!sentinel || !root || typeof IntersectionObserver === 'undefined') return
        const observer = new IntersectionObserver(
            entries => {
                if (entries.some(entry => entry.isIntersecting)) {
                    proxyData.loadMore()
                }
            },
            { root, rootMargin: '200px' }
        )
        observer.observe(sentinel)
        return () => observer.disconnect()
    }, [hasMore, items.length, proxyData])

    return (
        <div className="explorer">
            <div className="explorer__toolbar">
                <div className="explorer__nav-group">
                    <button
                        type="button"
                        className="explorer__icon-btn"
                        title="后退"
                        disabled={!proxyData.canBack}
                        onClick={proxyData.goBack}
                    >
                        <Lucide icon="ChevronLeft" />
                    </button>
                    <button
                        type="button"
                        className="explorer__icon-btn"
                        title="前进"
                        disabled={!proxyData.canForward}
                        onClick={proxyData.goForward}
                    >
                        <Lucide icon="ChevronRight" />
                    </button>
                    <button
                        type="button"
                        className="explorer__icon-btn"
                        title="上一级"
                        disabled={!proxyData.canUp}
                        onClick={proxyData.goUp}
                    >
                        <Lucide icon="ArrowUp" />
                    </button>
                </div>

                <div className="explorer__address">
                    {crumbs.map((node, index) => (
                        <Fragment key={node.key}>
                            {index > 0 && (
                                <span className="explorer__crumb-sep">
                                    <Lucide icon="ChevronRight" />
                                </span>
                            )}
                            <button
                                type="button"
                                className="explorer__crumb wb-text-ellipsis"
                                title={node.name}
                                onClick={() => proxyData.navigate(node.key)}
                            >
                                {node.name}
                            </button>
                        </Fragment>
                    ))}
                </div>

                <label className="explorer__search">
                    <Lucide icon="Search" className="explorer__search-icon" />
                    <input
                        className="explorer__search-input"
                        value={proxyData.query}
                        placeholder="搜索"
                        onChange={event => proxyData.search(event.target.value)}
                    />
                </label>
            </div>

            <div className="explorer__command">
                <button
                    type="button"
                    className="explorer__cmd"
                    title="切换视图"
                    onClick={proxyData.toggleView}
                >
                    <Lucide icon={view === 'grid' ? 'LayoutGrid' : 'List'} />
                    <span>{view === 'grid' ? '大图标' : '列表'}</span>
                </button>
                {proxyData.toolbarExtra ? (
                    <div className="explorer__command-extra">{proxyData.toolbarExtra}</div>
                ) : null}
            </div>

            <div className="explorer__body">
                <nav className="explorer__nav wb-scrollbar" role="tree" aria-label="文件夹">
                    <div className="explorer__nav-title">快速访问</div>
                    {navRows.map(row => {
                        const { node, depth, expanded, hasChildren, active } = row
                        return (
                            <div
                                key={node.key}
                                className={
                                    active
                                        ? 'explorer__nav-row explorer__nav-row--active'
                                        : 'explorer__nav-row'
                                }
                                style={{
                                    paddingInlineStart: `calc(${depth} * ${INDENT} + var(--wb-space-xs))`
                                }}
                                role="treeitem"
                                aria-level={depth + 1}
                                aria-expanded={hasChildren ? expanded : undefined}
                                aria-selected={active}
                                title={node.name}
                                onClick={() => proxyData.navigate(node.key)}
                                onContextMenu={event => {
                                    if (!proxyData.openContextMenu) return
                                    event.preventDefault()
                                    event.stopPropagation()
                                    proxyData.openContextMenu(node, event.clientX, event.clientY)
                                }}
                            >
                                {hasChildren ? (
                                    <span
                                        className="explorer__nav-arrow"
                                        onClick={event => {
                                            // 箭头只负责展开，不改变当前目录
                                            event.stopPropagation()
                                            proxyData.toggleNav(node)
                                        }}
                                    >
                                        <Lucide icon={expanded ? 'ChevronDown' : 'ChevronRight'} />
                                    </span>
                                ) : (
                                    <span className="explorer__nav-arrow explorer__nav-arrow--empty" />
                                )}
                                <span className="explorer__nav-icon explorer__nav-icon--folder">
                                    <Lucide icon="Folder" />
                                </span>
                                <span className="explorer__nav-label wb-text-ellipsis">{node.name}</span>
                            </div>
                        )
                    })}
                </nav>

                <section
                    ref={contentRef}
                    className={
                        view === 'grid'
                            ? 'explorer__content explorer__content--grid wb-scrollbar'
                            : 'explorer__content explorer__content--list wb-scrollbar'
                    }
                    role="listbox"
                    aria-label="文件夹内容"
                    onContextMenu={event => {
                        if (!proxyData.openContextMenu) return
                        event.preventDefault()
                        proxyData.openContextMenu(null, event.clientX, event.clientY)
                    }}
                >
                    {items.length ? (
                        <>
                            {items.map(item => {
                                const folder = item.node.kind === 'folder'
                                const archive = isArchiveNode(item.node)
                                return (
                                    <div
                                        key={item.node.key}
                                        className={
                                            item.selected
                                                ? 'explorer__tile explorer__tile--selected'
                                                : 'explorer__tile'
                                        }
                                        role="option"
                                        aria-selected={item.selected}
                                        title={item.node.name}
                                        onClick={() => proxyData.selectItem(item.node)}
                                        onDoubleClick={() => proxyData.openItem(item.node)}
                                        onContextMenu={event => {
                                            if (!proxyData.openContextMenu) return
                                            event.preventDefault()
                                            event.stopPropagation()
                                            proxyData.openContextMenu(item.node, event.clientX, event.clientY)
                                        }}
                                    >
                                        <span
                                            className={
                                                folder
                                                    ? 'explorer__tile-icon explorer__tile-icon--folder'
                                                    : 'explorer__tile-icon'
                                            }
                                        >
                                            <Lucide icon={folder ? 'Folder' : archive ? 'FileArchive' : 'FileText'} />
                                        </span>
                                        <span className="explorer__tile-name">{item.node.name}</span>
                                        <span className="explorer__tile-meta">
                                            {folder ? '文件夹' : archive ? '压缩包' : item.node.ext ?? '文件'}
                                        </span>
                                    </div>
                                )
                            })}
                            {hasMore ? (
                                <div ref={sentinelRef} className="explorer__more">
                                    <button type="button" className="explorer__more-btn" onClick={proxyData.loadMore}>
                                        继续显示更多（已展示 {items.length} / {totalCount} 项）
                                    </button>
                                </div>
                            ) : null}
                        </>
                    ) : (
                        <div className="explorer__empty">{proxyData.emptyText}</div>
                    )}
                </section>
            </div>

            {proxyData.footerExtra ? (
                <div className="explorer__footer">{proxyData.footerExtra}</div>
            ) : null}

            <div className="explorer__status">
                <span>{loading ? '加载中…' : hasMore ? `已展示 ${items.length} / ${totalCount} 个项目` : `${totalCount} 个项目`}</span>
                <span>{proxyData.hint}</span>
            </div>
        </div>
    )
}
