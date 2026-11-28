/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 通用请求出口：能力包统一从 core/request 取 http 与快捷方法
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

export { http, get, post, put, patch, del } from './logic'
export type { RequestFacade } from './declare'
