/**
 * index.ts — observability 子工具的目录入口（薄重导出）。
 *
 * Agent 的唯一合法入口是工具群的 ../bin.ts（§3.2）；本文件仅落实
 * propmt-5 §3.1 的子目录组织形态，工厂实现统一位于群级 bin.ts 组装、
 * 领域逻辑在 ../src/*。不经此文件注册任何工具。
 */
export { createObservabilityTool } from "../bin.ts";
