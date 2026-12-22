# 147AI 接口契约（原型 1）

以下是适配器使用的协议子集，不是服务商全部能力的声明。默认根地址 `https://nn.147ai.com/v1`，使用 `Authorization: Bearer <API_KEY>`。凭据仅在服务端解析。

| 方法与路径 | 输入 | 预期响应 |
| --- | --- | --- |
| `GET /models` | 无请求体 | 只读探测；404/405 仅证明可达，401/403 为授权失败 |
| `POST /videos` | 下例 JSON | 含 `id` 的对象，未返回状态时按排队处理 |
| `GET /videos/{id}` | 已编码的上游任务 ID | `status`，可选数字 `progress` |
| `GET /videos/{id}/content` | 同一任务 ID | 视频字节流，不接受 JSON 错误体 |

**创建示例**（非执行命令）：

`model` 默认使用 147AI 配置中的模型 ID，保留大小写。示例不是固定模型，不会因填写其他 ID 而切换到 OpenAI 协议。所填模型须支持同一请求格式。

```json
{"model":"omni-fast","prompt":"清晨，海浪漫过礁石","aspect_ratio":"16:9"}
```

工具参数 `size` 在适配层转换为 `aspect_ratio`，未给出比例时适配器使用 `16:9`。不向上游发送 `size`、`seconds` 或自定义附加参数。底层预留单图 `images` 序列化，但产品入口暂不接受参考图。

**模拟响应**：创建 `{"id":"job","status":"queued"}`，查询完成 `{"id":"job","status":"completed"}`。查询状态按公共 [videoStatus](../../src/video-api.ts) 归一化。失败状态或错误对象终止任务；未知查询状态不视为成功。

创建请求不可自动重试。凭据、授权头、原始媒体和用户提示词不应出现在问题报告中。详见[排障](usage.md)。
