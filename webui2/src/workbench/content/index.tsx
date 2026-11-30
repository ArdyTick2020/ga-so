/**--------------------------------------------
 * @author lyf
 * @since 2026-10-02
 * @description 编辑区主内容框架装配：模板组件 + 文档开合门面暴露；顶部标签栏与正文帧同属本组件
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { MainlandTemplete } from './templete'
import { ContentRegistry, ensureRightPanelWidth, useMainland } from './logic'
import '../style/content.css'

/**
 * 主内容区
 * @returns 主内容区节点
 */
export function Mainland() {
    const data = useMainland()
    return <MainlandTemplete data={data} />
}

export { ContentRegistry, ensureRightPanelWidth }
export type { ContentProxyData, ContentSlotFacade, ContentRenderFactory } from './declare'
export default Mainland
