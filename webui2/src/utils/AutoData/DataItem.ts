import { dethis, type DeepSafe } from '../_common'
import { reactive, effect, stop, type Scheduler } from './DataProxy'

export type TSPrimitive = string | number | boolean | null | undefined | symbol | bigint;
export type TSBoxed = String | Number | Boolean | Symbol | BigInt;
export type TStype = TSPrimitive | TSBoxed | TSStruct;
export type TSStruct = Record<string, any> | { [key: string]: any } | any[] | readonly any[] | Map<any, any> | Set<any>;
const BOXED_TAGS = new Set(['[object String]', '[object Number]', '[object Boolean]', '[object Symbol]', '[object BigInt]']);

/// watchRef 建立的订阅：按返回的引用实例索引，供 unwatch 解绑
const subscriptions = new WeakMap<object, ReturnType<typeof effect>>()

class DataItem<T extends TStype = TStype> {

    protected _value: T
    protected _args: any[]

    constructor(value: T, args: any[] = []) {
        this._value = value
        this._args = args
    }

    /**
     * 根据具体的类型，挂载对应的方法对象
     * @param value 输入值
     * @returns 输出值
     */
    handler<V extends TStype = T>(value?: V): DeepSafe<V> {
        return this.track(arguments.length === 0 ? this._value : value)
    }

    throttle(): DeepSafe<T> {
        const ms = this._args[0]
        return typeof ms === 'number' && ms > 0 ? this.pace(this._value, ms) : this.handler()
    }

    debounce(): DeepSafe<T> {
        const ms = this._args[0]
        return typeof ms === 'number' && ms > 0 ? this.wait(this._value, ms) : this.handler()
    }

    /**
     * 订阅：读取函数里用到的引用一变就回调一次
     * @param this._args [读取函数, 变化回调]
     * @returns 与 handler 相同的可读写引用，交给 unwatch 解绑
     */
    watch(): DeepSafe<T> {
        const [read, callback] = this._args as [() => any, (() => void)?]
        const tracked = this.track(this._value)
        if (typeof tracked === 'object' && tracked !== null && typeof read === 'function') {
            subscriptions.set(tracked, effect(() => read(), () => callback?.()))
        }
        return tracked
    }

    private track(target: any, scheduler?: Scheduler): any {
        const isBoxed = typeof target === 'object' && target !== null
            && BOXED_TAGS.has(Object.prototype.toString.call(target))
        switch (typeof target) {
            case 'string':
            case 'number':
            case 'boolean':
            case 'bigint':
            case 'symbol':
                return this.inherit(target)
            case 'object':
                if (target === null) return target
                if (isBoxed) return this.inherit(target)
                return this.handleObjectTrack(target, scheduler)
            default:
                return target
        }
    }

    /**
     * 继承原生包装类型的方法，只补一个测试用的 subString 别名（直接指向原生 substring）
     * @param value 输入值
     * @returns 输出值
     */
    private inherit(value: string | number | boolean | bigint | symbol | TSBoxed) {
        const wrapped = Object(value) as any
        if (typeof wrapped.subString !== 'function') {
            Object.defineProperty(wrapped, 'subString', { value: String.prototype.substring })
        }
        if (!wrapped[Symbol.for('nodejs.util.inspect.custom')]) {
            Object.defineProperty(wrapped, Symbol.for('nodejs.util.inspect.custom'), {
                value: () => value
            })
        }
        return wrapped
    }

    
    // 只接收结构体（字典 / 列表 / Map / Set），其他引用类型一律不收
    private handleObjectTrack(value: TSStruct, scheduler?: Scheduler) {
        return dethis(reactive(value as any, scheduler) as any, true)
    }

    // 节流：窗口内只通知一次，尾部补发最后一次
    private pace(value: TStype, ms: number) {
        let last = 0
        let timer: any = null
        const pending = new Set<() => void>()
        const runPending = () => {
            const list = [...pending]
            pending.clear()
            for (const run of list) run()
        }
        const scheduler: Scheduler = (flush) => {
            pending.add(flush)
            const remain = ms - (Date.now() - last)
            if (remain <= 0) {
                last = Date.now()
                if (timer) { clearTimeout(timer); timer = null }
                runPending()
            } else if (!timer) {
                timer = setTimeout(() => {
                    timer = null
                    last = Date.now()
                    runPending()
                }, remain)
            }
        }
        return this.track(value, scheduler)
    }

    // 防抖：停止写入 ms 后才通知最后一次
    private wait(value: TStype, ms: number) {
        let timer: any = null
        const pending = new Set<() => void>()
        const scheduler: Scheduler = (flush) => {
            pending.add(flush)
            if (timer) clearTimeout(timer)
            timer = setTimeout(() => {
                timer = null
                const list = [...pending]
                pending.clear()
                for (const run of list) run()
            }, ms)
        }
        return this.track(value, scheduler)
    }
}

export { DataItem }
export type { DeepSafe }

/**
 * 解绑 watchRef 建立的订阅
 * @param value watchRef 的返回值
 */
export function unwatch(value: unknown): void {
    if (typeof value !== 'object' || value === null) return
    const runner = subscriptions.get(value)
    if (!runner) return
    stop(runner)
    subscriptions.delete(value)
}
