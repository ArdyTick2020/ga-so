/**--------------------------------------------
 * @author lyf
 * @since 2026-11-15
 * @description 底部弹出层装配
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import '../style/footer.css'
import { FooterTemplete } from './templete'
import { useFooter } from './logic'

/**
 * 底部弹出层
 * @returns 弹层节点
 */
export function Footer() {
    const data = useFooter()
    return <FooterTemplete data={data} />
}

export type { FooterSlotFacade } from './declare'
export default Footer
