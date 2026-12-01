import { useLayoutEffect, useRef, useState } from 'react'
import { unwatchRef, watchRef } from '@/utils'

/// 订阅宿主：watchRef 需要一个引用容器，真正的依赖收集由 read 完成
const HOST: Record<string, never> = {}

/**
 * 订阅引用并驱动 React 重渲染
 *
 * 依赖收集交给 AutoData 的 watchRef，这里只做两件事：
 * 变化时 setState 触发重渲染，渲染期再调用 read 取最新快照。
 * 用 useLayoutEffect 在首帧绘制与业务 useEffect 之前激活订阅，防止挂载同步更新丢帧。
 *
 * @param read 读取响应式数据的纯函数（只读，不要在这里写状态）
 * @returns 本次渲染的快照
 */
export function useAutoRef<T>(read: () => T): T {
    const [, rerender] = useState(0)
    /// 始终执行最新一次渲染传入的 read，避免闭包读到旧 props
    const readRef = useRef(read)
    readRef.current = read

    useLayoutEffect(() => {
        const tracked = watchRef(HOST, () => readRef.current(), () => rerender(version => version + 1))
        return () => unwatchRef(tracked)
        // 只订阅一次：换 read 通过 readRef 透传
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    return read()
}
