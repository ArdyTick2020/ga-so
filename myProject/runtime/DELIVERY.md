# propmt-8 交付说明 —— Runtime 四模块（protocol / model / configuration / share）

> 对应任务书 §14 十项交付要求。范围红线：只新增 `runtime/**`、`shares/**` 增补、
> `tsconfig.json` include 一项；`framework2/`（propmt-7 契约产物）零改动。

## 1. 最终目录结构

```
myProject/
├── tsconfig.json                     # include 增加 "runtime"（唯一 tracked 修改）
├── shares/                           # 公共能力（本轮新增 errors，fs-utils 未动）
│   ├── fs-utils.ts                   # 既有，未修改
│   ├── errors.ts                     # ★ 统一异常（提示类/阻断类）
│   └── tests/
│       └── errors.test.ts            # 异常 7 项
└── runtime/
    ├── configuration.keys.ts         # ★ 配置 Key 权威注册表 + validateConfiguration
    ├── configuration.parse.ts        # ★ .agent 配置识别/解析/校验/封装
    ├── protocol/
    │   ├── adapter.ts                # 方言契约（ProviderAdapter/StreamAssembler）+ id/wire 工具
    │   ├── validate.ts               # 协议结构守卫（isMessage/assertModelRequest/parseConversation…）
    │   ├── index.ts                  # 方言注册表（getWireAdapter）+ 公共导出面
    │   └── adapters/
    │       ├── openai-chat.ts        # Chat Completions 方言（服务 openai + deepseek）
    │       └── anthropic-messages.ts # Messages 方言（anthropic）
    ├── model/
    │   ├── provider-registry.ts      # Provider 注册表 + 内置三家定义 + resolveModel
    │   ├── client.ts                 # SDK 客户端初始化/缓存/传输抽象（SDK 类型唯一边界）
    │   ├── call.ts                   # 统一调用入口（能力检查/参数合并/错误映射/流式）
    │   ├── factory.ts                # 配置对象 → 模型句柄（最高层入口）
    │   └── index.ts                  # 公共导出面
    └── tests/
        ├── configuration.test.ts     # 配置 18 项场景矩阵 + 元数据（16 例）
        ├── protocol.test.ts          # 协议 17 例
        ├── model.test.ts             # 模型 13 例（FauxTransport 协议级 Mock）
        ├── model.integration.test.ts # 真实集成（凭证缺失时显式跳过）
        └── mocks/
            └── faux-provider.ts      # 测试专用 faux Provider + 脚本化传输
```

## 2. protocol 模块：职责与调用关系

**职责**（任务书 §三）：framework2 三协议契约的**运行实现**——内部协议 ↔ Provider
wire 格式的双向转换（请求/响应/流式/消息结构/工具关联）、协议结构守卫、异常。
协议本体只在 framework2 定义，本模块不重定义、不扩展；第三方 SDK 类型不进入本层。

- **方言制**：适配器按 wire 方言组织，方言与厂商解耦——
  - `openai-chat`（Chat Completions）：服务 `openai`（developer 角色、
    `max_completion_tokens`、`reasoning_effort`、json_schema 严格结构化输出）与
    `deepseek`（降级 system、`max_tokens`、`reasoning_content` 双向回传）。
  - `anthropic-messages`：服务 `anthropic`（顶层 system、tool_result 合并进 user 轮
    且置块首位、toolChoice 映射 required→any / none→删 tools、`max_tokens` 缺省
    4096、thinking 签名回传、structuredOutput 显式不支持）。
- **信息保全原则**：未知 finish_reason/stop_reason → `other` + 原值入
  providerExtra；畸形工具参数 JSON → 空对象 + 原始串入 providerExtra（不自造数据）；
  thinking 块签名/不透明块原样回传（多轮工具链回放完整性）。
- **流式**：`StreamAssembler` 把 wire 分片累积为 framework2 十种语义事件，终态响应
  权威（usage 仅终态可信）；OpenAI 无 finish_reason 收尾 → interrupted；
  Anthropic 流内 error 事件 → finish 装配 failed 响应。
