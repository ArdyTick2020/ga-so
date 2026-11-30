/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 资源管理器装配：路径 / 历史 / 搜索 / 懒加载 / 分片渲染与弹窗宿主
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from 'antd'
import { useAutoRef } from '@/workbench/useAutoRef'
import {
    childrenOf,
    defaultExpanded,
    explorerFacade,
    filterByQuery,
    filterByScope,
    findNode,
    folderRows,
    pathOf,
    sortItems
} from './logic'
import { ExplorerTemplete } from './templete'
import type {
    ExplorerDialogProps,
    ExplorerFacade,
    ExplorerProps,
    ExplorerProxyData,
    ExplorerScope,
    ExplorerUploadState,
    ExplorerView
} from './declare'
import './style.css'

/// 弹窗标题：按显示范围区分是「打开工作区」还是「打开文件」
const DIALOG_TITLE: Record<ExplorerScope, string> = {
    all: '资源管理器',
    folder: '打开工作区',
    file: '打开文件'
}

/// 空状态文案：按显示范围提示当前目录为什么没有内容
const EMPTY_TEXT: Record<ExplorerScope, string> = {
    all: '此文件夹为空',
    folder: '没有子文件夹',
    file: '没有可打开的文件'
}

/// 状态栏右侧的范围提示
const SCOPE_HINT: Record<ExplorerScope, string> = {
    all: '',
    folder: '仅显示文件夹',
    file: '仅显示文件'
}

/// 大目录首屏渲染上限：滚动到底自动增量追加，防止上万条目一次创建 DOM 卡顿
const RENDER_CHUNK = 200

/**
 * 资源管理器：Windows 式导航树 + 图标视图，支持按需懒加载与大目录分片渲染
 * @param props 根节点、显示范围与选中 / 打开回调
 * @returns 资源管理器节点
 */
