/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器请求逻辑：工作区树响应式缓存与文件增删改查
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { onRef } from '@/utils'
import { del, get, patch, post, put } from '@/ability/core/request'
import type { RequestFacade } from '@/ability/core/request'
import type { WorkspaceApi } from './declare'

/// 版本号只负责驱动订阅，工作区本体不装箱，避免整棵树被代理包裹
const state = onRef({
    version: 0 as number
})

/// 最近一次拉取的工作区：Explorer 弹窗与侧边栏共用
let workspace: WorkspaceApi.Workspace | null = null

/// 是否正在拉取
let loading = false

/// 最近一次拉取失败信息，空串表示正常
let error = ''

/**
 * 通知所有读取过工作区的组件重新渲染
 */
function bump(): void {
    state.version = Number(state.version) + 1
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
 * 按 key 查找工作区节点：用于恢复上次目录、双击取节点
 * @param key 节点 key
 * @returns 命中的节点，未命中为 null
 */
export function findWorkspaceNode(key: string): WorkspaceApi.Node | null {
    Number(state.version)
    if (!workspace) return null
    const walk = (nodes: WorkspaceApi.Node[]): WorkspaceApi.Node | null => {
        for (const node of nodes) {
            if (node.key === key) return node
            const hit = node.children ? walk(node.children) : null
            if (hit) return hit
        }
        return null
    }
    return walk([workspace.tree])
}

/**
 * 重新拉取工作区树：合并并发请求，完成后通知订阅
 */
export async function refreshWorkspace(): Promise<void> {
    if (loading) return
    loading = true
    bump()
    try {
        workspace = await get<WorkspaceApi.Workspace>('/workspace')
        error = ''
    } catch (cause) {
        error = cause instanceof Error ? cause.message : '读取工作区失败'
    } finally {
        loading = false
        bump()
    }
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
 * 新建文件或目录，成功后刷新工作区树
 * @param input 父目录、名称与类型
 * @returns 新建出的节点
 */
export async function createEntry(input: WorkspaceApi.CreateInput): Promise<WorkspaceApi.Node> {
    const node = await post<WorkspaceApi.Node>('/file', input)
    await refreshWorkspace()
    return node
}

/**
 * 删除文件或目录，成功后刷新工作区树
 * @param path 节点 key
 */
export async function deleteEntry(path: string): Promise<void> {
    await del<RequestFacade.MutationResult>('/file', { params: { path } })
    await refreshWorkspace()
}

/**
 * 重命名文件或目录，成功后刷新工作区树
 * @param input 原路径与新名称
 */
export async function renameEntry(input: WorkspaceApi.RenameInput): Promise<void> {
    await patch<RequestFacade.MutationResult>('/file', input)
    await refreshWorkspace()
}
