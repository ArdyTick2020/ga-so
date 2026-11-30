/// <reference types="vite/client" />
import { useEffect, useRef } from 'react'
import type { MouseEvent as ReactMouseEvent, RefObject, TouchEvent as ReactTouchEvent } from 'react'
import { Dropdown, Tooltip } from 'antd'
import type { MenuProps } from 'antd'
import logoUrl from '@/assets/images/imgs@3x.png'
import { Lucide } from '@/components/lucide'
import type {
    SideActivityBarLogoMenuFacade,
    SideActivityBarProxyData,
    SideActivityBarSlotFacade
} from './declare'

/// 省略号按钮的图标名
const OVERFLOW_ICON = 'Ellipsis'
/// 省略号格子的 React key，与用户插槽 key 区分
const OVERFLOW_KEY = '__side-bar-overflow__'
/// 长按判定时长（毫秒），移动端到点即弹菜单
const LONG_PRESS_MS = 500
/// 长按允许的手指抖动（像素），超出即视为滑动并取消
const LONG_PRESS_SLOP = 10
/// 菜单项 key 分隔符：由分组下标与组内下标拼出，点击时反查数据
const MENU_KEY_SEP = ':'

/// 模板层需要的常驻节点引用，逻辑层据此测量容量
export interface SideActivityBarRefs {
    bar: RefObject<HTMLElement | null>
    logo: RefObject<HTMLDivElement | null>
    group: RefObject<HTMLDivElement | null>
}

export interface SideActivityBarTempleteProps {
    proxyData: SideActivityBarProxyData
    refs: SideActivityBarRefs
}

/**
 * 活动栏模板：逻辑层算好可见项与交互，这里只负责拼 JSX
 * @param props 渲染素材与常驻节点引用
 * @returns 活动栏节点
 */
export function SideActivityBarTemplete({ proxyData, refs }: SideActivityBarTempleteProps) {
    const pressTimer = useRef<number | undefined>(undefined)
    const pressOrigin = useRef({ x: 0, y: 0 })
    const longPressed = useRef(false)

    const cancelPress = (): void => {
        if (pressTimer.current !== undefined) {
            window.clearTimeout(pressTimer.current)
            pressTimer.current = undefined
        }
    }

    // 卸载时清掉未触发的长按计时器
    useEffect(() => cancelPress, [])

    // 菜单打开时：点外部或按 Esc 关闭，与原生右键菜单行为一致
    const dataRef = useRef(proxyData)
    dataRef.current = proxyData
    useEffect(() => {
        if (!proxyData.logoMenuOpen) return
        const onPointerDown = (event: PointerEvent): void => {
            const target = event.target as HTMLElement | null
            // 菜单自身与 logo 上的点击不关闭，交给菜单逻辑处理
            if (target?.closest('.side-bar-logo-menu') || target?.closest('.side-bar__logo')) return
            dataRef.current.setLogoMenuOpen(false)
        }
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') dataRef.current.setLogoMenuOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
            document.removeEventListener('pointerdown', onPointerDown, true)
            document.removeEventListener('keydown', onKeyDown, true)
        }
    }, [proxyData.logoMenuOpen])

    const gesture: LogoGesture = {
        onClick: () => {
            if (!proxyData.logoMenuGroups.length) return
            proxyData.setLogoMenuOpen(!proxyData.logoMenuOpen)
        },
        onContextMenu: event => {
            // 没有菜单数据就不接管右键，保留浏览器默认菜单
            if (!proxyData.logoMenuGroups.length) return
            event.preventDefault()
            cancelPress()
            proxyData.setLogoMenuOpen(true)
        },
        onTouchStart: event => {
            if (!proxyData.logoMenuGroups.length) return
            const touch = event.touches[0]
            longPressed.current = false
            pressOrigin.current = { x: touch.clientX, y: touch.clientY }
            cancelPress()
            pressTimer.current = window.setTimeout(() => {
                pressTimer.current = undefined
                longPressed.current = true
                proxyData.setLogoMenuOpen(true)
            }, LONG_PRESS_MS)
        },
        onTouchMove: event => {
            const touch = event.touches[0]
            const movedX = Math.abs(touch.clientX - pressOrigin.current.x)
            const movedY = Math.abs(touch.clientY - pressOrigin.current.y)
            if (movedX > LONG_PRESS_SLOP || movedY > LONG_PRESS_SLOP) cancelPress()
        },
        onTouchEnd: event => {
            cancelPress()
            // 长按已弹菜单：吃掉随后的兼容点击，避免误触图标
            if (longPressed.current) {
                longPressed.current = false
                event.preventDefault()
            }
        },
        onTouchCancel: () => {
            cancelPress()
            longPressed.current = false
        }
    }

    return (
        <aside className="side-bar" ref={refs.bar}>
            {logoRender(refs, proxyData, gesture)}
            {groupRender('top', proxyData, refs)}
            {groupRender('bottom', proxyData, refs)}
        </aside>
    )
}

/// logo 上的手势：左键点击 / 右键 / 长按都只负责开合菜单，定位交给 antd
interface LogoGesture {
    onClick: (event: ReactMouseEvent<HTMLDivElement>) => void
    onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void
    onTouchStart: (event: ReactTouchEvent<HTMLDivElement>) => void
    onTouchMove: (event: ReactTouchEvent<HTMLDivElement>) => void
    onTouchEnd: (event: ReactTouchEvent<HTMLDivElement>) => void
    onTouchCancel: (event: ReactTouchEvent<HTMLDivElement>) => void
}

