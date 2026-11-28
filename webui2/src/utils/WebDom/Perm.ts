import { ObserverFactory } from './Observer'
import type { ObserverCallbackMap, ObserverConfigMap, ObserverKind, ObserverTargetMap } from './Observer'

/// 方法装饰器：保留被装饰方法的签名
type ObserverDecorator = <T extends Function>(value: T, context: ClassMethodDecoratorContext) => T

export class WebPerm {

    static monitorPerformance<T extends Function>(value: T, context: ClassMethodDecoratorContext): T
    static monitorPerformance(options: PerformanceObserverInit): ObserverDecorator
    static monitorPerformance(
        callback: PerformanceObserverCallback,
        options?: PerformanceObserverInit
    ): ObserverFactory<'performance'>
    /**
     * 监听性能条目，方法式与装饰器式共用同一入口
     * - 方法式：monitorPerformance(callback, options?) → 返回观察者实例
     * - 裸装饰器：@monitorPerformance → 给方法计时，产物为 performance.measure 条目
     * - 带配置装饰器：@monitorPerformance({ type: 'paint' }) → 方法被调用时启动观察，方法体本身即回调
     * @param args 回调 + 配置，或装饰器的 (value, context)，或单独一份配置
     */
    static monitorPerformance(...args: unknown[]): unknown {
        if (typeof args[0] === 'function' && isMethodContext(args[1])) {
            return timeDecorator(args[0] as Function, args[1])
        }
        const [first, second] = args
        /// 方法式调用：函数即回调
        if (typeof first === 'function') {
            const observer = new ObserverFactory('performance', first as PerformanceObserverCallback)
            observer.observer(undefined, second as PerformanceObserverInit | undefined)
            return observer
        }
        /// 带配置的装饰器：先拿到配置，等被装饰时再创建观察者
        return observeDecorator('performance', first as PerformanceObserverInit | undefined)
    }

    static monitorReport<T extends Function>(value: T, context: ClassMethodDecoratorContext): T
    static monitorReport(options: ReportingObserverOptions): ObserverDecorator
    static monitorReport(
        callback: ReportingObserverCallback,
        options?: ReportingObserverOptions
    ): ObserverFactory<'reporting'>
    /**
     * 监听浏览器上报（弃用 API、浏览器干预、崩溃等），方法式与装饰器式共用同一入口
     * - 方法式：monitorReport(callback, options?) → 返回观察者实例
     * - 裸装饰器：@monitorReport → 给方法计时，产物为 performance.measure 条目
     * - 带配置装饰器：@monitorReport({ buffered: true }) → 方法被调用时启动观察，方法体本身即回调
     * @param args 回调 + 配置，或装饰器的 (value, context)，或单独一份配置
     */
    static monitorReport(...args: unknown[]): unknown {
        if (typeof args[0] === 'function' && isMethodContext(args[1])) {
            return timeDecorator(args[0] as Function, args[1])
        }
        const [first, second] = args
        /// 方法式调用：函数即回调
        if (typeof first === 'function') {
            const observer = new ObserverFactory('reporting', first as ReportingObserverCallback)
            observer.observer(undefined, second as ReportingObserverOptions | undefined)
            return observer
        }
        /// 带配置的装饰器：先拿到配置，等被装饰时再创建观察者
        return observeDecorator('reporting', first as ReportingObserverOptions | undefined)
    }
}

/// 第二个参数是方法装饰器上下文（裸装饰器调用）
function isMethodContext(value: unknown): value is ClassMethodDecoratorContext {
    return typeof value === 'object' && value !== null && 'kind' in value && 'name' in value
}

/**
 * 计时装饰器：进入打点、退出度量，不改原方法签名与返回值
 * 耗时以 performance.measure 产出，可再用 monitorPerformance 观察 measure 条目
 * @param value 被装饰的方法
 * @param context 装饰器上下文，取方法名作标记前缀
 * @returns 包装后的方法
 */
function timeDecorator<T extends Function>(value: T, context: ClassMethodDecoratorContext): T {
    const label = `webperm:${String(context.name)}`
    const start = `${label}:start`
    const end = `${label}:end`
    const wrapped = function (this: unknown, ...args: unknown[]) {
        performance.mark(start)
        try {
            return value.apply(this, args)
        } finally {
            performance.mark(end)
            performance.measure(label, start, end)
        }
    }
    return wrapped as unknown as T
}

/**
 * 观察装饰器：方法首次被调用时创建并启动观察者，方法体本身作为回调
 * @param kind 观察者种类
 * @param options 原生配置
 * @returns 方法装饰器
 */
function observeDecorator<K extends ObserverKind>(
    kind: K,
    options?: ObserverConfigMap[K]
): ObserverDecorator {
    return <T extends Function>(value: T, _context: ClassMethodDecoratorContext): T => {
        let observer: ObserverFactory<K> | null = null
        const wrapped = function (this: unknown, ...args: unknown[]) {
            if (!observer) {
                const callback = ((...records: unknown[]) =>
                    value.apply(this, records)) as unknown as ObserverCallbackMap[K]
                observer = new ObserverFactory<K>(kind, callback)
                observer.observer(undefined as ObserverTargetMap[K], options)
            }
            return value.apply(this, args)
        }
        return wrapped as unknown as T
    }
}
