/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 资源管理器类型契约：节点、导航行、内容条目与渲染素材
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

/// 资源管理器对外暴露的节点契约
export namespace ExplorerFacade {

    /// 节点类型：目录可展开，文件只响应打开
    export type NodeKind = 'folder' | 'file'

    /**
     * 树节点
     * - {@link key} 唯一标识，路径、选中与展开都以它为准
     * - {@link name} 展示名
     * - {@link kind} 目录 / 文件
     * - {@link children} 子节点，目录缺省视为空目录
     * - {@link ext} 扩展名，仅用于按类型区分图标
     */
    export interface Node {
        key: string
        name: string
        kind: NodeKind
        children?: Node[]
        ext?: string
        loaded?: boolean
        hasChildren?: boolean
        hasSubdirs?: boolean
    }
}

/// 显示范围：全部 / 只看文件 / 只看文件夹
export type ExplorerScope = 'all' | 'file' | 'folder'

/// 视图形态：大图标网格 / 明细列表
export type ExplorerView = 'grid' | 'list'

/// 导航栏行：只含目录，展开态与激活态在逻辑层算好
export interface ExplorerNavRow {
    node: ExplorerFacade.Node
    depth: number
    expanded: boolean
    hasChildren: boolean
    active: boolean
}

/// 内容区条目：目录与文件共用，选中态在逻辑层算好
export interface ExplorerItem {
    node: ExplorerFacade.Node
    selected: boolean
}

/// 资源管理器右键上下文事件：右键条目时传入 node；右键目录空白处时 node 为 null，targetDir 为当前目录
export interface ExplorerContextEvent {
    node: ExplorerFacade.Node | null
    currentDir: ExplorerFacade.Node | null
    x: number
    y: number
    navigate: (key: string) => void
}

/**
 * 上传进度状态（支持普通文件与压缩包异步解压进度）
 */
export interface ExplorerUploadState {
    active: boolean
    phase: 'uploading' | 'extracting' | 'done' | 'error'
    fileName: string
    percent: number
    extractedEntries?: number
    totalEntries?: number
    currentEntry?: string
    message?: string
}

/**
 * 组件属性
 * - {@link roots} 根节点，由调用方注入（工作区请求结果）
 * - {@link scope} 显示范围，缺省显示全部
 * - {@link onSelect} 单击选中
 * - {@link onOpen} 双击打开，目录的双击由组件内部进入
 * - {@link onNavigate} 进入目录后回调，后退 / 前进 / 双击 / 面包屑都会触发
 * - {@link onContextMenu} 右键条目前景/空白处触发，由外部挂载新建/重命名/删除/添加到对话菜单
 * - {@link onUploadFiles} 上传文件/压缩包并汇报进度
 */
export interface ExplorerProps {
    roots?: ExplorerFacade.Node[]
    scope?: ExplorerScope
    onSelect?: (node: ExplorerFacade.Node) => void
    onOpen?: (node: ExplorerFacade.Node) => void
    onNavigate?: (node: ExplorerFacade.Node) => void
    onContextMenu?: (event: ExplorerContextEvent) => void
    onLoadChildren?: (key: string) => Promise<unknown> | void
    onUploadFiles?: (
        dirKey: string,
        files: File[],
        onProgress: (state: ExplorerUploadState) => void
    ) => Promise<void>
}

/**
 * 弹窗属性
 * - {@link roots} 根节点，由调用方注入当前工作区
 * - {@link onConfirm} 点击「确定」时回调，带上当前选中的节点与显示范围
 * - {@link onContextMenu} 弹窗内文件树/条目右键菜单回调
 * - {@link onLoadChildren} 目录按需懒加载回调
 * - {@link onUploadFiles} 上传文件/压缩包到当前目录回调
 */
export interface ExplorerDialogProps {
    roots?: ExplorerFacade.Node[]
    onConfirm?: (node: ExplorerFacade.Node, scope: ExplorerScope) => void
    onContextMenu?: (event: ExplorerContextEvent) => void
    onLoadChildren?: (key: string) => Promise<unknown> | void
    onUploadFiles?: ExplorerProps['onUploadFiles']
}

/**
 * 资源管理器门面：供菜单 / 能力包在组件外部开合弹窗
 * - {@link isOpen} 弹窗是否打开，渲染期读取即建立订阅
 * - {@link scope} 当前显示范围
 * - {@link open} 按指定范围打开弹窗
 * - {@link close} 关闭弹窗
 */
export interface ExplorerApi {
    isOpen: () => boolean
    scope: () => ExplorerScope
    open: (scope: ExplorerScope) => void
    close: () => void
}

/**
 * 渲染素材：逻辑层算好导航行、内容条目与交互，模板层只负责拼 JSX
 * - {@link view} 当前视图形态
 * - {@link crumbs} 地址栏面包屑，从根到当前目录
 * - {@link navRows} 左侧导航行
 * - {@link items} 内容区条目
 * - {@link query} 搜索词
 * - {@link hint} 状态栏右侧的范围提示
 * - {@link emptyText} 内容区空状态文案
 * - {@link goBack} / {@link goForward} / {@link goUp} 导航历史
 * - {@link toggleView} 切换大图标 / 列表
 * - {@link search} 更新搜索词
 * - {@link navigate} 进入指定目录
 * - {@link toggleNav} 展开 / 收起导航目录
 * - {@link selectItem} 单击选中条目
 * - {@link openItem} 双击打开条目
 */
export interface ExplorerProxyData {
    view: ExplorerView
    crumbs: ExplorerFacade.Node[]
    navRows: ExplorerNavRow[]
    items: ExplorerItem[]
    totalCount: number
    hasMore: boolean
    loading: boolean
    loadMore: () => void
    query: string
    hint: string
    emptyText: string
    canBack: boolean
    canForward: boolean
    canUp: boolean
    goBack: () => void
    goForward: () => void
    goUp: () => void
    toggleView: () => void
    search: (value: string) => void
    navigate: (key: string) => void
    toggleNav: (node: ExplorerFacade.Node) => void
    selectItem: (node: ExplorerFacade.Node) => void
    openItem: (node: ExplorerFacade.Node) => void
    openContextMenu?: (node: ExplorerFacade.Node | null, x: number, y: number) => void
    canUpload?: boolean
    uploadState?: ExplorerUploadState | null
    uploadFiles?: (files: File[]) => void
    dismissUpload?: () => void
}
