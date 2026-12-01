/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description AI 侧栏装配：注册右停靠面板、控制开合，并接收编辑器 / 资源管理器的「加入对话」
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { message, Modal } from 'antd'
import { SidebarRegistry } from '@/workbench/sidebar'
import { ensureRightPanelWidth } from '@/workbench/content'
import { onReferenceToChat, onSelectionToChat } from '../shared/bus'
import { AiChatPanel } from './templete'
import { addReference, addSelectionRef, clearChatHistory, exportChatHistory, toggleSearch } from './logic'

/// 面板 key：与左侧工作区面板共存于顶部区
export const AI_PANEL_KEY = 'editor-ai'

/// 是否已登记，避免重复注册
let registered = false

/// 是否已接上外部「加入对话」事件
let wired = false

/**
 * 接上编辑器与资源管理器的事件：右键「添加到对话」直接落到输入框的胶囊里
 */
function wireExternalActions(): void {
    if (wired) return
    wired = true
    onSelectionToChat(payload => {
        addSelectionRef(payload)
        openAiPanel()
    })
    onReferenceToChat(payload => {
        addReference(payload.path, payload.name, payload.kind)
        openAiPanel()
    })
}

/**
 * 登记 AI 面板：顶部区右停靠，头部提供搜索与关闭
 */
export function registerAiPanel(): void {
    if (registered) return
    registered = true
    wireExternalActions()
    SidebarRegistry.register({
        key: AI_PANEL_KEY,
        region: 'top',
        side: 'right',
        title: 'AI 助手',
        actions: [
            {
                key: 'search',
                icon: 'Search',
                title: '搜索对话',
                onClick: () => toggleSearch()
            },
            {
                key: 'export',
                icon: 'Download',
                title: '导出对话记录 (Markdown)',
                onClick: () => {
                    void exportChatHistory('md')
                        .then(ok => {
                            if (ok) message.success('已导出对话记录（Markdown）')
                            else message.info('暂无可导出的对话记录')
                        })
                        .catch(err => {
                            message.error(err instanceof Error ? err.message : '导出对话记录失败')
                        })
                }
            },
            {
                key: 'clear',
                icon: 'Trash2',
                title: '清空对话历史',
                onClick: () => {
                    Modal.confirm({
                        title: '清空全部对话历史？',
                        content: '将同步清理已保存的会话记录，此操作不可撤销。',
                        okText: '清空',
                        okButtonProps: { danger: true },
                        cancelText: '取消',
                        onOk: () => clearChatHistory()
                    })
                }
            },
            {
                key: 'close',
                icon: 'X',
                title: '关闭',
                onClick: () => closeAiPanel()
            }
        ],
        more: [
            {
                key: 'export-md',
                icon: 'FileText',
                label: '导出对话记录 (.md)',
                onSelect: () => {
                    void exportChatHistory('md')
                        .then(ok => {
                            if (ok) message.success('已导出 Markdown 对话记录')
                            else message.info('暂无可导出的对话记录')
                        })
                        .catch(err => {
                            message.error(err instanceof Error ? err.message : '导出 Markdown 失败')
                        })
                }
            },
            {
                key: 'export-json',
                icon: 'FileCode2',
                label: '导出对话记录 (.json)',
                onSelect: () => {
                    void exportChatHistory('json')
                        .then(ok => {
                            if (ok) message.success('已导出 JSON 对话记录')
                            else message.info('暂无可导出的对话记录')
                        })
                        .catch(err => {
                            message.error(err instanceof Error ? err.message : '导出 JSON 失败')
                        })
                }
            }
        ],
        views: [
            {
                key: 'chat',
                label: '对话',
                title: 'AI 助手',
                render: () => <AiChatPanel />
            }
        ]
    })
}

/**
 * 打开 AI 面板：先登记并补默认宽度（已有拖动宽度则保留），再交给侧栏打开
 */
export function openAiPanel(): void {
    registerAiPanel()
    ensureRightPanelWidth()
    SidebarRegistry.open(AI_PANEL_KEY, 'top')
}

/**
 * 关闭 AI 面板：仅收起面板，宽度变量留给下次打开沿用
 */
export function closeAiPanel(): void {
    SidebarRegistry.close(AI_PANEL_KEY, 'top')
}

/**
 * 开合切换：左侧目录面板头部按钮调用
 */
export function toggleAiPanel(): void {
    if (SidebarRegistry.isOpen(AI_PANEL_KEY, 'top')) closeAiPanel()
    else openAiPanel()
}

/**
 * 查询 AI 面板是否已打开
 * @returns 是否打开
 */
export function isAiPanelOpen(): boolean {
    return SidebarRegistry.isOpen(AI_PANEL_KEY, 'top')
}

export { AiChatPanel } from './templete'
export { addReference, addSelectionRef } from './logic'
