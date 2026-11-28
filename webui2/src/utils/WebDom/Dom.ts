import { ObserverFactory } from './Observer'

/// 视口尺寸
export interface ViewportSize {
    width: number
    height: number
}

export class WebDom {

    private static instance: WebDom | null = null
    private constructor() {}

    public static getInstance(): WebDom {
        if (!WebDom.instance) WebDom.instance = new WebDom()
        return WebDom.instance
    }

    /**
     * 监听屏幕尺寸变化：ResizeObserver 盯住文档根元素
     * @param callback 最新视口宽高
     * @returns 观察者实例，不再需要时调用 disconnect()
     */
    public monitorScreenSizeChange(callback: (size: ViewportSize) => void): ObserverFactory<'resize'> {
        const observer = new ObserverFactory('resize', entries => {
            const rect = entries[0]?.contentRect
            if (rect) callback({ width: rect.width, height: rect.height })
        })
        observer.observer(document.documentElement)
        return observer
    }

    /**
     * 监听节点变化：MutationObserver
     * @param target 被观察的节点
     * @param callback 变化回调
     * @param options 原生配置，默认监听属性、子节点与整棵子树
     * @returns 观察者实例，不再需要时调用 disconnect()
     */
    public monitorMutation(
        target: Node,
        callback: MutationCallback,
        options: MutationObserverInit = { attributes: true, childList: true, subtree: true }
    ): ObserverFactory<'mutation'> {
        const observer = new ObserverFactory('mutation', callback)
        observer.observer(target, options)
        return observer
    }

    /**
     * 监听元素进出视口：IntersectionObserver
     * @param target 被观察的元素
     * @param callback 相交回调
     * @param options 原生配置，如 root / rootMargin / threshold
     * @returns 观察者实例，不再需要时调用 disconnect()
     */
    public monitorIntersection(
        target: Element,
        callback: IntersectionObserverCallback,
        options?: IntersectionObserverInit
    ): ObserverFactory<'intersection'> {
        const observer = new ObserverFactory('intersection', callback)
        observer.observer(target, options)
        return observer
    }
}