- **错误**：wire 结构非法 → `PROTOCOL_WIRE_INVALID`（阻断，集成缺陷）；
  方言未注册 → `PROTOCOL_UNKNOWN_DIALECT`；能力方言不支持 →
  `PROTOCOL_UNSUPPORTED_CAPABILITY`（提示类）。

调用关系：`runtime/model/call.ts` → `protocol/index.ts(getWireAdapter)` →
`adapters/*.toWireRequest/fromWireResponse/createStreamAssembler` →
`model/client.ts`（SDK 传输）→ 第三方 LLM API。

## 3. model 模块：职责与调用关系

**职责**（任务书 §四）：模型识别解析（provider:model）→ 注册管理 → 创建初始化 →
统一调用。禁厂商平铺目录（按功能组织：registry/client/call/factory）、禁自行解析
配置（只消费封装对象）、禁暴露 SDK 原始类型（client.ts 是唯一 SDK 类型边界，
对外仅 `ChatTransport` 的 wire JSON 进出）。

| 文件 | 职责 |
| --- | --- |
| provider-registry.ts | Provider 定义注册表（方言/默认端点/Key 环境变量/模型目录）；重复注册抛错；resolveModel 未知 Provider/模型显式报错并列出可用项 |
| client.ts | API Key 解析（配置 → 环境变量 → 阻断报错）、SDK 客户端构造、传输按 (provider, baseURL, Key 指纹) 缓存；TransportFactory 可注入 |
| call.ts | 请求结构校验 → 能力前置检查（工具/结构化输出/图片/推理控制）→ generation 合并（请求级覆盖配置默认）→ 适配 → 传输；第三方 API 异常 → ModelError 映射（401/403→authentication、429→rate_limit、5xx→provider_error…）；流式产出语义事件并以终态收尾 |
| factory.ts | `createModelFromConfiguration(configuration)` —— Agent 启动的唯一模型装配点，fail fast |

调用关系（§8）：`loadAgentConfiguration()`（configuration.parse）→
`createModelFromConfiguration()`（factory）→ `model.call()/stream()`（call）→
`protocol` 适配 → `client.ts` SDK 传输 → 第三方 LLM。

## 4. configuration.keys.ts：全部有效配置 Key

注册表条目八字段：`name / path / type / required / defaultBehavior / constraints /
purpose / extensible(全部 false)`。未知 Key 显式报错（`CONFIG_UNKNOWN_KEY`）并逐字段定位。

| Key | 类型 | 必填 | 缺省行为 | 约束 |
| --- | --- | --- | --- | --- |
| `model` | object | 是 | 缺失即校验失败（无模型无法运行） | 仅允许 provider/id/apiKey/baseURL/params 五个子 Key |
| `model.provider` | string | 是 | 无缺省 | `^[a-z][a-z0-9_-]*$`；注册表按此解析 |
| `model.id` | string | 是 | 无缺省 | 非空（trim 后）；Provider 命名空间内解析 |
| `model.apiKey` | string | 否 | 回退环境变量（deepseek→DEEPSEEK_API_KEY，openai→OPENAI_API_KEY，anthropic→ANTHROPIC_API_KEY）；皆缺则初始化失败 | 非空；敏感信息绝不回显 |
| `model.baseURL` | string | 否 | Provider 注册表默认端点 | 合法 http/https URL |
| `model.params` | object | 否 | 不设置任何生成参数默认值 | 仅允许四个已注册子 Key |
| `model.params.temperature` | number | 否 | Provider 默认采样参数 | 域 [0, 2] |
| `model.params.topP` | number | 否 | Provider 默认采样参数 | 域 (0, 1] |
| `model.params.maxOutputTokens` | number | 否 | Provider 默认；Anthropic 必填场景由 runtime/model 给安全缺省 | 整数 ≥ 1 |
| `model.params.stopSequences` | string[] | 否 | 不附加停止序列 | 1–4 条、每条非空（OpenAI/Anthropic 上限） |

