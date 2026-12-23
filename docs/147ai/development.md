# 开发、测试与发布

## 从干净检出开始

在仓库根目录使用 Node.js 24 和 pnpm 11.7.0。不要依赖已安装的 DSH 插件目录。保留锁文件，避免混入依赖升级。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run typecheck
pnpm exec vitest run tests/147ai-source.spec.ts tests/video-147ai.spec.ts tests/video-generate.spec.ts
pnpm run test --maxWorkers=2
pnpm run build
```

构建会重建 `lib/`。Host 入口为 `lib/index.js`，客户端入口为 `lib/client.js`。生成文件、依赖和本地密钥不提交。编译通过并不意味着当前 DSH 已加载此版本。

## 验收矩阵

| 层面 | 检查方式 | 通过条件 |
| --- | --- | --- |
| 配置 | [来源用例](../../tests/147ai-source.spec.ts) | 默认未启用、独立凭据、来源可选 |
| 协议 | [适配器用例](../../tests/video-147ai.spec.ts) | 请求体使用正确比例；失败不重提；轮询和下载可用 |
| 集成 | [任务用例](../../tests/video-generate.spec.ts) | 本地模拟服务收到一次 POST，查询、下载后保存 MP4 |
| 兼容性 | 完整 Vitest | 检查失败与新增跳过项，不能仅运行新增用例 |
| 本地加载 | `pnpm run test:package`（需系统 tar） | 除包管理器安装外，还要解压同一包并以目录链接加载，在阻止外部 Undici 导入时验证启动、设置和重启 |
| 工作台 | 在隔离测试环境手动切换来源 | 横竖屏可选，不携带旧时长、图片或分镜；切回原渠道功能正常 |

自动化测试不需要真实 API Key。付费联调是单独验收项：事先确认测试额度和请求数量，核对上游任务 ID、账单、实际画幅与播放情况。超时先查原任务。

## 发布与回滚

1. 核对变更记录、上游许可证和仓库差异。运行 `pnpm run pack:check` 与 `pnpm run test:package` 检查打包内容及隔离安装；后者可能需要访问包注册表。不要把 Undici 内部路径留作运行时导入，本地链接可能只解析到宿主的其他版本。验收后用 `npm pack --ignore-scripts` 复用已测试构建。
2. 在独立 DSH 配置环境验收再发布。此分支沿用上游包名与插件标识，不应与原版同时加载；不要直接覆盖已安装目录。
3. 升级前记录原版本、备份配置，并优先等已付费任务完成。回滚时恢复原包与配置，重新加载后核实原渠道。回滚不会取消上游任务。
