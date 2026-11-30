/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 编辑器请求出口：工作区树、按需懒加载、实时 WebSocket 监听与文件增删改查统一从这里取
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

export {
    readWorkspace,
    readWorkspaceRoots,
    isWorkspaceLoading,
    readWorkspaceError,
    findWorkspaceNode,
    listIndexedFiles,
    fetchWorkspaceFileList,
    resolveWorkspaceKey,
    resolveWorkspaceFile,
    loadWorkspaceChildren,
    refreshWorkspace,
    connectWorkspaceWatch,
    onWorkspaceChanged,
    readFileContent,
    writeFileContent,
    createEntry,
    deleteEntry,
    renameEntry,
    uploadWorkspaceFiles
} from './logic'
export type { WorkspaceApi } from './declare'