/**
 * 渲染顶部 logo：右键 / 长按弹出 antd 菜单，菜单项完全由外部数据决定
 * @param refs 常驻节点引用
 * @param proxyData 渲染素材（菜单分组与开合）
 * @param gesture 移动端长按手势
 * @returns logo 节点
 */
function logoRender(
    refs: SideActivityBarRefs,
    proxyData: SideActivityBarProxyData,
    gesture: LogoGesture
) {
    return (
        <Dropdown
            disabled={proxyData.logoMenuGroups.length === 0}
            open={proxyData.logoMenuOpen}
            onOpenChange={proxyData.setLogoMenuOpen}
            trigger={[]}
            placement="bottomLeft"
            classNames={{ root: 'side-bar-logo-menu' }}
            menu={{
                items: logoMenuItems(proxyData.logoMenuGroups),
                onClick: ({ key }) => {
                    const [groupIndex, itemIndex] = String(key).split(MENU_KEY_SEP).map(Number)
                    const item = proxyData.logoMenuGroups[groupIndex]?.items[itemIndex]
                    if (item) proxyData.runLogoMenu(item)
                }
            }}
        >
            <div
                className="side-bar__logo"
                role="button"
                aria-label="Logo menu"
                ref={refs.logo}
                style={{ backgroundImage: `url(${logoUrl})` }}
                {...gesture}
            />
        </Dropdown>
    )
}

/**
 * 分组转 antd 菜单项：组名不渲染，组与组之间插一条分隔线
 * @param groups 按组归类后的菜单项
 * @returns antd Menu 的 items
 */
function logoMenuItems(groups: SideActivityBarLogoMenuFacade.Group[]): MenuProps['items'] {
    const items: NonNullable<MenuProps['items']> = []
    groups.forEach((group, groupIndex) => {
        if (groupIndex > 0) items.push({ type: 'divider' })
        group.items.forEach((item, itemIndex) => {
            items.push({
                key: `${groupIndex}${MENU_KEY_SEP}${itemIndex}`,
                icon: item.icon ? <Lucide icon={item.icon} /> : undefined,
                label: item.shortcut ? (
                    <span className="side-bar-menu__row">
                        <span className="side-bar-menu__label">{item.label}</span>
                        <span className="side-bar-menu__shortcut">{item.shortcut}</span>
                    </span>
                ) : (
                    item.label
                )
            })
        })
    })
    return items
}

/**
 * 渲染一个图标区：顶部区溢出时在末尾补省略号
 * @param region 图标区
 * @param proxyData 渲染素材
 * @param refs 常驻节点引用
 * @returns 图标区节点
 */
function groupRender(
    region: SideActivityBarSlotFacade.Region,
    proxyData: SideActivityBarProxyData,
    refs: SideActivityBarRefs
) {
    const isTop = region === 'top'
    const items = isTop ? proxyData.topItems : proxyData.bottomItems

    return (
        <div
            className={`side-bar__group side-bar__group--${region}`}
            // 顶部组作为测量基准（单格高度 / 区内间距），底部组不用
            ref={isTop ? refs.group : undefined}
        >
            {items.map(slot => itemRender(slot, proxyData, isTop ? 'right' : 'rightBottom'))}
            {isTop && proxyData.topOverflows ? overflowRender(proxyData) : null}
        </div>
    )
}

/**
 * 渲染一个图标按钮格：点击选中、悬浮提示都挂在格子而不是图标上
 * @param slot 插槽
 * @param proxyData 渲染素材
 * @returns 图标格节点
 */
function itemRender(
    slot: SideActivityBarSlotFacade.Slot,
    proxyData: SideActivityBarProxyData,
    placement: 'right' | 'rightBottom'
) {
    return (
        <Tooltip
            key={slot.key}
            title={slot.title ?? slot.key}
            placement={placement}
            open={proxyData.tipKey === slot.key}
        >
            <div
                className={proxyData.itemCls(slot)}
                onClick={() => proxyData.select(slot)}
                onMouseEnter={() => proxyData.showTip(slot)}
                onMouseLeave={() => proxyData.hideTip()}
            >
                <Lucide icon={slot.icon} className="side-bar__item" />
            </div>
        </Tooltip>
    )
}

/**
 * 渲染省略号按钮格：下拉菜单里装着被折叠的插槽
 * @param proxyData 渲染素材
 * @returns 省略号格节点
 */
function overflowRender(proxyData: SideActivityBarProxyData) {
    const cellCls = proxyData.overflowActive
        ? 'side-bar__cell side-bar__cell--active'
        : 'side-bar__cell'

    return (
        <Dropdown
            key={OVERFLOW_KEY}
            open={proxyData.overflowOpen}
            onOpenChange={proxyData.setOverflowOpen}
            trigger={['click']}
            placement="bottomLeft"
            menu={{
                items: proxyData.overflowItems.map(slot => ({
                    key: slot.key,
                    icon: <Lucide icon={slot.icon} />,
                    label: slot.title ?? slot.key
                })),
                onClick: ({ key }) => {
                    const slot = proxyData.overflowItems.find(entry => entry.key === key)
                    if (slot) proxyData.select(slot)
                }
            }}
        >
            <div className={cellCls}>
                <Lucide icon={OVERFLOW_ICON} className="side-bar__item" />
            </div>
        </Dropdown>
    )
}
