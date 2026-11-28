/** 工作区节点类型：目录可展开，文件可打开 */
export type NodeKind = "folder" | "file";

/** 工作区树节点：key 与磁盘路径一一对应 */
export interface WorkspaceNode {
	key: string;
	name: string;
	kind: NodeKind;
	ext?: string;
	children?: WorkspaceNode[];
}

/** 工作区根信息 + 整棵树 */
export interface WorkspaceTree {
	rootKey: string;
	name: string;
	tree: WorkspaceNode;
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
