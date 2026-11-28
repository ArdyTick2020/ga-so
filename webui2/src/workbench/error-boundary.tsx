/**--------------------------------------------
 * @author lyf
 * @since 2026-11-25
 * @description 渲染兜底：任何面板异常都不再白屏，直接展示错误摘要便于定位
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'

interface Props {
    children: ReactNode
}

interface State {
    message: string
    stack: string
}

/**
 * 错误边界：捕获子树渲染异常并就地展示
 */
export class ErrorBoundary extends Component<Props, State> {
    state: State = { message: '', stack: '' }

    /**
     * 记录异常信息
     * @param error 异常
     * @returns 新状态
     */
    componentDidCatch(error: Error, info: ErrorInfo): void {
        this.setState({ message: error.message, stack: `${error.stack ?? ''}\n${info.componentStack ?? ''}` })
    }

    /**
     * 渲染子树或错误面板
     * @returns 节点
     */
    render(): ReactNode {
        if (!this.state.message) return this.props.children
        return (
            <div style={{ padding: 24, fontFamily: 'monospace', color: '#cf222e', whiteSpace: 'pre-wrap' }}>
                <div style={{ fontWeight: 700, marginBottom: 8 }}>页面渲染失败：{this.state.message}</div>
                <div style={{ color: '#666', fontSize: 12 }}>{this.state.stack.slice(0, 1200)}</div>
            </div>
        )
    }
}
