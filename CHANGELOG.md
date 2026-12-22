# 147AI 适配变更记录

## prototype-1 · 2026-12-22

基线：`shanliuling/dsh-image-gen` v0.14.0，提交 `e9e48ebdb32bf749537fd6a7ce1c0e8dadd1978f`。本记录只追踪派生版本，未发布到 npm。

- 增加默认关闭的独立 147AI 视频来源、凭据及只读连接测试。
- 增加 `omni-fast` 单段文生视频、轮询、流式下载与任务存储；禁止自动重试创建。
- 设置页与 Studio 限制可用模型、画幅和时长操作；补充中文与英文提示。
- 新增模拟协议和集成测试。真实计费、浏览器交互及安装升级仍需单独验收。

[使用指南](docs/147ai/usage.md) · [开发与验收](docs/147ai/development.md)
