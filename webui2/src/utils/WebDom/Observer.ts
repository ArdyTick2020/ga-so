/**--------------------------------------------
 * @description 观察者封装：一个文件收敛浏览器五种原生观察者
 *   mutation     → MutationObserver     监听属性 / 子节点
 *   resize       → ResizeObserver       监听尺寸
 *   intersection → IntersectionObserver 监听进出视口
 *   performance  → PerformanceObserver  监听性能条目
 *   reporting    → ReportingObserver    监听浏览器上报
 * BOM 没有原生观察者，不在此封装，见 Bom.ts
 *---------------------------------------------*/

/// 观察者种类
export type ObserverKind = 'mutation' | 'resize' | 'intersection' | 'performance' | 'reporting'

/// 五种原生观察者实例
export type ObserverType =
    | MutationObserver
    | ResizeObserver
    | IntersectionObserver
    | PerformanceObserver
    | ReportingObserver

/// 每种观察者的观察目标；性能与上报无需目标，传 undefined
export interface ObserverTargetMap {
    mutation: Node
    resize: Element
    intersection: Element
    performance: undefined
    reporting: undefined
}

/// 每种观察者的配置，直接复用原生类型
export interface ObserverConfigMap {
    mutation: MutationObserverInit
    resize: ResizeObserverOptions
    intersection: IntersectionObserverInit
    performance: PerformanceObserverInit
    reporting: ReportingObserverOptions
}

/// 每种观察者的回调
export interface ObserverCallbackMap {
    mutation: MutationCallback
    resize: ResizeObserverCallback
    intersection: IntersectionObserverCallback
    performance: PerformanceObserverCallback
    reporting: ReportingObserverCallback
}

/// 每种观察者 takeRecords 返回的记录类型
export interface ObserverRecordMap {
    mutation: MutationRecord
    resize: ResizeObserverEntry
    intersection: IntersectionObserverEntry
    performance: PerformanceEntry
    reporting: Report
}

export class ObserverFactory<K extends ObserverKind> {
    /// 观察者种类
    readonly kind: K
    private readonly callback: ObserverCallbackMap[K]
    /// 原生实例延迟到 observer() 创建：intersection / reporting 的配置只能走构造函数
    private instance: ObserverType | null = null

    /**
     * 记录种类与回调
     * @param kind 观察者种类
     * @param callback 回调，签名由 kind 推导
     */
    constructor(kind: K, callback: ObserverCallbackMap[K]) {
        this.kind = kind
        this.callback = callback
    }

    /**
     * 开始监听
     * @param target 观察目标；performance / reporting 传 undefined
     * @param options 原生配置，类型由 kind 推导
     */
    observer(target: ObserverTargetMap[K], options?: ObserverConfigMap[K]): void {
        const instance = this.getInstance(options)
        const rawTarget: unknown = target
        const rawOptions: unknown = options
        switch (this.kind) {
            case 'mutation':
                (instance as MutationObserver).observe(
                    rawTarget as Node,
                    rawOptions as MutationObserverInit | undefined
                )
                break
            case 'resize':
                (instance as ResizeObserver).observe(
                    rawTarget as Element,
                    rawOptions as ResizeObserverOptions | undefined
                )
                break
            case 'intersection':
                /// IntersectionObserver 的配置在构造时已消费，这里只接收目标
                (instance as IntersectionObserver).observe(rawTarget as Element)
                break
            case 'performance':
                ObserverFactory.observePerformance(
                    instance as PerformanceObserver,
                    rawOptions as PerformanceObserverInit | undefined
                )
                break
            default:
                /// ReportingObserver 的配置在构造时已消费，observe 无参数
                (instance as ReportingObserver).observe()
                break
        }
    }

    /// 断开监听
    disconnect(): void {
        this.instance?.disconnect()
    }

    /// 取走尚未派发的记录；ResizeObserver 无此能力，返回空数组
    takeRecords(): ObserverRecordMap[K][] {
        const instance = this.instance as unknown as { takeRecords?: () => ObserverRecordMap[K][] }
        return instance?.takeRecords ? instance.takeRecords() : []
    }

    /// 首次监听时创建原生实例；intersection / reporting 需要把配置交给构造函数
    private getInstance(options?: ObserverConfigMap[K]): ObserverType {
        if (!this.instance) {
            this.instance = ObserverFactory.spawn(this.kind, this.callback, options)
        }
        return this.instance
    }

    /**
     * 性能观察：buffered 只认单 type 形式，entryTypes 数组会被浏览器忽略，
     * 因此按类型逐个 observe 才能回读历史条目
     * @param observer 性能观察者实例
     * @param options 性能观察配置
     */
    private static observePerformance(
        observer: PerformanceObserver,
        options: PerformanceObserverInit = { entryTypes: ['paint'] }
    ): void {
        if (options.buffered && options.entryTypes?.length) {
            const { entryTypes, ...rest } = options
            entryTypes.forEach(type => observer.observe({ type, ...rest }))
            return
        }
        observer.observe(options)
    }

    /**
     * 按 kind 创建对应的原生观察者
     * @param kind 观察者种类
     * @param callback 回调，签名由 kind 推导
     * @param options 仅 intersection / reporting 在构造时消费
     * @returns 原生观察者实例
     */
    private static spawn(kind: ObserverKind, callback: unknown, options?: unknown): ObserverType {
        switch (kind) {
            case 'mutation':
                return new MutationObserver(callback as MutationCallback)
            case 'resize':
                return new ResizeObserver(callback as ResizeObserverCallback)
            case 'intersection':
                return new IntersectionObserver(
                    callback as IntersectionObserverCallback,
                    options as IntersectionObserverInit | undefined
                )
            case 'performance':
                return new PerformanceObserver(callback as PerformanceObserverCallback)
            default:
                return new ReportingObserver(
                    callback as ReportingObserverCallback,
                    options as ReportingObserverOptions | undefined
                )
        }
    }
}