export function Explorer({
    roots = [],
    scope = 'all',
    onSelect,
    onOpen,
    onNavigate,
    onContextMenu,
    onLoadChildren,
    onUploadFiles
}: ExplorerProps = {}) {
    /// 根目录 key：作为初始路径与历史起点
    const rootKey = roots[0]?.key ?? ''

    /// 当前目录：内容区展示它的直接子节点
    const [path, setPath] = useState(rootKey)
    /// 前进后退历史与游标：只保留从当前位置往后可达的一条链
    const [history, setHistory] = useState<string[]>(() => [rootKey])
    const [cursor, setCursor] = useState(0)
    /// 导航栏已展开目录
    const [expanded, setExpanded] = useState<Set<string>>(() => defaultExpanded(roots))
    /// 内容区选中条目：窗口式选中，不改变路径
    const [selectedKey, setSelectedKey] = useState('')
    const [query, setQuery] = useState('')
    const [view, setView] = useState<ExplorerView>('grid')
    const [loadingKey, setLoadingKey] = useState('')
    const [displayLimit, setDisplayLimit] = useState(RENDER_CHUNK)
    const [uploadState, setUploadState] = useState<ExplorerUploadState | null>(null)
    const uploadTimerRef = useRef<number | null>(null)

    useEffect(() => () => {
        if (uploadTimerRef.current !== null) window.clearTimeout(uploadTimerRef.current)
    }, [])

    const handleUploadFiles = useCallback((files: File[]) => {
        if (!onUploadFiles || !files.length) return
        if (uploadTimerRef.current !== null) {
            window.clearTimeout(uploadTimerRef.current)
            uploadTimerRef.current = null
        }
        const targetDir = path || rootKey
        void onUploadFiles(targetDir, files, next => {
            setUploadState(next)
        }).finally(() => {
            // 兜底保证绝不残留 active=true 状态
            setUploadState(prev => (prev?.active ? { ...prev, active: false, phase: prev.phase === 'extracting' ? 'done' : prev.phase } : prev))
            uploadTimerRef.current = window.setTimeout(() => {
                setUploadState(prev => (prev && !prev.active && prev.phase === 'done' ? null : prev))
                uploadTimerRef.current = null
            }, 3200)
        })
    }, [onUploadFiles, path, rootKey])

    const ensureLoaded = useCallback((key: string): void => {
        if (!key || !onLoadChildren) return
        const target = findNode(roots, key)
        if (!target || target.kind !== 'folder' || target.loaded !== false) return
        setLoadingKey(key)
        void Promise.resolve(onLoadChildren(key)).finally(() => {
            setLoadingKey(prev => (prev === key ? '' : prev))
        })
    }, [roots, onLoadChildren])

    /// 根目录由请求异步返回：到达后把失效的路径拉回根并展开首层
    useEffect(() => {
        if (!roots.length || pathOf(roots, path).length) return
        const nextRoot = roots[0].key
        setPath(nextRoot)
        setHistory([nextRoot])
        setCursor(0)
        setSelectedKey('')
        setExpanded(defaultExpanded(roots))
    }, [roots, path])

    /// 切换目录或过滤条件时重置分片上限，避免首屏挂载过量 DOM
    useEffect(() => {
        setDisplayLimit(RENDER_CHUNK)
    }, [path, query, scope])

    const crumbs = useMemo(() => pathOf(roots, path), [roots, path])

    const navRows = useMemo(
        () => folderRows(roots, expanded, path),
        [roots, expanded, path]
    )

    /// 当前目录内容：先按范围过滤，再按关键字搜索，最后目录优先排序
    const nodes = useMemo(() => {
        const visible = filterByScope(childrenOf(roots, path), scope)
        return sortItems(filterByQuery(visible, query))
    }, [roots, path, scope, query])

    const visibleNodes = useMemo(
        () => (nodes.length > displayLimit ? nodes.slice(0, displayLimit) : nodes),
        [nodes, displayLimit]
    )

    const items = useMemo(
        () => visibleNodes.map(node => ({ node, selected: node.key === selectedKey })),
        [visibleNodes, selectedKey]
    )

    const currentNode = useMemo(() => findNode(roots, path), [roots, path])
    const loading = Boolean(loadingKey && loadingKey === path) || currentNode?.loaded === false

    const canBack = cursor > 0
    const canForward = cursor < history.length - 1
    const canUp = crumbs.length > 1

    /**
     * 进入目录：展开目标的全部祖先，按需懒加载子节点，写历史并清空选中 / 搜索
     * @param key 目标目录 key
     */
    const navigate = (key: string): void => {
        if (key === path) return
        ensureLoaded(key)
        const trail = pathOf(roots, key)
        if (trail.length) {
            setExpanded(previous => {
                const next = new Set(previous)
                for (const node of trail.slice(0, -1)) next.add(node.key)
                return next
            })
        }
        const next = history.slice(0, cursor + 1)
        if (next[next.length - 1] !== key) next.push(key)
        setHistory(next)
        setCursor(next.length - 1)
        setPath(key)
        setSelectedKey('')
        setQuery('')
        // 进入目录即视为当前目录已变更，让外部拿到最新的目录节点
        const target = trail[trail.length - 1]
        if (target) onNavigate?.(target)
    }

    /// 后退：游标前移，路径跟随历史
    const goBack = (): void => {
        if (!canBack) return
        const nextIndex = cursor - 1
        const nextKey = history[nextIndex]
        ensureLoaded(nextKey)
        setCursor(nextIndex)
        setPath(nextKey)
        setSelectedKey('')
        const target = findNode(roots, nextKey)
        if (target) onNavigate?.(target)
    }

    /// 前进：游标后移，路径跟随历史
    const goForward = (): void => {
        if (!canForward) return
        const nextIndex = cursor + 1
        const nextKey = history[nextIndex]
        ensureLoaded(nextKey)
        setCursor(nextIndex)
        setPath(nextKey)
        setSelectedKey('')
        const target = findNode(roots, nextKey)
        if (target) onNavigate?.(target)
    }

    /// 上一级：面包屑里当前目录的前一项
    const goUp = (): void => {
        const parent = crumbs[crumbs.length - 2]
        if (parent) navigate(parent.key)
    }

    /**
     * 导航栏展开 / 收起：展开未加载目录时同步懒加载子目录
     * @param node 被操作的目录
     */
    const toggleNav = (node: ExplorerFacade.Node): void => {
        if (node.kind !== 'folder') return
        const expanding = !expanded.has(node.key)
        setExpanded(previous => {
            const next = new Set(previous)
            if (next.has(node.key)) next.delete(node.key)
            else next.add(node.key)
            return next
        })
        if (expanding && node.loaded === false) {
            ensureLoaded(node.key)
        }
    }

    /**
     * 单击选中：选中态只在组件内部维护，同时抛给外部
     * @param node 被点击的节点
     */
    const selectItem = (node: ExplorerFacade.Node): void => {
        setSelectedKey(node.key)
        onSelect?.(node)
    }

    /**
     * 双击打开：目录进入并展开，文件交给外部处理
     * @param node 被双击的节点
     */
    const openItem = (node: ExplorerFacade.Node): void => {
        if (node.kind === 'folder') {
            navigate(node.key)
            return
        }
        onOpen?.(node)
    }

    const openContextMenu = onContextMenu
        ? (node: ExplorerFacade.Node | null, x: number, y: number) => {
            if (node) selectItem(node)
            const currentDir = findNode(roots, path) ?? roots[0] ?? null
            onContextMenu({ node, currentDir, x, y, navigate })
        }
        : undefined

    const proxyData: ExplorerProxyData = {
        view,
        crumbs,
        navRows,
        items,
        totalCount: nodes.length,
        hasMore: nodes.length > visibleNodes.length,
        loading,
        loadMore: () => setDisplayLimit(prev => prev + RENDER_CHUNK),
        query,
        hint: SCOPE_HINT[scope],
        emptyText: loading ? '正在加载目录…' : query.trim() ? '没有匹配项' : EMPTY_TEXT[scope],
        canBack,
        canForward,
        canUp,
        goBack,
        goForward,
        goUp,
        toggleView: () => setView(previous => (previous === 'grid' ? 'list' : 'grid')),
        search: setQuery,
        navigate,
        toggleNav,
        selectItem,
        openItem,
        openContextMenu,
        canUpload: Boolean(onUploadFiles),
        uploadState,
        uploadFiles: handleUploadFiles,
        dismissUpload: () => setUploadState(null)
    }

    return <ExplorerTemplete proxyData={proxyData} />
}

