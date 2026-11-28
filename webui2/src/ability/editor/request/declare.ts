/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器请求类型契约：工作区树、文件内容与增删改查入参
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
     */
    export interface Node {
        key: string
        name: string
        kind: NodeKind
        ext?: string
        children?: Node[]
    }

    /// 工作区：根标识 + 整棵树
    export interface Workspace {
        rootKey: string
        name: string
        tree: Node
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
}
