/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器请求逻辑：工作区树响应式缓存、O(1) 节点索引、按需懒加载与 WebSocket 实时磁盘同步
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { onRef } from '@/utils'
import { del, get, http, patch, post, put } from '@/ability/core/request'
import type { RequestFacade } from '@/ability/core/request'
import type { WorkspaceApi } from './declare'

/// 版本号只负责驱动订阅，工作区本体不装箱，避免整棵树被代理包裹
const state = onRef({
    version: 0 as number
})

/// 最近一次拉取的工作区：Explorer 弹窗与侧边栏共用
let workspace: WorkspaceApi.Workspace | null = null

/// O(1) 节点索引表：key → 树节点，避免每次查找遍历整棵树
let nodeIndex = new Map<string, WorkspaceApi.Node>()

/// 正在加载的子目录请求：按目录 key 去重，防止并发重复请求
const pendingChildren = new Map<string, Promise<WorkspaceApi.Node[]>>()

/// 按路径/名称解析过的深层文件缓存（避免重复请求 /workspace/resolve）
const resolvedFileCache = new Map<string, WorkspaceApi.ResolvedFile>()
let cachedWorkspaceFiles: WorkspaceApi.ResolvedFile[] | null = null

/// 是否正在全量拉取
let loading = false
let refreshPending = false

/// 最近一次拉取失败信息，空串表示正常
let error = ''

/// WebSocket 实时监听句柄与重连定时器
let watchSocket: WebSocket | null = null
let watchReconnectTimer: number | null = null
let watchBackoffMs = 1000
let watchStarted = false

/// 工作区变更订阅者：供编辑器在外部磁盘变化时热同步未修改的文件
const changeHandlers = new Set<(event: WorkspaceApi.WorkspaceChangeEvent) => void>()

/**
 * 重建节点索引表
 */
function rebuildIndex(): void {
    const next = new Map<string, WorkspaceApi.Node>()
    if (workspace?.tree) {
        const stack: WorkspaceApi.Node[] = [workspace.tree]
        while (stack.length) {
            const cur = stack.pop()!
            next.set(cur.key, cur)
            if (cur.children?.length) {
                for (let i = cur.children.length - 1; i >= 0; i -= 1) {
                    stack.push(cur.children[i])
                }
            }
        }
    }
    nodeIndex = next
}

/**
 * 通知所有读取过工作区的组件重新渲染
 */
function bump(): void {
    state.version = Number(state.version) + 1
}

/**
 * 计算节点的父目录 key
 */
function parentKeyOf(key: string): string {
    const rootKey = workspace?.rootKey ?? ''
    if (!key || key === rootKey) return rootKey
    const idx = key.lastIndexOf('/')
    return idx > rootKey.length ? key.slice(0, idx) : rootKey
}

/**
 * 把新拉到的目录树与本地已展开/已加载的深层目录合并，避免刷新后展开态闪烁回退
 */
function mergePreservedSubtrees(
    freshNode: WorkspaceApi.Node,
    prevMap: Map<string, WorkspaceApi.Node>,
    preservedLoadedDirs?: Set<string>
): void {
    if (freshNode.kind !== 'folder') return
    const prev = prevMap.get(freshNode.key)
    if (!freshNode.loaded && prev?.loaded) {
        freshNode.children = prev.children
        freshNode.loaded = true
        freshNode.hasChildren = (prev.children?.length ?? 0) > 0
        freshNode.hasSubdirs = prev.children?.some(c => c.kind === 'folder') ?? false
        preservedLoadedDirs?.add(freshNode.key)
        return
    }
    if (freshNode.children?.length) {
        for (const child of freshNode.children) {
            mergePreservedSubtrees(child, prevMap, preservedLoadedDirs)
        }
    }
}

/**
 * 订阅磁盘实时变更事件
 */
export function onWorkspaceChanged(handler: (event: WorkspaceApi.WorkspaceChangeEvent) => void): () => void {
    changeHandlers.add(handler)
    return () => changeHandlers.delete(handler)
}

/**
 * 读取工作区：渲染期读取即建立订阅
 * @returns 工作区，未拉取到为 null
 */