校验错误码：`CONFIG_UNKNOWN_KEY / CONFIG_TYPE_MISMATCH / CONFIG_MISSING_KEY /
CONFIG_OUT_OF_RANGE / CONFIG_INVALID_VALUE / CONFIG_EMPTY_VALUE`，聚合为
`CONFIG_INVALID`；字符串值统一 trim 规范化。

## 5. configuration.parse.ts：解析流程

十四步（§6.6）：`.agent` 目录存在性（**只识别不创建**，缺失 `CONFIG_AGENT_DIR_MISSING`；
路径不是目录 → `CONFIG_AGENT_DIR_NOT_DIRECTORY`）→ 仅扫描 `.agent` **根目录**两个
主配置文件（不递归）→ 同存即冲突（`CONFIG_CONFLICT`）、均缺即 `CONFIG_MISSING` →
读取失败 `CONFIG_READ_FAILURE` → 按扩展名选解析器（`.json` 严格 JSON.parse，注释/
JSONC/JSON5 特性一律失败；`.yml/.yaml` 走 yaml 库；其他扩展名不识别）→ 解析失败
`CONFIG_PARSE_FAILURE` → 顶层非对象 `CONFIG_INVALID_STRUCTURE` → 注册表校验聚合 →
封装统一配置对象。

## 6. 统一配置操作对象的使用方式

```ts
import { loadAgentConfiguration } from "./runtime/configuration.parse.ts";
import { createModelFromConfiguration } from "./runtime/model/factory.ts";

const config = loadAgentConfiguration(process.cwd());   // 失败即抛 AgentError（§6.8 不静默降级）
config.format;            // "json" | "yml"
config.filePath;          // 绝对路径
config.locationDisplay;   // 相对化展示（".agent/agent.config.yml"）
const modelNode = config.getModel();  // 唯一配置节点（本轮范围）：provider/id/apiKey?/baseURL?/params?
const model = createModelFromConfiguration(config);   // → RuntimeModel
const response = await model.call({ requestId, model: { provider, id }, input, tools?, generation? });
for await (const event of model.stream(request)) { /* 十种语义事件，终态权威 */ }
```

## 7. Share 新增公共工具与异常说明

- `shares/errors.ts`（新增）：`AgentError`（module/code/severity/message/hint/
  details/path/aggregateErrors）+ 工厂 `fatal()`/`recoverable()` + 判别
  `isAgentError()` + 统一格式化 `errorMessage()/formatAgentError()`。
- 语义：`fatal` 阻断类（Runtime 无法继续：.agent 缺失、主配置缺失/冲突、
  API Key 缺失、wire 结构非法）；`recoverable` 提示类（用户修复后可重试：
  未知 Key、字段越界、未知模型、方言不支持的能力）。
- 规范：统一格式（头部行 + Hint/Location/Path/Details 缩进列表）；**敏感信息
  不回显**（model.apiKey 值在所有错误路径只出现字段名）。
- `shares/fs-utils.ts`（既有）：本轮零修改。
- 抽取原则（§7.4）：只沉淀两模块真实共用的能力（异常体系），不做预留性工具。

## 8. 实际接入的 Provider 列表

| Provider | wire 方言 | 默认端点 | API Key 环境变量 | 模型目录 |
| --- | --- | --- | --- | --- |
| deepseek | openai-chat | https://api.deepseek.com | DEEPSEEK_API_KEY | deepseek-chat（128K/8K/工具/结构化输出）、deepseek-reasoner（128K/16K/推理分离） |
| openai | openai-chat | https://api.openai.com/v1 | OPENAI_API_KEY | gpt-4o、gpt-4o-mini（128K/16K/多模态） |
| anthropic | anthropic-messages | https://api.anthropic.com | ANTHROPIC_API_KEY | claude-sonnet-4-6、claude-haiku-4-5（200K/64K/inline reasoning） |

新厂商接入路径：复用已有方言 → `registerProvider(定义)` 即可；新 wire 方言 →
实现 `ProviderAdapter + StreamAssembler` 并在 `protocol/index.ts` 注册。

## 9. 测试范围、结果与未覆盖项

**单元/契约测试（tsx --test 直跑，全部通过）**

