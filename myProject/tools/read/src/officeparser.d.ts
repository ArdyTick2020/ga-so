/**
 * officeparser.d.ts — 可选软依赖 officeparser 的类型占位宣告。
 *
 * officeparser 不在仓库依赖内（体积与传递依赖原因，见 office-read.ts 说明）；
 * 本宣告仅让类型检查器接受动态 import("officeparser")，
 * 运行期未安装时由 office-read.ts 的加载逻辑给出明确错误。
 */
declare module "officeparser";
