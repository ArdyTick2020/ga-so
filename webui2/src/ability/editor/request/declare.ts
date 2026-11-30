/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器请求类型契约：工作区树、懒加载子项、实时变更与文件增删改查入参
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

export namespace WorkspaceApi {

    /// 节点类型：目录可展开，文件可打开
    export type NodeKind = 'folder' | 'file'

    /**
     * 工作区树节点
     * - {@link key} 节点路径标识，与后端文件路径一一对应
     * - {@link name} 展示名
     * - {@link kind} 目录 / 文件
     * - {@link ext} 扩展名，仅文件有
     * - {@link children} 子节点，仅目录有
     * - {@link loaded} 目录子项是否已加载（false 时展开按需拉取）
     * - {@link hasChildren} 目录是否包含子项
     * - {@link hasSubdirs} 目录是否包含子目录
     */
    export interface Node {
        key: string
        name: string
        kind: NodeKind
        ext?: string
        children?: Node[]
        loaded?: boolean
        hasChildren?: boolean
        hasSubdirs?: boolean
    }

    /// 工作区：根标识 + 浅层树
    export interface Workspace {
        rootKey: string
        name: string
        tree: Node
    }

    /// 单目录懒加载响应
    export interface ChildrenResponse {
        key: string
        children: Node[]
        loaded: true
    }

    /// 服务端 WebSocket 推送的磁盘变更事件
    export interface WorkspaceChangeEvent {
        type: 'workspace:changed'
        dirs: string[]
        files: string[]
        fullRefresh: boolean
        ts: number
    }

    /// 文件内容：path 为节点 key
    export interface FileContent {
        path: string
        ext: string
        content: string
    }

    /// 新建条目入参
    export interface CreateInput {
        parent: string
        name: string
        kind: NodeKind
    }

    /// 重命名入参
    export interface RenameInput {
        path: string
        name: string
    }

    /// 上传结果
    export interface UploadResult {
        ok: boolean
        key: string
        size: number
    }

    /// 解压入参：key 为压缩包节点，target 为目标目录
    export interface ExtractInput {
        key: string
        target: string
    }

    /// 解压结果
    export interface ExtractResult {
        ok: boolean
        target: string
        files: number
    }
}
