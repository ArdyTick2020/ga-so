
type Key = string | symbol
export type Runner = (() => any) & { deps: Set<Runner>[]; scheduler?: (runner: Runner) => void }

const ITERATE_KEY = Symbol('iterate')
const RAW_KEY = Symbol('raw')

let activeEffect: Runner | null = null
const targetMap = new WeakMap<object, Map<Key, Set<Runner>>>()
const proxyCache = new WeakMap<object, object>()
const rawMap = new WeakMap<object, object>()
const schedulerMap = new WeakMap<object, Scheduler>()

export type Scheduler = (flush: () => void) => void

const isObject = (v: unknown): v is object => typeof v === 'object' && v !== null
const unwrapKey = (k: any) => (isObject(k) && rawMap.get(k)) || k

export function isReactive(value: unknown): boolean {
    return isObject(value) && rawMap.has(value)
}

export function toRaw<T>(value: T): T {
    return isObject(value) && rawMap.has(value) ? (rawMap.get(value) as T) : value
}

function track(target: object, key: Key) {
    if (!activeEffect) return
    let deps = targetMap.get(target)
    if (!deps) targetMap.set(target, (deps = new Map()))
    let dep = deps.get(key)
    if (!dep) deps.set(key, (dep = new Set()))
    if (!dep.has(activeEffect)) {
        dep.add(activeEffect)
        activeEffect.deps.push(dep)
    }
}

function trigger(target: object, key: Key) {
    const deps = targetMap.get(target)
    if (!deps) return
    const fire = (dep?: Set<Runner>) => {
        if (!dep) return
        for (const runner of [...dep]) {
            if (runner === activeEffect) continue
            runner.scheduler ? runner.scheduler(runner) : runner()
        }
    }
    fire(deps.get(key))
    if (key !== ITERATE_KEY) fire(deps.get(ITERATE_KEY))
}

function cleanup(runner: Runner) {
    for (const dep of runner.deps) dep.delete(runner)
    runner.deps.length = 0
}

/**
 * 停掉一个 effect / watch：摘除全部依赖，之后不再回调
 * @param runner effect 或 watch 的返回值
 */
export function stop(runner: Runner): void {
    cleanup(runner)
}

export function effect(fn: () => any, scheduler?: (runner: Runner) => void): Runner {
    const runner = (() => {
        cleanup(runner)
        const prev = activeEffect
        activeEffect = runner
        try { return fn() } finally { activeEffect = prev }
    }) as Runner
    runner.deps = []
    if (scheduler) runner.scheduler = scheduler
    runner()
    return runner
}

export interface ComputedRef<T> { readonly value: T }

export function computed<T>(getter: () => T): ComputedRef<T> {
    let cached!: T
    let dirty = true
    const ref = {
        get value() {
            if (dirty) { cached = runner(); dirty = false }
            track(ref, 'value')
            return cached
        },
    } as ComputedRef<T>
    const runner = effect(getter, () => {
        if (!dirty) { dirty = true; trigger(ref, 'value') }
    })
    return ref
}

export function watch<T>(source: () => T, cb: (value: T, oldValue: T | undefined) => void): Runner {
    let oldValue: T | undefined
    let ready = false
    return effect(() => {
        const value = source()
        if (!ready) { ready = true; oldValue = value; return }
        if (!Object.is(value, oldValue)) { cb(value, oldValue); oldValue = value }
    })
}

const deep = (v: any) => (isObject(v) ? reactive(v) : v)

const objectHandlers: ProxyHandler<any> = {
    get(target, key, receiver) {
        if (key === RAW_KEY) return target
        const res = Reflect.get(target, key, receiver)
        if (typeof key === 'symbol') return res
        track(target, key)
        return deep(res)
    },
    set(target, key, value, receiver) {
        const had = Object.prototype.hasOwnProperty.call(target, key)
        const old = target[key]
        const ok = Reflect.set(target, key, value, receiver)
        if (!had) trigger(target, ITERATE_KEY)
        else if (!Object.is(old, value)) {
            const flush = () => trigger(target, key)
            const scheduler = schedulerMap.get(target)
            if (scheduler) scheduler(flush)
            else flush()
        }
        return ok
    },
    deleteProperty(target, key) {
        const had = Object.prototype.hasOwnProperty.call(target, key)
        const ok = Reflect.deleteProperty(target, key)
        if (had) trigger(target, key)
        return ok
    },
    has(target, key) {
        track(target, key)
        return Reflect.has(target, key)
    },
    ownKeys(target) {
        track(target, ITERATE_KEY)
        return Reflect.ownKeys(target)
    },
}

const collectionHandlers: ProxyHandler<any> = {
    get(target, key, receiver) {
        if (key === RAW_KEY) return target
        if (key === 'size') {
            track(target, ITERATE_KEY)
            return Reflect.get(target, key, target)
        }
        if (key === Symbol.iterator || key === 'entries' || key === 'values' || key === 'keys') {
            const isMap = target instanceof Map
            const mode = key === 'keys' || key === 'values' ? key : 'entries'
            return (...args: any[]) => {
                track(target, ITERATE_KEY)
                const iterator = (target as any)[key](...args)
                return {
                    next() {
                        const res = iterator.next()
                        if (res.done) return res
                        if (!isMap) return { value: deep(res.value), done: false }
                        const [k, v] = res.value
                        if (mode === 'keys') return { value: deep(k), done: false }
                        if (mode === 'values') return { value: deep(v), done: false }
                        return { value: [deep(k), deep(v)], done: false }
                    },
                    [Symbol.iterator]() { return this },
                }
            }
        }
        const value = Reflect.get(target, key, target)
        if (typeof value !== 'function') return value
        switch (key) {
            case 'get':
                return (k: any) => { const rk = unwrapKey(k); track(target, rk); return deep((target as any).get(rk)) }
            case 'has':
                return (k: any) => { const rk = unwrapKey(k); track(target, rk); return (target as any).has(rk) }
            case 'set':
                return (k: any, v: any) => { const rk = unwrapKey(k); (target as any).set(rk, v); trigger(target, rk); return receiver }
            case 'add':
                return (v: any) => { if (!(target as any).has(v)) { (target as any).add(v); trigger(target, ITERATE_KEY) } return receiver }
            case 'delete':
                return (k: any) => { const rk = unwrapKey(k); const ok = (target as any).delete(rk); if (ok) trigger(target, rk); return ok }
            case 'clear':
                return () => { if ((target as any).size) { (target as any).clear(); trigger(target, ITERATE_KEY) } }
            case 'forEach':
                return (cb: any, thisArg?: any) => (target as any).forEach((v: any, k: any) => {
                    track(target, unwrapKey(k))
                    cb.call(thisArg, deep(v), deep(k), receiver)
                })
            default:
                return value.bind(target)
        }
    },
}

export function reactive<T extends object>(target: T, scheduler?: Scheduler): T {
    if (scheduler) schedulerMap.set(target, scheduler)
    if (isReactive(target)) return target
    const cached = proxyCache.get(target)
    if (cached) return cached as T
    const proxy = new Proxy(target, target instanceof Map || target instanceof Set ? collectionHandlers : objectHandlers)
    proxyCache.set(target, proxy)
    rawMap.set(proxy, target)
    return proxy as T
}

export class DataProxy<T extends object = Record<string, any>> {
    static readonly reactive = reactive
    static readonly effect = effect
    static readonly computed = computed
    static readonly watch = watch
    static readonly isReactive = isReactive
    static readonly toRaw = toRaw

    readonly state: T

    constructor(initial: T) {
        this.state = reactive(initial)
    }
}