export function readWorkspace(): WorkspaceApi.Workspace | null {
    Number(state.version)
    return workspace
}

/**
 * 读取根节点列表：资源管理器直接消费
 * @returns 根节点数组，未拉取到为空数组
 */
export function readWorkspaceRoots(): WorkspaceApi.Node[] {
    Number(state.version)
    return workspace ? [workspace.tree] : []
}

/**
 * 读取是否正在加载
 * @returns 是否加载中
 */
export function isWorkspaceLoading(): boolean {
    Number(state.version)
    return loading
}

/**
 * 读取最近一次错误
 * @returns 错误信息，正常时为空串
 */
export function readWorkspaceError(): string {
    Number(state.version)
    return error
}

/**
 * 按 key 查找工作区节点（O(1)）：用于恢复上次目录、双击取节点
 * @param key 节点 key
 * @returns 命中的节点，未命中为 null
 */
export function findWorkspaceNode(key: string): WorkspaceApi.Node | null {
    Number(state.version)
    return nodeIndex.get(key) ?? null
}

/**
 * 列出当前已索引的全部文件节点（供 AI 应用选择器快速过滤）
 */
export function listIndexedFiles(): WorkspaceApi.Node[] {
    Number(state.version)
    const files: WorkspaceApi.Node[] = []
    for (const node of nodeIndex.values()) {
        if (node.kind === 'file') files.push(node)
    }
    return files
}

/**
 * 向服务端拉取工作区完整文件清单（包含懒加载尚未展开的深层目录）
 */
export async function fetchWorkspaceFileList(limit = 500): Promise<WorkspaceApi.ResolvedFile[]> {
    if (cachedWorkspaceFiles) return cachedWorkspaceFiles
    const files = await get<WorkspaceApi.ResolvedFile[]>('/workspace/files', {
        params: { limit }
    })
    cachedWorkspaceFiles = files
    return files
}

/**
 * 按路径、后缀或文件名解析真实工作区文件（穿透未展开的懒加载子目录）
 */
