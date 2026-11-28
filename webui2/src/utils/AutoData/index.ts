import { DataItem, unwatch, type TStype, type DeepSafe } from './DataItem'

/// 响应式引用：创建一个响应式的容器，改属性即触发订阅
export const onRef = <const T extends TStype>(value: T, ...args: any[]): DeepSafe<T> =>
    new DataItem<T>(value, args).handler()

/// 防抖引用：读取函数里用到的引用一变就回调一次（给 React 等外部渲染器用）
export const waitRef = <const T extends TStype>(value: T, ...args: any[]): DeepSafe<T> =>
    new DataItem<T>(value, args).debounce()

/// 节流引用：读取函数里用到的引用一变就回调一次（给 React 等外部渲染器用）
export const paceRef = <const T extends TStype>(value: T, ...args: any[]): DeepSafe<T> =>
    new DataItem<T>(value, args).throttle()

/// 订阅引用：读取函数里用到的引用一变就回调一次（给 React 等外部渲染器用）
export const watchRef = <const T extends TStype>(value: T, ...args: any[]): DeepSafe<T> =>
    new DataItem<T>(value, args).watch()

/// 解绑 watchRef：摘掉订阅，之后引用变化不再回调
export const unwatchRef = (value: unknown): void => unwatch(value)