/**
 * 资源管理器弹窗：菜单点「打开工作区 / 打开文件」时按对应范围弹出
 * @param props 确认回调：取消不触发
 * @returns antd Modal 节点
 */
export function ExplorerDialog({ roots = [], onConfirm, onContextMenu, onLoadChildren, onUploadFiles }: ExplorerDialogProps = {}) {
    const open = useAutoRef(() => explorerFacade.isOpen())
    const scope = useAutoRef(() => explorerFacade.scope())
    /// 本次弹窗内最后一次选中 / 进入的节点：只有点「确定」才生效
    const picked = useRef<ExplorerFacade.Node | null>(null)
    /// 上一次的开合状态：每次重新打开时把选中重置到根目录
    const wasOpen = useRef(false)

    /// 打开时默认选中根目录，关闭时清空选择
    useEffect(() => {
        if (!open) {
            wasOpen.current = false
            picked.current = null
            return
        }
        if (wasOpen.current) return
        wasOpen.current = true
        picked.current = roots[0] ?? null
    }, [open, roots])

    /// 确定：先关窗，再把选中的节点交给外部（取消不会走到这里）
    const handleOk = (): void => {
        // 根目录异步到达时可能还没写入选中：目录范围回落到根，直接点确定也能打开
        const node = picked.current ?? (scope === 'folder' ? roots[0] ?? null : null)
        explorerFacade.close()
        if (node) onConfirm?.(node, scope)
    }

    return (
        <Modal
            open={open}
            title={DIALOG_TITLE[scope]}
            width="min(calc(1040px * var(--wb-scale)), 94vw)"
            centered
            closable={false}
            className="explorer-dialog"
            styles={{ body: { padding: 0 } }}
            okText="确定"
            cancelText="取消"
            onOk={handleOk}
            onCancel={() => explorerFacade.close()}
        >
            <div className="explorer-dialog__body">
                <Explorer
                    roots={roots}
                    scope={scope}
                    onSelect={node => {
                        picked.current = node
                    }}
                    onOpen={node => {
                        if (scope === 'folder') return
                        explorerFacade.close()
                        onConfirm?.(node, 'file')
                    }}
                    onNavigate={node => {
                        picked.current = node
                    }}
                    onContextMenu={onContextMenu}
                    onLoadChildren={onLoadChildren}
                    onUploadFiles={onUploadFiles}
                />
            </div>
        </Modal>
    )
}

export type {
    ExplorerApi,
    ExplorerContextEvent,
    ExplorerDialogProps,
    ExplorerFacade,
    ExplorerItem,
    ExplorerNavRow,
    ExplorerProps,
    ExplorerProxyData,
    ExplorerScope,
    ExplorerUploadState,
    ExplorerView
} from './declare'
export { explorerFacade, findNode } from './logic'
export default Explorer
