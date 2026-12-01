import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { ConfigProvider, theme as antdTheme } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import App from '@/App'
import { ErrorBoundary } from '@/workbench/error-boundary'
import { readTheme } from '@/ability/core/theme'
import { useAutoRef } from '@/workbench/useAutoRef'
import './assets/index.css'

/**
 * 等比缩放：以 1440x900 为基准，取宽高比例的较小值并夹在 0.8 ~ 1.25
 * 只影响视觉尺寸，不改布局比例，任何像素密度的设备表现一致
 */
function syncScale(): void {
    const ratio = Math.min(window.innerWidth / 1440, window.innerHeight / 900)
    const scale = Math.min(Math.max(ratio, 0.8), 1.25)
    document.documentElement.style.setProperty('--wb-scale', String(scale))
}

syncScale()
window.addEventListener('resize', syncScale)
// 跨显示器拖动或系统 DPI 缩放改变时同步重新测量
let dprMedia: MediaQueryList | null = null
const watchDpr = (): void => {
    if (typeof window.matchMedia !== 'function') return
    dprMedia?.removeEventListener('change', onDprChange)
    dprMedia = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    dprMedia.addEventListener('change', onDprChange, { once: true })
}
const onDprChange = (): void => {
    syncScale()
    watchDpr()
}
watchDpr()

/**
 * 弹层承载层：fixed 定位不参与文档滚动范围计算，
 * antd 弹层挂在这里就不会把页面撑大（见 index.css .wb-popup-layer）
 */
const popupLayer = document.createElement('div')
popupLayer.className = 'wb-popup-layer'
document.body.appendChild(popupLayer)

/**
 * 根节点：订阅主题，深浅色同时切换 antd 算法与页面 token
 * @returns 应用根
 */
function Root() {
    const mode = useAutoRef(() => readTheme())
    return (
        <ConfigProvider
            locale={zhCN}
            getPopupContainer={() => popupLayer}
            theme={{
                algorithm: mode === 'dark' ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
                token: {
                    colorPrimary: '#fa8c16',
                    borderRadius: 6,
                    fontFamily:
                        "'MiSans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif"
                }
            }}
        >
            <ErrorBoundary>
                <BrowserRouter>
                    <App />
                </BrowserRouter>
            </ErrorBoundary>
        </ConfigProvider>
    )
}

createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <Root />
    </StrictMode>
)
