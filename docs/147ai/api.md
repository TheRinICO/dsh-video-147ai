# 147AI 接口契约（原型 5）

以下是适配器使用的协议子集，不是服务商全部能力的声明。默认根地址 `https://nn.147ai.com/v1`，使用 `Authorization: Bearer <API_KEY>`。凭据仅在服务端解析。

| 方法与路径 | 输入 | 预期响应 |
| --- | --- | --- |
| `GET /models` | 无请求体 | 只读探测；404/405 仅证明可达，401/403 为授权失败 |
| `POST /videos` | omni-fast 使用 multipart/form-data；其他自定义模型沿用 JSON | 优先取公共 `id`，缺失时用 `task_id`，未返回状态时按排队处理 |
| `GET /videos/{id}` | 已编码的上游任务 ID | `status`，可选 `progress`、`aspect_ratio`、`input_mode` |
| `GET /videos/{id}/content` | 同一任务 ID | 视频字节流，不接受 JSON 错误体 |

**创建示例**（非执行命令）：

`model` 默认使用 147AI 配置中的模型 ID，保留大小写。示例不是固定模型，不会因填写其他 ID 而切换到 OpenAI 协议。所填模型须支持同一请求格式。

```text
model=omni-fast
prompt=清晨，海浪漫过礁石
aspect_ratio=9:16
```

### `omni-fast` 单段请求

工具参数 `size` 转成顶层 `aspect_ratio`：`16:9`、`9:16`、`1:1`。未传画幅的直接请求使用 `16:9`；已选的画幅不会被图片方向覆盖。`resolution` 仅在指定 `720p` 或 `1080p` 时发送。其他自定义模型仅支持横竖屏文生；拒绝 `omni-fast-v2v`。不发送 `size`、时长、分镜或自定义附加参数。

| 用法 | 工具字段（图片为本会话的 `{attachmentId}` 引用） | 147AI 表单字段 |
| --- | --- | --- |
| 纯文字 | 无 | 无 |
| 单图参考 | `reference` 或长度为 1 的 `references` | `images[0]` 文件 |
| 多图参考 | `references`，2–5 张 | `images[0]` 至 `images[n-1]`，按序上传文件 |
| 首帧 | `first_frame` | `first_image_url` |
| 首尾帧 | `first_frame` 和 `last_frame` | `first_image_url` 和 `last_image_url` |

以上各行互斥，尾帧不可单独提交。Host 在生成前读取并校验所有 PNG、JPEG 或 WebP 附件，参考图按原始字节与 MIME 上传。首尾帧沿用专用字段和 Data URL 文本；官方表单示例只明确演示了参考图，首尾帧的表单兼容性待上游确认。由 Fetch 设置 multipart 边界，不手写 Content-Type，也不在失败时回退重发。工具不接收任意 URL、文件路径或原始图片数据。草稿、历史与待恢复记录保存附件引用，不保存 Data URL。

**模拟响应**：创建 `{"id":"job","status":"queued"}`，查询完成 `{"id":"job","status":"completed"}`。查询状态按公共 [videoStatus](../../src/video-api.ts) 归一化。失败状态或错误对象终止任务；未知查询状态不视为成功。

分别保存请求画幅、创建或轮询最后一次有效回报及 MP4 实测尺寸。未回传画幅不视为上游已确认；不以服务商回报覆盖请求或实际尺寸。

创建请求不可自动重试。凭据、授权头、原始媒体和用户提示词不应出现在问题报告中。详见[排障](usage.md)。

协议依据：[创建任务](https://147api-nn.apifox.cn/531432859e0) · [图文 JSON](https://147api-nn.apifox.cn/287144735d0.md) · [任务状态](https://147api-nn.apifox.cn/531432860e0.md)。文档与模拟测试不保证真实成片的时长、画幅或清晰度。
