/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 通用请求类型契约：后端错误响应与写操作返回值
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

export namespace RequestFacade {

    /// 后端统一响应信封：成功与失败都是这个结构
    export interface Envelope<T = unknown> {
        code: number
        message: string
        data: T
        timestamp: string
    }

    /// 后端统一错误响应体
    export interface ErrorBody {
        message?: string
    }

    /// 写操作统一返回：成功即 ok
    export interface MutationResult {
        ok: boolean
    }
}
