/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器请求出口：工作区树与文件增删改查统一从这里取
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

export {
    readWorkspace,
    readWorkspaceRoots,
    isWorkspaceLoading,
    readWorkspaceError,
    findWorkspaceNode,
    refreshWorkspace,
    readFileContent,
    writeFileContent,
    createEntry,
    deleteEntry,
    renameEntry
} from './logic'
export type { WorkspaceApi } from './declare'
