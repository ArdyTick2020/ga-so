/**--------------------------------------------
 * @author lyf
 * @since 2026-11-22
 * @description 设置面板入口：对外暴露弹窗组件、门面与打开指令
 * @copyright (c) 2026 ArdyStudio 保留所有设计权利
 *---------------------------------------------*/

import { settingsFacade } from './logic'
import type { SettingsOptions } from './declare'

export { SettingsTemplete as SettingsDialog } from './templete'
export { SettingsRegistry, settingsFacade } from './logic'
export type {
    SettingsCatalogNode,
    SettingsCatalogSection,
    SettingsSearchNode,
    SettingsSearchOption,
    SettingsSlotFacade,
    SettingsOptions
} from './declare'

/**
 * 打开设置面板
 * @param options 目录数据与关闭回调
 */
export function openSettings(options?: SettingsOptions): void {
    settingsFacade.open(options)
}
