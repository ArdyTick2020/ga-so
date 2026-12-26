/**
 * runtime/model 公共入口 —— 统一导出面。
 *
 * 对外暴露（§4.2 五项职责的公共 API）：
 * - createModelFromConfiguration：从配置对象创建模型（最高层入口）；
 * - createRuntimeModel / RuntimeModel：配置操作对象注入形态与调用入口；
 * - Provider 注册表：registerProvider / getProviderDefinition / listProviders / resolveModel；
 * - 传输注入类型（测试扩展点）；SDK 类型不在此导出（§3.4 禁止外溢）。
 */

export { createModelFromConfiguration } from "./factory.ts";
export { createRuntimeModel, type RuntimeModel, type RuntimeModelOptions, type ConfigurationLike } from "./call.ts";
export { registerProvider, getProviderDefinition, listProviders, resolveModel, type ProviderDefinition } from "./provider-registry.ts";
export { cachedTransport, resolveApiKey, createSdkTransport, type ChatTransport, type TransportFactory } from "./client.ts";
