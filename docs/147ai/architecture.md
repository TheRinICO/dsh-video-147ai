# 架构设计

## 设计边界

147AI 复用视频生命周期，不复用其他服务商的请求体。虽然路径与 OpenAI 相近，147AI 使用 `aspect_ratio` 且时长不可指定；直接复用 Google 的参考图能力判断也会引入错误的时长范围。因此将其注册为独立视频来源，不向图片服务商枚举添加成员。

| 层 | 入口 | 职责 |
| --- | --- | --- |
| 配置 | [video-config](../../src/video-config.ts) | `videoChannels['147ai']` 保存模型、地址和凭据引用，`videoSource` 选择来源 |
| 展示 | [Studio](../../src/client/video-studio.tsx)、[计划卡](../../src/client/video-plan-card.tsx) | 按渠道和模型限制可选参数，复用附件导入、预览、确认和历史入口 |
| 素材 | [video-reference](../../src/video-reference.ts) | 工具按会话解析附件；保存草稿只留引用，生成前统一读图，拒绝混用和缺失 |
| 校验 | [video-plan](../../src/video-plan.ts)、[video-tools](../../src/video-tools.ts) | 校验草稿和工具请求；禁止不支持的参数触发付费 |
| 路由 | [video-sources](../../src/video-sources.ts) | 按视频来源构造 API，不借用图片代理或密钥 |
| 协议 | [video-147ai](../../src/video-147ai.ts) | 序列化、状态转换和下载；使用公共 HTTP 层 |
| 持久化 | [video-pending](../../src/video-pending.ts)、[video-store](../../src/video-store.ts) | 暂存已受理任务及保存成片 |

## 任务生命周期

```mermaid
sequenceDiagram
  participant U as Studio / AI 工具
  participant H as Host
  participant A as 147AI
  U->>H: 提示词、画幅、可选分辨率和附件引用
  H->>H: 校验来源、参数与凭据，读完全部附件
  H->>A: POST /videos（仅一次）
  A-->>H: 上游任务 ID
  H->>H: 持久化待完成任务
  loop 直到任务终止或等待超时
    H->>A: GET /videos/{id}
    A-->>H: 状态，可选画幅及输入模式
  end
  opt 任务成功
    H->>A: GET /videos/{id}/content
    A-->>H: 视频流
    H->>H: 校验 MP4 并保存
    H-->>U: 成片引用
  end
```

重启恢复从已有 ID 开始，不重新创建任务。提交响应丢失或保存 ID 前崩溃存在不可恢复窗口；本地防重复提交不保证供应商端恰好执行一次。详见[接口契约](api.md)。
