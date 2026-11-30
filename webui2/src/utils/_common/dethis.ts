type DeepObj = Record<string | symbol, any>

const META_KEYS = new Set<PropertyKey>(['valueOf', 'toString', 'toJSON', 'then'])

const boxCache = new Map<string, any>()

function boxPrimitive(value: any): any {
    const key = `${typeof value}:${String(value)}`
    let wrapped = boxCache.get(key)
    if (!wrapped) {
        wrapped = Object(value)
        if (typeof wrapped.subString !== 'function')
            Object.defineProperty(wrapped, 'subString', { value: String.prototype.substring })
        boxCache.set(key, wrapped)
    }
    return wrapped
}

class SentinelProxy {
    constructor(private source: any, private path: (string | symbol)[] = [], private box = false) {}

    private getRawValue() {
        let curr = this.source
        for (const k of this.path) {
            if (curr == null) return undefined
            curr = curr[k]
        }
        return curr
    }

    private sentinel() {
        return new SentinelProxy(null, [], this.box).proxy()
    }

    private enhance(value: any): any {
        if (value == null) return this.sentinel()
        if (typeof value === 'object') return new SentinelProxy(value, [], this.box).proxy()
        return this.box ? boxPrimitive(value) : value
    }

    valueOf() {
        return this.getRawValue()
    }

    toString() {
        const raw = this.getRawValue()
        return raw === undefined ? 'undefined' : String(raw)
    }

    toJSON() {
        return this.getRawValue()
    }

    proxy(): unknown {
        return new Proxy(this, {
            get(target, prop) {
                if (typeof prop === 'string' && META_KEYS.has(prop)) {
                    const fn = Reflect.get(target, prop)
                    return typeof fn === 'function' ? fn.bind(target) : fn
                }
                const raw = target.getRawValue()
                if (typeof prop === 'symbol') {
                    if (raw == null) return prop === Symbol.iterator ? function* () {} : undefined
                    if (prop === Symbol.iterator && typeof raw[prop] === 'function') {
                        return function* () {
                            for (const item of raw[prop]()) yield target.enhance(item)
                        }
                    }
                    const v = raw[prop]
                    return typeof v === 'function' ? v.bind(raw) : v
                }
                if (raw == null) return target.sentinel()
                const next = raw[prop]
                if (typeof next === 'function') return (...args: any[]) => target.enhance(next.apply(raw, args))
                return target.enhance(next)
            },
            set(target, prop, value) {
                const raw = target.getRawValue()
                if (raw == null || typeof raw !== 'object') return false
                raw[prop] = value
                return true
            },
            deleteProperty(target, prop) {
                const raw = target.getRawValue()
                return raw == null || typeof raw !== 'object' ? false : Reflect.deleteProperty(raw, prop)
            },
            has(target, prop) {
                const raw = target.getRawValue()
                return raw == null ? false : Reflect.has(raw, prop)
            },
            ownKeys(target) {
                const raw = target.getRawValue()
                return raw == null || typeof raw !== 'object' ? Reflect.ownKeys(target) : Reflect.ownKeys(raw)
            },
            getOwnPropertyDescriptor(target, prop) {
                const raw = target.getRawValue()
                if (raw == null || typeof raw !== 'object') return Reflect.getOwnPropertyDescriptor(target, prop)
                const desc = Reflect.getOwnPropertyDescriptor(raw, prop)
                return desc ? { ...desc, configurable: true } : undefined
            },
            getPrototypeOf(target) {
                const raw = target.getRawValue()
                return raw != null && typeof raw === 'object' ? Reflect.getPrototypeOf(raw) : Reflect.getPrototypeOf(target)
            },
        })
    }
}

type Nullish = null | undefined
type Primitive = string | number | boolean | bigint | symbol

interface ObjectMembers {
    toString(): string
    toLocaleString(): string
    valueOf(): Object
    hasOwnProperty(v: PropertyKey): boolean
    isPrototypeOf(v: Object): boolean
    propertyIsEnumerable(v: PropertyKey): boolean
    toJSON(): any
}

export type DeepSafe<T> =
    [T] extends [Nullish] ? T :
    [T] extends [Primitive] ? T :
    [T] extends [(...args: any[]) => any] ? T :
    T extends readonly any[] ? { -readonly [K in keyof T]: DeepSafe<T[K]> } :
    T extends object ? { -readonly [K in keyof T]: DeepSafe<T[K]> } & ObjectMembers :
    T

export function dethis<const T extends DeepObj>(source: T, box = false): DeepSafe<T> {
    return new SentinelProxy(source, [], box).proxy() as DeepSafe<T>
}


const test2 = dethis({
    op: {
        ui: [0 ,9 ,7, {
            ytu: [0, {
                op: 90,
                ui: {n: 0}
            }]
        }]
    }
})
const x = [0, 9]
x[0].toExponential
test2.op.ui[0]
test2.op.ui[3].ytu[1].ui.n
test2.op.ui[3].ytu[0]