export async function resolveWorkspaceFile(rawPath: string): Promise<WorkspaceApi.ResolvedFile | null> {
    const clean = rawPath.trim().replace(/\\/g, '/').replace(/^`+|`+$/g, '').replace(/^\.\//, '')
    if (!clean) return null

    const quickKey = resolveWorkspaceKey(clean)
    const indexed = quickKey ? nodeIndex.get(quickKey) : null
    if (indexed && indexed.kind === 'file') {
        return { key: indexed.key, name: indexed.name, ext: indexed.ext ?? '' }
    }

    const cached = resolvedFileCache.get(clean)
    if (cached) return cached

    // 先直接尝试按相对路径读（O(1)），未命中再请求服务端深层检索
    if (quickKey) {
        try {
            const direct = await get<WorkspaceApi.FileContent>('/file', { params: { path: quickKey } })
            const found: WorkspaceApi.ResolvedFile = {
                key: direct.path,
                name: direct.path.split('/').pop() || direct.path,
                ext: direct.ext
            }
            resolvedFileCache.set(clean, found)
            return found
        } catch {
            // 未命中直接路径，继续深层扫描解析
        }
    }

    try {
        const resolved = await get<WorkspaceApi.ResolvedFile>('/workspace/resolve', {
            params: { path: clean }
        })
        resolvedFileCache.set(clean, resolved)
        return resolved
    } catch {
        return null
    }
}

/**
 * 把路径文本解析为工作区已知或合理的节点 key：
 * 支持相对路径（如 src/app.ts）、带工作区根前缀、或已加载节点中的唯一/首匹配文件名
 */
export function resolveWorkspaceKey(rawPath: string): string {
    const clean = rawPath.trim().replace(/\\/g, '/').replace(/^`+|`+$/g, '').replace(/^\.\//, '')
    if (!clean) return ''
    const rootKey = workspace?.rootKey ?? ''
    if (!rootKey) return clean
    if (clean === rootKey || clean.startsWith(`${rootKey}/`)) return clean
    const embeddedRoot = clean.indexOf(`${rootKey}/`)
    if (embeddedRoot > 0) return clean.slice(embeddedRoot)
    const direct = `${rootKey}/${clean.replace(/^\/+/, '')}`
    if (nodeIndex.has(direct)) return direct
    // 按后缀或文件名匹配已加载节点
    if (!clean.includes('/')) {
        for (const node of nodeIndex.values()) {
            if (node.kind === 'file' && node.name === clean) return node.key
        }
    } else {
        const suffix = `/${clean.replace(/^\/+/, '')}`
        for (const node of nodeIndex.values()) {
            if (node.key.endsWith(suffix)) return node.key
        }
    }
    return direct
}

/**
 * 懒加载某个目录的直接子项：按目录 key 去重并发请求
 * @param key 目录 key
 * @param force 是否强制向后端重拉（用于实时同步和本地修改后刷新）
 */
export async function loadWorkspaceChildren(key: string, force = false): Promise<WorkspaceApi.Node[]> {
    const target = nodeIndex.get(key)
    if (!force && target?.loaded && Array.isArray(target.children)) {
        return target.children
    }
    const existingTask = pendingChildren.get(key)
    if (existingTask && !force) return existingTask

    const task = (async () => {
        try {
            const res = await get<WorkspaceApi.ChildrenResponse>('/workspace/children', {
                params: { path: key }
            })
            const node = nodeIndex.get(key)
            if (node && node.kind === 'folder') {
                const prevMap = new Map<string, WorkspaceApi.Node>()
                for (const oldChild of node.children ?? []) {
                    prevMap.set(oldChild.key, oldChild)
                }
                for (const freshChild of res.children) {
                    mergePreservedSubtrees(freshChild, prevMap)
                }
                node.children = res.children
                node.loaded = true
                node.hasChildren = res.children.length > 0
                node.hasSubdirs = res.children.some(child => child.kind === 'folder')
                rebuildIndex()
                bump()
            }
            return res.children
        } finally {
            pendingChildren.delete(key)
        }
    })()

    pendingChildren.set(key, task)
    return task
}

/**
 * 重新拉取工作区浅层树：合并并发请求，保留已展开深层子目录状态并同步最新内容，完成后通知订阅
 */
export async function refreshWorkspace(depth = 2): Promise<void> {
    if (loading) {
        refreshPending = true
        return
    }
    loading = true
    bump()
    const preservedLoadedDirs = new Set<string>()
    try {
        const next = await get<WorkspaceApi.Workspace>('/workspace', {
            params: { depth }
        })
        const prevMap = new Map(nodeIndex)
        mergePreservedSubtrees(next.tree, prevMap, preservedLoadedDirs)
        workspace = next
        error = ''
        resolvedFileCache.clear()
        cachedWorkspaceFiles = null
        rebuildIndex()
    } catch (cause) {
        error = cause instanceof Error ? cause.message : '读取工作区失败'
    } finally {
        loading = false
        bump()
        if (refreshPending) {
            refreshPending = false
            void refreshWorkspace(depth)
        } else if (preservedLoadedDirs.size > 0) {
            void Promise.all([...preservedLoadedDirs].map(dir => loadWorkspaceChildren(dir, true).catch(() => [])))
        }
    }
}

/**
 * 处理后端 WebSocket 推送的磁盘变动事件：只刷新受影响目录，不重拉整棵大树
 */
async function handleWatchEvent(event: WorkspaceApi.WorkspaceChangeEvent): Promise<void> {
    resolvedFileCache.clear()
    cachedWorkspaceFiles = null
    changeHandlers.forEach(handler => handler(event))

    if (!workspace || event.fullRefresh) {
        await refreshWorkspace()
        return
    }

    const dirsToReload = new Set<string>()
    let dirtyIndex = false

    const candidateDirs = new Set<string>(event.dirs)
    for (const file of event.files) {
        const parent = parentKeyOf(file)
        if (parent) candidateDirs.add(parent)
    }

    for (const dir of candidateDirs) {
        let cur: string | undefined = dir
        let hitLoaded = false
        while (cur) {
            const node = nodeIndex.get(cur)
            if (node && node.kind === 'folder') {
                if (node.loaded) {
                    dirsToReload.add(node.key)
                    hitLoaded = true
                } else {
                    node.hasChildren = true
                    dirtyIndex = true
                }
                break
            }
            if (cur === workspace.rootKey) break
            const nextParent = parentKeyOf(cur)
            if (nextParent === cur) break
            cur = nextParent
        }
        if (!hitLoaded && dir === workspace.rootKey) {
            dirsToReload.add(workspace.rootKey)
        }
    }

    if (dirtyIndex) bump()
    if (dirsToReload.size) {
        await Promise.all([...dirsToReload].map(dir => loadWorkspaceChildren(dir, true).catch(() => [])))
    }
}

/**
 * 建立工作区磁盘实时监听 WebSocket 连接：自动重连 + 窗口聚焦重同步，保障桌面与 Web 视图实时一致
 */
export function connectWorkspaceWatch(): void {
    if (watchStarted) return
    watchStarted = true

    let hasConnectedOnce = false
    let lastFocusSyncAt = 0

    const syncOnResume = () => {
        const now = Date.now()
        if (now - lastFocusSyncAt < 2000) return
        lastFocusSyncAt = now
        if (workspace) void refreshWorkspace()
    }

    const connect = () => {
        if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
        const url = `${proto}//${window.location.host}/api/workspace/ws`
        let ws: WebSocket
        try {
            ws = new WebSocket(url)
        } catch {
            scheduleReconnect()
            return
        }
        watchSocket = ws

        ws.onopen = () => {
            watchBackoffMs = 1000
            if (hasConnectedOnce && workspace) {
                void refreshWorkspace()
            }
            hasConnectedOnce = true
        }

        ws.onmessage = (msgEvent) => {
            try {
                const payload = JSON.parse(String(msgEvent.data)) as WorkspaceApi.WorkspaceChangeEvent | { type?: string }
                if (payload?.type === 'workspace:changed') {
                    void handleWatchEvent(payload as WorkspaceApi.WorkspaceChangeEvent)
                }
            } catch {
                // 忽略异常消息
            }
        }

        ws.onclose = () => {
            if (watchSocket === ws) watchSocket = null
            scheduleReconnect()
        }

        ws.onerror = () => {
            try {
                ws.close()
            } catch {
                // 忽略
            }
        }
    }

    const scheduleReconnect = () => {
        if (watchReconnectTimer !== null) return
        const delay = watchBackoffMs
        watchBackoffMs = Math.min(8000, watchBackoffMs * 2)
        watchReconnectTimer = window.setTimeout(() => {
            watchReconnectTimer = null
            connect()
        }, delay)
    }

    if (typeof window !== 'undefined') {
        window.addEventListener('focus', syncOnResume)
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') syncOnResume()
        })
    }

    connect()
}