| 套件 | 用例 | 覆盖 |
| --- | --- | --- |
| shares/tests/errors.test.ts | 7/7 | 异常分类/格式/聚合/敏感信息 |
| runtime/tests/configuration.test.ts | 16/16 | §11.3 十八场景矩阵（含 JSON 严格性/JSONC·JSON5 拒绝/不递归/冲突/缺目录）+ 注册表元数据 |
| runtime/tests/protocol.test.ts | 17/17 | §11.1：三协议契约消费、消息/工具关联、逐方言转换、流式与非流式、异常与边界、信息保全（未知原因/畸形参数/签名回传）、跨方言一致性 |
| runtime/tests/model.test.ts | 13/13 | §11.2：注册/解析/配置传入/实例创建/SDK 初始化/协议遵循/错误映射/流式（FauxTransport 协议级 Mock） |
| runtime/tests/model.integration.test.ts | 1 skipped | 真实集成（见下） |
| framework2/tests/*.test.ts | 44/44 | 契约层回归（零改动确认） |

小计：本轮新增 53 例 + 契约回归 44 例；全仓（含 tools/*.test.mts）运行结果
141 pass / 4 fail / 1 skip——4 fail 全部为 **pfetch 工具既有用例的沙箱环境限制**
（本地回环代理拦截、jsdom 渲染细节；依赖注入补齐 undici/jsdom31/readability 后仍
受 e2b 沙箱网络限制），与本轮新增文件**零导入交集**（已验证 pfetch 测试不引用
runtime/**、shares/errors.ts），不是回归。

**未覆盖的真实集成测试（§14.9 明确列出）**

1. 本沙箱无任何 Provider 凭证（DEEPSEEK_API_KEY/OPENAI_API_KEY/ANTHROPIC_API_KEY
   均未设置）→ 三家的真实 API 全链路用例（model.integration.test.ts 中已实现：
   配置加载 → 创建 → 非流式 + 流式）在凭证就绪后运行即可，当前显式跳过。
2. 因同一原因未真实验证：SDK 客户端真实建连与鉴权、真实 wire 响应的边界字段
   （各厂商 usage 明细字段、新模型未知 finish_reason）——协议层已用规格化 wire
   夹具覆盖，但"线上真实形态"以集成测试为准。
3. tools/pfetch 的 4 例环境性失败如上，不属于本轮模块范围。

## 10. 本轮实际修改的文件清单

**新增（26 文件，+约 3840 行）**
- `shares/errors.ts`、`shares/tests/errors.test.ts`
- `runtime/configuration.keys.ts`、`runtime/configuration.parse.ts`
- `runtime/protocol/adapter.ts`、`validate.ts`、`index.ts`
- `runtime/protocol/adapters/openai-chat.ts`、`anthropic-messages.ts`
- `runtime/model/provider-registry.ts`、`client.ts`、`call.ts`、`factory.ts`、`index.ts`
- `runtime/tests/configuration.test.ts`、`protocol.test.ts`、`model.test.ts`、
  `model.integration.test.ts`、`mocks/faux-provider.ts`
- `runtime/DELIVERY.md`（本文档）

**修改（1 文件）**
- `myProject/tsconfig.json`：include 数组增加 `"runtime"`（无其他改动）。

**未动**：`framework2/**`（16 文件全部零 diff）、`shares/fs-utils.ts`、
`framework/**`、`other/**`、`tools/**`。

## 限制与偏差说明

- 配置操作对象本轮只提供 `getModel()`（model 是唯一已实现节点）；未预留任何
  未来节点的占位访问器（§10.2 最小抽象）。
- Anthropic `max_tokens` 的缺省 4096 与模型目录 `maxOutputTokens` 是两层缺省：
  wire 层安全缺省 4096（API 必填字段），调用层 generation 合并优先请求级/配置级。
- `runtime/protocol` 落地为按方言组织的适配器（openai-chat 单文件服务 openai+deepseek），
  与设计初稿的按厂商分文件不同——方言与厂商解耦后按 wire 形态分文件更准确，
  验收以 framework2 契约消费 + 测试为准。
