/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 编辑器顶部改动二次确认条：展示待确认文件、增删统计、跨文件/块导航与「确认应用 / 取消应用」
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { useState } from 'react'
import { Modal } from 'antd'
import { useAutoRef } from '@/workbench/useAutoRef'
import { Lucide } from '@/components/lucide'
import { diffStat } from '../shared/diff'
import { openDiffTab } from './diff-tab'
import {
    applyAllStagedEdits,
    discardAllStagedEdits,
    focusStagedFileChange,
    navigateStagedChange,
    readStagedEdits,
    readStagedNavState
} from './logic'
import './review-bar.css'

/**
 * 改动二次确认条：编辑器顶部常驻，有待确认改动时出现
 * @returns 确认条节点
 */
export function ReviewBar() {
    /// 订阅待确认改动与导航游标：版本号变化即重算
    const edits = useAutoRef(() => readStagedEdits())
    const nav = useAutoRef(() => readStagedNavState())
    const [busy, setBusy] = useState(false)

    if (!edits.length) return null

    const stats = edits.reduce((acc, item) => {
        const stat = diffStat(item.before, item.after)
        return { added: acc.added + stat.added, removed: acc.removed + stat.removed }
    }, { added: 0, removed: 0 })

    /**
     * 确认应用：落盘后刷新草稿脏位
     */
    const applyAll = async (): Promise<void> => {
        if (busy) return
        setBusy(true)
        try {
            await applyAllStagedEdits()
        } finally {
            setBusy(false)
        }
    }

    /**
     * 取消应用：单文件直接回滚，多文件弹二次确认防止误点
     */
    const discardAll = (): void => {
        if (edits.length === 1) {
            discardAllStagedEdits()
            return
        }
        Modal.confirm({
            title: '取消应用全部 AI 改动？',
            content: `将回滚 ${edits.length} 个文件到改动前的内容，此操作不可撤销。`,
            okText: '确认取消应用',
            okButtonProps: { danger: true },
            cancelText: '返回',
            onOk: () => {
                discardAllStagedEdits()
            }
        })
    }

    return (
        <div className="editor-review">
            <span className="editor-review__icon">
                <Lucide icon="Sparkles" size="1em" />
            </span>
            <span className="editor-review__label">
                {edits.length === 1
                    ? '待确认改动 · 1 个文件'
                    : <>AI 修改了 <b>{edits.length}</b> 个文件</>}
            </span>
            <span className="editor-review__stat editor-review__stat--add">+{stats.added}</span>
            <span className="editor-review__stat editor-review__stat--del">-{stats.removed}</span>
            {nav.total > 0 ? (
                <span className="editor-review__nav" title="跨文件 / 跨改动块导航">
                    <button
                        type="button"
                        className="editor-review__nav-btn"
                        title="上一处改动"
                        onClick={() => navigateStagedChange(-1)}
                    >
                        <Lucide icon="ChevronUp" size="0.95em" />
                    </button>
                    <span className="editor-review__nav-count">
                        {nav.focusNonce > 0 ? `${nav.activeIndex + 1} / ${nav.total}` : `${nav.total} 处`}
                    </span>
                    <button
                        type="button"
                        className="editor-review__nav-btn"
                        title="下一处改动"
                        onClick={() => navigateStagedChange(1)}
                    >
                        <Lucide icon="ChevronDown" size="0.95em" />
                    </button>
                </span>
            ) : null}
            <span className="editor-review__files">
                {edits.map(edit => {
                    const isActive = nav.focusNonce > 0 && nav.activePath === edit.path
                    return (
                        <button
                            key={edit.path}
                            type="button"
                            className={['editor-review__file', isActive ? 'editor-review__file--active' : ''].filter(Boolean).join(' ')}
                            title={`查看 ${edit.path} 的 Diff 对比`}
                            onClick={() => {
                                focusStagedFileChange(edit.path)
                                openDiffTab({
                                    path: edit.path,
                                    title: edit.title,
                                    before: edit.before,
                                    after: edit.after
                                })
                            }}
                        >
                            <Lucide icon="FileDiff" size="0.95em" />
                            <span className="editor-review__file-name">{edit.title}</span>
                        </button>
                    )
                })}
            </span>
            <span className="editor-review__actions">
                <button type="button" className="editor-review__btn" onClick={discardAll} disabled={busy}>
                    取消应用
                </button>
                <button
                    type="button"
                    className="editor-review__btn editor-review__btn--primary"
                    onClick={() => void applyAll()}
                    disabled={busy}
                >
                    {busy ? '应用中…' : '确认应用'}
                </button>
            </span>
        </div>
    )
}