/**
 * 读取文件内容
 * @param path 文件节点 key
 * @returns 文件内容
 */
export function readFileContent(path: string): Promise<WorkspaceApi.FileContent> {
    return get<WorkspaceApi.FileContent>('/file', { params: { path } })
}

/**
 * 保存文件内容
 * @param path 文件节点 key
 * @param content 最新文本
 */
export async function writeFileContent(path: string, content: string): Promise<void> {
    await put<RequestFacade.MutationResult>('/file', { path, content })
}

/**
 * 新建文件或目录，成功后局部刷新目标父目录
 * @param input 父目录、名称与类型
 * @returns 新建出的节点
 */
export async function createEntry(input: WorkspaceApi.CreateInput): Promise<WorkspaceApi.Node> {
    const node = await post<WorkspaceApi.Node>('/file', input)
    if (input.parent && nodeIndex.get(input.parent)?.loaded) {
        await loadWorkspaceChildren(input.parent, true)
    } else {
        await refreshWorkspace()
    }
    return node
}

/**
 * 删除文件或目录，成功后局部刷新受影响的父目录
 * @param path 节点 key
 */
export async function deleteEntry(path: string): Promise<void> {
    const parent = parentKeyOf(path)
    await del<RequestFacade.MutationResult>('/file', { params: { path } })
    if (parent && nodeIndex.get(parent)?.loaded) {
        await loadWorkspaceChildren(parent, true)
    } else {
        await refreshWorkspace()
    }
}

