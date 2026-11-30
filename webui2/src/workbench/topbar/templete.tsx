import type { CSSProperties, ReactElement, ReactNode } from 'react'
import { Dropdown, Tooltip } from 'antd'
import type { MenuProps } from 'antd'
import { Lucide } from '@/components/lucide'
import type { TopbarProps, TopbarProxyData, TopbarSlotFacade } from './declare'
import { STARTUP_ITEMS } from './logic'

/**
 * 顶部栏模板：把视图契约渲染成 ReactNode
 *
 * 四件套中的纯渲染层，不持有状态；开合态由 logic 的 proxyData 提供。
 */
export class TopbarTemplete {

    constructor(
        private readonly props: TopbarProps,
        private readonly proxyData: TopbarProxyData
    ) { }

    render(): ReactNode {
        const { caption } = this.props
        return (
            <header className="top-bar">
                <div className="top-bar__main">
                    {this.proxyData.slots().map(slot => this.slotNode(slot))}
                    {this.badgeRender()}
                </div>
                {caption ? this.chromeRender(caption) : null}
            </header>
        )
    }

    /**
     * 渲染单个插槽：弹性占位槽只出空容器，其余包一层 .top-bar__slot 并写入间距倍数
     * @param slot 插槽描述
     * @returns 插槽节点
     * @private
     */
    private slotNode(slot: TopbarSlotFacade.Slot): ReactElement {
        if (slot.spacer) {
            return <div key={slot.key} className="top-bar__spacer" />
        }
        return (
            <div
                key={slot.key}
                className="top-bar__slot"
                style={{ '--space-before': slot.spaceBefore ?? 1 } as CSSProperties}
            >
                {slot.render ? slot.render() : this.builtinRender(slot.key)}
            </div>
        )
    }

    /**
     * 内置插槽兜底渲染：外部同 key 未给 render 时用它
     * @param key 插槽键
     * @returns 内置块节点；未知 key 出空节点，避免插件拼错键时整条 bar 崩掉
     * @private
     */
    private builtinRender(key: string): ReactElement {
        switch (key) {
            case 'git':
                return this.gitBarRender()
            case 'startup':
                return this.startupGroupRender()
            case 'status':
                return this.statusGroupRender()
            default:
                return <span />
        }
    }

    /**
     * 渲染最右侧的平台标识：铁路图标 + 平台名称
     * @returns 平台标识节点
     * @private
     */
    private badgeRender(): ReactElement {
        return (
            <div className="top-bar__badge" title="中国铁路专用开发平台">
                <svg
                    className="top-bar__badge-icon"
                    viewBox="0 0 1024 1024"
                    xmlns="http://www.w3.org/2000/svg"
                    aria-hidden="true"
                >
                    <path
                        d="M607.51191 58.026667v-10.24a47.786667 47.786667 0 0 0-47.786666-47.786667h-95.573334a47.786667 47.786667 0 0 0-47.786666 47.786667v10.24a443.733333 443.733333 0 0 0-122.88 819.677866l70.621866-78.506666a341.333333 341.333333 0 1 1 295.765334 0l70.690133 78.506666A443.733333 443.733333 0 0 0 607.51191 58.026667z"
                        fill="#DE2810"
                    />
                    <path
                        d="M600.685244 914.056533c-31.163733-7.611733-54.613333-40.686933-54.613334-80.384V655.36a23.893333 23.893333 0 0 1 20.48-23.381333l98.986667-14.165334v-139.946666a68.266667 68.266667 0 0 0-68.266667-68.266667h-170.666666a68.266667 68.266667 0 0 0-68.266667 68.266667v139.946666l98.986667 14.165334a23.893333 23.893333 0 0 1 20.48 23.381333v178.312533c0 39.697067-23.4496 72.772267-54.613334 80.384l-218.453333 52.5312V1024h614.4v-57.412267z"
                        fill="#DE2810"
                    />
                </svg>
                <span>Ropos 中国铁路专版v1.0.0</span>
            </div>
        )
    }

    /**
     * 渲染窗口控制区：缩小 / 缩放 / 关闭，动作交给宿主传入的 caption 执行器
     *
     * 只有桌面外壳传了 caption 才会渲染，手机 / 平板不传则整个尾区不进 DOM。
     * @param caption 窗口控制执行器
     * @returns 窗口控制区节点
     * @private
     */
    private chromeRender(caption: (action: TopbarSlotFacade.WindowAction) => void): ReactElement {
        const btn = (
            icon: string,
            action: TopbarSlotFacade.WindowAction,
            closeStyle: boolean = false
        ): ReactElement => (
            <button
                key={action}
                className={closeStyle ? 'top-bar__chrome-btn top-bar__chrome-btn--close' : 'top-bar__chrome-btn'}
                onClick={() => caption(action)}
            >
                <Lucide icon={icon} />
            </button>
        )

        return (
            <div className="top-bar__chrome">
                {btn('Minus', 'minimize')}
                {btn('Square', 'maximize')}
                {btn('X', 'close', true)}
            </div>
        )
    }

    /**
     * 渲染版本控制块：Git 分支按钮 + 箭头（本轮点击不弹卡片，箭头旋转样式保留）
     * @returns 版本控制块节点
     * @private
     */
    private gitBarRender(): ReactElement {
        return (
            <button className={this.proxyData.gitCls()} onClick={() => this.proxyData.toggleGitCard()}>
                <span>版本控制</span>
                <span className="top-bar__arrow">
                    <Lucide icon="ChevronDown" />
                </span>
            </button>
        )
    }

    /**
     * 渲染启动项组：启动配置选择器（声明式 Dropdown）+ 运行 / 调试 / 更多 图标按钮
     * @returns 启动项组节点
     * @private
     */
    private startupGroupRender(): ReactElement {
        const menu: MenuProps = {
            items: STARTUP_ITEMS.map(item => ({ key: item.key, label: item.label })),
            onClick: ({ key }) => this.proxyData.selectStartup(key)
        }

        const iconBtn = (icon: string): ReactElement => (
            <button key={icon} className="wb-icon-btn">
                <Lucide icon={icon} />
            </button>
        )

        return (
            <div className="top-bar__startup">
                <Dropdown
                    menu={menu}
                    trigger={['click']}
                    placement="bottomLeft"
                    onOpenChange={open => this.proxyData.setStartupOpen(open)}
                >
                    <button className={this.proxyData.startupCls()}>
                        <Lucide icon="Rocket" />
                        <span>{this.proxyData.startupLabel()}</span>
                        <span className="top-bar__startup-arrow">
                            <Lucide icon="ChevronDown" />
                        </span>
                    </button>
                </Dropdown>
                {iconBtn('ChevronRight')}
                {iconBtn('AlertCircle')}
                {iconBtn('Ellipsis')}
            </div>
        )
    }

    /**
     * 渲染状态图标组：通知 / 状态（hover 出文字提示；状态本轮点击不弹卡片）
     * @returns 状态图标组节点
     * @private
     */
    private statusGroupRender(): ReactElement {
        const tooltipBtn = (icon: string, tip: string, onClick?: () => void): ReactElement => (
            <Tooltip key={tip} title={tip} placement="bottomRight">
                <button className="wb-icon-btn top-bar__status-icon" onClick={onClick}>
                    <Lucide icon={icon} />
                </button>
            </Tooltip>
        )

        return (
            <div className="top-bar__status-group">
                {tooltipBtn('Bell', '通知')}
                {tooltipBtn('Circle', '状态', () => this.proxyData.toggleStatusCard())}
            </div>
        )
    }
}
