/**
 * runtime/model/factory.ts —— 模型创建初始化（最高层入口）。
 *
 * 职责（propmt-8 §4.2）：从 configuration.parse.ts 产出的统一配置对象创建
 * 初始模型实例。Agent 启动流程的唯一模型装配点：
 *
 *   loadAgentConfiguration() → createModelFromConfiguration(config) → model.call/stream
 *
 * - 不重新读取/解析配置文件（消费封装对象，§4.2 禁自解析）；
 * - 传输工厂经 options 透传（测试注入 Fake，见 tests/mocks/）；
 * - 错误语义：配置缺失/未知 Provider/未知模型/API Key 缺失在创建时即暴露
 *   （fail fast），不做延迟初始化。
 */

import type { RuntimeModel, RuntimeModelOptions, ConfigurationLike } from "./call.ts";
import { createRuntimeModel } from "./call.ts";

/**
 * 从统一配置对象创建运行时模型句柄。
 * 参数取 ConfigurationLike 结构最小面：AgentConfiguration 满足之；
 * 其余等价配置操作对象（测试替身）亦可注入。
 */
export function createModelFromConfiguration(configuration: ConfigurationLike, options: RuntimeModelOptions = {}): RuntimeModel {
	return createRuntimeModel(configuration, options);
}