/**
 * 重命名文件或目录，成功后局部刷新父目录
 * @param input 原路径与新名称
 */
export async function renameEntry(input: WorkspaceApi.RenameInput): Promise<void> {
    const parent = parentKeyOf(input.path)
    await patch<RequestFacade.MutationResult>('/file', input)
    if (parent && nodeIndex.get(parent)?.loaded) {
        await loadWorkspaceChildren(parent, true)
    } else {
        await refreshWorkspace()
    }
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => window.setTimeout(resolve, ms))
}

/**
 * 上传文件或压缩包到工作区指定目录：
 * - 普通文件直传落盘并局部刷新目标目录；
 * - 压缩包（.zip/.tar/.tar.gz/.tgz）上传后实时轮询解压任务状态直到 done / error，
 *   确保全程展示进度并在完成/出错后立即退出解压状态并刷新目录树。
 */
export async function uploadWorkspaceFiles(
    dirKey: string,
    files: File[],
    extractArchives = true,
    onProgress?: (progress: WorkspaceApi.UploadProgress) => void
): Promise<{ uploaded: number; extractedFiles: number; errors: string[] }> {
    const targetDir = dirKey || workspace?.rootKey || ''
    let uploaded = 0
    let extractedFiles = 0
    const errors: string[] = []

    for (const file of files) {
        try {
            onProgress?.({
                phase: 'uploading',
                fileName: file.name,
                percent: 0
            })

            const response = await http.post<WorkspaceApi.UploadResult>('/workspace/upload', file, {
                headers: { 'Content-Type': 'application/octet-stream' },
                params: {
                    dir: targetDir,
                    name: file.name,
                    extract: extractArchives ? '1' : '0'
                },
                timeout: 300_000,
                onUploadProgress: (evt) => {
                    const total = evt.total || file.size || 1
                    const pct = Math.min(99, Math.max(1, Math.round((evt.loaded / total) * 100)))
                    onProgress?.({
                        phase: 'uploading',
                        fileName: file.name,
                        percent: pct
                    })
                }
            })

            const result = response.data
            if (result.kind === 'archive' && result.taskId) {
                const deadline = Date.now() + 5 * 60_000
                let settled = false
                while (!settled) {
                    if (Date.now() > deadline) {
                        throw new Error(`解压 ${file.name} 超时`)
                    }
                    const status = await get<WorkspaceApi.ArchiveTaskState>('/workspace/upload/status', {
                        params: { id: result.taskId }
                    })
                    if (status.status === 'extracting') {
                        onProgress?.({
                            phase: 'extracting',
                            fileName: file.name,
                            percent: status.percent,
                            extractedEntries: status.extractedEntries,
                            totalEntries: status.totalEntries,
                            currentEntry: status.currentEntry
                        })
                        await sleep(160)
                        continue
                    }
                    if (status.status === 'error') {
                        throw new Error(status.error || `解压 ${file.name} 失败`)
                    }
                    // 终态 done：先刷新工作区目录树再退出解压态
                    extractedFiles += status.createdFiles
                    uploaded += 1
                    settled = true
                    if (targetDir && nodeIndex.get(targetDir)?.loaded) {
                        await loadWorkspaceChildren(targetDir, true)
                    } else {
                        await refreshWorkspace()
                    }
                    onProgress?.({
                        phase: 'done',
                        fileName: file.name,
                        percent: 100,
                        extractedEntries: status.totalEntries,
                        totalEntries: status.totalEntries,
                        createdFiles: status.createdFiles
                    })
                }
            } else {
                uploaded += 1
                if (targetDir && nodeIndex.get(targetDir)?.loaded) {
                    await loadWorkspaceChildren(targetDir, true)
                } else {
                    await refreshWorkspace()
                }
                onProgress?.({
                    phase: 'done',
                    fileName: file.name,
                    percent: 100
                })
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : `上传 ${file.name} 失败`
            errors.push(msg)
            onProgress?.({
                phase: 'error',
                fileName: file.name,
                percent: 0,
                error: msg
            })
        }
    }

    resolvedFileCache.clear()
    cachedWorkspaceFiles = null
    return { uploaded, extractedFiles, errors }
}
