# framework/orchestration

经职责审计（`FRAMEWORK-RESPONSIBILITY-AUDIT.md`），本层现有代码为具体的运行时
组装根（Agent 实例创建、Provider/模型/MCP/压缩/检查点/提示词模板的装配执行），
已整体迁至 `other/orchestration/`（镜像目录）。

Framework 层未保留组装契约类型：唯一候选 `MiniPiOptions`/`MiniPiRuntime`
直接耦合具体实现类型（ReasonixEngine、TaskCheckpointStore 等），单独保留将形成
Framework→Other 反向依赖或空壳接口（§4.1）。本目录保留以维持四层架构骨架；
后续若出现真正与实现解耦的组装契约，在此层定义。
