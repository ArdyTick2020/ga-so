# framework/access

本层现有代码经职责审计（`FRAMEWORK-RESPONSIBILITY-AUDIT.md`）均为具体实现
（HTTP API 服务、应用入口、子进程入口、单轮生命周期执行），已整体迁至
`other/access/`（镜像目录，保留原有功能与调用关系）。

Framework 层未保留接入契约类型：唯一契约 `AgentApiServer`/`AgentApiServerOptions`
与具体运行时聚合类型 `MiniPiRuntime` 直接耦合，单独保留将形成 Framework→Other
反向依赖或空壳接口（§3.1/§4.1）。本目录保留以维持四层架构骨架；
后续若出现真正与实现解耦的接入协议，在此层定义。
