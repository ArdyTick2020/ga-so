/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 通用请求逻辑：axios 实例、错误归一化与 get/post/put/patch/del 封装
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import axios from 'axios'
import type { AxiosRequestConfig } from 'axios'
import type { RequestFacade } from './declare'

/// 全局 axios 实例：所有能力包统一从这里出发，走 vite 的 /api 代理
export const http = axios.create({
    baseURL: '/api',
    timeout: 15000
})

/// 判断响应体是否为后端统一信封
function isEnvelope(body: unknown): body is RequestFacade.Envelope {
    return !!body && typeof body === 'object'
        && typeof (body as RequestFacade.Envelope).code === 'number'
        && 'data' in (body as RequestFacade.Envelope)
}

/**
 * 响应拦截：成功时拆掉统一信封，业务失败与非 2xx 都归一成可直接展示的 Error
 * 拆封后各能力包拿到的仍是原来的业务数据，调用处无需感知信封
 */
http.interceptors.response.use(
    response => {
        const body: unknown = response.data
        if (!isEnvelope(body)) return response
        if (body.code < 200 || body.code >= 300) {
            return Promise.reject(new Error(body.message || '请求失败'))
        }
        response.data = body.data
        return response
    },
    error => {
        const body = error?.response?.data as RequestFacade.ErrorBody | undefined
        const message = body?.message || error?.message || '请求失败'
        return Promise.reject(new Error(message))
    }
)

/**
 * GET 请求
 * @param url 相对 /api 的路径
 * @param config 额外配置（查询串、超时等）
 * @returns 响应体
 */
export async function get<T>(url: string, config?: AxiosRequestConfig): Promise<T> {
    const response = await http.get<T>(url, config)
    return response.data
}

/**
 * POST 请求
 * @param url 相对 /api 的路径
 * @param data 请求体
 * @param config 额外配置
 * @returns 响应体
 */
export async function post<T>(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<T> {
    const response = await http.post<T>(url, data, config)
    return response.data
}

/**
 * PUT 请求
 * @param url 相对 /api 的路径
 * @param data 请求体
 * @param config 额外配置
 * @returns 响应体
 */
export async function put<T>(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<T> {
    const response = await http.put<T>(url, data, config)
    return response.data
}

/**
 * PATCH 请求
 * @param url 相对 /api 的路径
 * @param data 请求体
 * @param config 额外配置
 * @returns 响应体
 */
export async function patch<T>(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<T> {
    const response = await http.patch<T>(url, data, config)
    return response.data
}

/**
 * DELETE 请求
 * @param url 相对 /api 的路径
 * @param config 额外配置（查询串、超时等）
 * @returns 响应体
 */
export async function del<T>(url: string, config?: AxiosRequestConfig): Promise<T> {
    const response = await http.delete<T>(url, config)
    return response.data
}
