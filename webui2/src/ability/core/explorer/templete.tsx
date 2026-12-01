/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 资源管理器模板：工具条 + 导航树 + 图标视图（分片增量加载）+ 状态栏
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { Fragment, useEffect, useRef, useState } from 'react'
import { Progress } from 'antd'
import { Lucide } from '@/components/lucide'
import type { ExplorerProxyData } from './declare'

/// 导航每层缩进
const INDENT = 'var(--wb-space-lg)'

/**
 * 资源管理器模板：导航负责进入目录，内容区负责选中与打开，支持上传文件与带进度解压压缩包
 * @param props 渲染素材
 * @returns 资源管理器节点
 */
export function ExplorerTemplete({ proxyData }: { proxyData: ExplorerProxyData }) {
    const { view, crumbs, navRows, items, totalCount, hasMore, loading, uploadState, canUpload } = proxyData
    const sentinelRef = useRef<HTMLDivElement>(null)
    const contentRef = useRef<HTMLElement>(null)
    const fileInputRef = useRef<HTMLInputElement>(null)
    const [dragOver, setDragOver] = useState(false)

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
                {canUpload ? (
                    <>
                        <button
                            type="button"
                            className="explorer__cmd"
                            title="上传文件或压缩包（.zip / .tar.gz / .tgz 将自动解压到当前目录）"
                            disabled={Boolean(uploadState?.active)}
                            onClick={() => fileInputRef.current?.click()}
                        >
                            <Lucide
                                icon={uploadState?.active ? 'Loader2' : 'Upload'}
                                className={uploadState?.active ? 'explorer-spin' : undefined}
                            />
                            <span>{uploadState?.active ? (uploadState.phase === 'extracting' ? '正在解压…' : '正在上传…') : '上传文件 / 压缩包'}</span>
                        </button>
                        <input
                            ref={fileInputRef}
                            type="file"
                            multiple
                            hidden
                            onChange={event => {
                                const list = event.target.files ? Array.from(event.target.files) : []
                                if (list.length) proxyData.uploadFiles?.(list)
                                event.target.value = ''
                            }}
                        />
                    </>
                ) : null}
            </div>

            {uploadState ? (
                <div className={`explorer__upload explorer__upload--${uploadState.phase}`}>
                    <div className="explorer__upload-info">
                        <span className="explorer__upload-title">
                            {uploadState.phase === 'uploading' && `正在上传 ${uploadState.fileName} (${uploadState.percent}%)`}
                            {uploadState.phase === 'extracting' && (
                                `正在解压 ${uploadState.fileName}：${uploadState.percent}%`
                                + (uploadState.totalEntries
                                    ? `（${uploadState.extractedEntries ?? 0} / ${uploadState.totalEntries}）`
                                    : '')
                            )}
                            {uploadState.phase === 'done' && (uploadState.message || `${uploadState.fileName} 处理完成`)}
                            {uploadState.phase === 'error' && (uploadState.message || `${uploadState.fileName} 处理失败`)}
                        </span>
                        {uploadState.phase === 'extracting' && uploadState.currentEntry ? (
                            <span className="explorer__upload-entry wb-text-ellipsis" title={uploadState.currentEntry}>
                                {uploadState.currentEntry}
                            </span>
                        ) : null}
                        {!uploadState.active ? (
                            <button
                                type="button"
                                className="explorer__upload-close"
                                onClick={proxyData.dismissUpload}
                                aria-label="关闭上传提示"
                            >
                                <Lucide icon="X" />
                            </button>
                        ) : null}
                    </div>
                    {uploadState.active ? (
                        <Progress
                            percent={uploadState.percent}
                            size="small"
                            showInfo={false}
                            status="active"
                        />
                    ) : null}
                </div>
            ) : null}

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
                    className={[
                        'explorer__content',
                        view === 'grid' ? 'explorer__content--grid' : 'explorer__content--list',
                        dragOver ? 'explorer__content--drag' : '',
                        'wb-scrollbar'
                    ].filter(Boolean).join(' ')}
                    role="listbox"
                    aria-label="文件夹内容"
                    onDragOver={event => {
                        if (!canUpload || !event.dataTransfer.types.includes('Files')) return
                        event.preventDefault()
                        setDragOver(true)
                    }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={event => {
                        setDragOver(false)
                        if (!canUpload) return
                        const list = Array.from(event.dataTransfer.files)
                        if (list.length) {
                            event.preventDefault()
                            proxyData.uploadFiles?.(list)
                        }
                    }}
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
                                            <Lucide icon={folder ? 'Folder' : 'FileText'} />
                                        </span>
                                        <span className="explorer__tile-name">{item.node.name}</span>
                                        <span className="explorer__tile-meta">
                                            {folder ? '文件夹' : item.node.ext ?? '文件'}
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

            <div className="explorer__status">
                <span>{loading ? '加载中…' : hasMore ? `已展示 ${items.length} / ${totalCount} 个项目` : `${totalCount} 个项目`}</span>
                <span>{proxyData.hint}</span>
            </div>
        </div>
    )
}
