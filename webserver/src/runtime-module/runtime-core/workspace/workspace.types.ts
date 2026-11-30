/** 工作区节点类型：目录可展开，文件可打开 */
export type NodeKind = "folder" | "file";

/** 工作区树节点：key 与磁盘路径一一对应，支持按需懒加载 */
export interface WorkspaceNode {
	key: string;
	name: string;
	kind: NodeKind;
	ext?: string;
	children?: WorkspaceNode[];
	/** 目录子节点是否已加载（false 时前端展开按需拉取） */
	loaded?: boolean;
	/** 目录是否包含非忽略子项（用于显示展开箭头） */
	hasChildren?: boolean;
	/** 目录是否包含非忽略子目录（用于资源管理器左侧导航栏箭头） */
	hasSubdirs?: boolean;
}

/** 工作区根信息 + 目录树 */
export interface WorkspaceTree {
	rootKey: string;
	name: string;
	tree: WorkspaceNode;
}

/** 单目录懒加载响应 */
export interface WorkspaceChildrenResponse {
	key: string;
	children: WorkspaceNode[];
	loaded: true;
}

/** 文件内容响应 */
export interface FileContent {
	path: string;
	ext: string;
	content: string;
}

/** 保存文件入参 */
export interface WriteFileBody {
	path?: string;
	content?: string;
}

/** 新建条目入参 */
export interface CreateEntryBody {
	parent?: string;
	name?: string;
	kind?: NodeKind;
}

/** 重命名入参 */
export interface RenameBody {
	path?: string;
	name?: string;
}

/** 路径索引解析结果 */
export interface ResolvedWorkspaceFile {
	key: string;
	name: string;
	ext: string;
}

