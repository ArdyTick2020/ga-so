/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 设置弹窗渲染：标题栏搜索 + 左侧目录 + 可拖动分隔条 + 右侧内容
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { Fragment } from 'react'
import type { ReactNode } from 'react'
import { AutoComplete, Empty, Modal } from 'antd'
import { Tree } from '@/components/tree'
import { useAutoRef } from '@/workbench/useAutoRef'
import { SettingsRegistry, settingsFacade } from './logic'
import type { SettingsDialogProps } from './declare'
import './style.css'

/// 分隔条上的抓握点数量
const GRIP_DOTS = [0, 1, 2]

/**
 * 内容区：按注册顺序取第一个非空渲染结果
 * @param selectedKey 当前设置项 key
 * @returns 内容节点，未注册时为空
 */
function contentNode(selectedKey: string): ReactNode {
    for (const build of SettingsRegistry.content ?? []) {
        const node = build({ selectedKey })
        if (node) return node
    }
    return null
}

/**
 * 设置弹窗：无注册内容时显示空态，目录默认使用树组件
 * @param props 关闭回调
 * @returns 弹窗节点
 */
export function SettingsTemplete({ onClose }: SettingsDialogProps) {
    const snap = useAutoRef(() => ({
        open: settingsFacade.isOpen(),
        treeData: settingsFacade.treeData(),
        selectedKey: settingsFacade.selectedKey(),
        keyword: settingsFacade.keyword(),
        widthRatio: settingsFacade.widthRatio(),
        searchOptions: settingsFacade.searchOptions()
    }))

    const catalogBuilders = SettingsRegistry.catalog
    const content = contentNode(snap.selectedKey)

    return (
        <Modal
            open={snap.open}
            title={(
                <div className="settings-dialog__title">
                    <span className="settings-dialog__title-text">设置</span>
                    <AutoComplete
                        className="settings-dialog__search"
                        value={snap.keyword}
                        options={snap.searchOptions}
                        placeholder="搜索设置"
                        allowClear
                        notFoundContent={null}
                        onChange={value => settingsFacade.setKeyword(String(value ?? ''))}
                        onSelect={value => settingsFacade.pickSearch(String(value))}
                    />
                </div>
            )}
            footer={null}
            width="min(920px, 94vw)"
            centered
            destroyOnHidden
            className="settings-dialog"
            styles={{ body: { padding: 0, height: 'min(640px, 82vh)', display: 'flex', minHeight: 0 } }}
            onCancel={() => {
                settingsFacade.close()
                onClose?.()
            }}
        >
            <div className="settings-panel">
                {/* 目录区：宽度可拖动，超出滚动 */}
                <div
                    className="settings-panel__catalog"
                    style={{ width: `calc(${snap.widthRatio} * 14px * var(--wb-scale))` }}
                >
                    {catalogBuilders?.length ? catalogBuilders.map((build, index) => (
                        <Fragment key={index}>
                            {build({
                                treeData: snap.treeData,
                                selectedKey: snap.selectedKey,
                                onSelect: settingsFacade.select
                            })}
                        </Fragment>
                    )) : (
                        <Tree
                            treeData={snap.treeData}
                            selectedKey={snap.selectedKey}
                            maxDepth={3}
                            showIndentGuides={false}
                            selectFirstLeaf
                            autoSelectFirst
                            onSelect={settingsFacade.select}
                        />
                    )}
                </div>
                {/* 分隔条 */}
                <div className="settings-panel__resizer" onMouseDown={settingsFacade.startResize}>
                    <span className="settings-panel__grip">
                        {GRIP_DOTS.map(dot => <span key={dot} className="settings-panel__grip-dot" />)}
                    </span>
                </div>
                {/* 内容区：注册项为空时显示空态 */}
                <div className="settings-panel__content">
                    {content ?? (
                        <Empty
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description="暂无可用的设置项"
                        />
                    )}
                </div>
            </div>
        </Modal>
    )
}
