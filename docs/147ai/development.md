# 开发、测试与发布

## 从干净检出开始

在仓库根目录使用 Node.js 24 和 pnpm 11.7.0。不要依赖已安装的 DSH 插件目录。保留锁文件，避免混入依赖升级。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run typecheck
pnpm exec vitest run tests/147ai-source.spec.ts tests/video-147ai.spec.ts tests/147ai-plans.spec.ts tests/147ai-studio.spec.ts tests/video-generate.spec.ts
pnpm run test --maxWorkers=2
pnpm run build
```

构建会重建 `lib/`。Host 入口为 `lib/index.js`，客户端入口为 `lib/client.js`。生成文件不提交到源码分支，依赖目录和本地密钥不提交到任何分支。编译通过并不意味着当前 DSH 已加载此版本。

## 验收矩阵

| 层面 | 检查方式 | 通过条件 |
| --- | --- | --- |
| 配置 | [来源用例](../../tests/147ai-source.spec.ts) | 默认未启用、独立凭据、来源可选 |
| 协议 | [适配器用例](../../tests/video-147ai.spec.ts) | 请求体使用正确比例；失败不重提；轮询和下载可用 |
| 集成 | [任务用例](../../tests/video-generate.spec.ts) | 本地模拟服务只收到一次 POST；下载失败后原任务恢复；区分请求、上游报告和 MP4 宽高 |
| 草稿与工具 | [计划用例](../../tests/147ai-plans.spec.ts) | 保留素材顺序和分辨率；拒绝混用、错误会话、草稿版本或渠道绑定变化 |
| 历史与切换 | [工作台状态用例](../../tests/147ai-studio.spec.ts) | 新增、删除、切换、复用不篡改原请求；缺失的上游画幅不猜测 |
| 兼容性 | 完整 Vitest | 检查失败与新增跳过项，不能仅运行新增用例 |
| 本地加载 | `pnpm run test:package`（需系统 tar） | 除包管理器安装外，还要解压同一包并以目录链接加载，在阻止外部 Undici 导入时验证启动、设置和重启 |
| 工作台 | 在隔离测试环境手动切换来源 | `omni-fast` 三种画幅与两档分辨率可选；检查单图、多图、首尾帧、聊天确认卡和切换撤销；原渠道正常 |

自动化测试不需要真实 API Key。付费联调是单独验收项：事先确认测试额度和请求数量，核对上游任务 ID、账单、实际画幅与播放情况。超时先查原任务。

## 发布与回滚

1. 核对变更记录、上游许可证和仓库差异。运行 `pnpm run pack:check` 与 `pnpm run test:package` 检查打包内容及隔离安装；后者可能需要访问包注册表。不要把 Undici 内部路径留作运行时导入，本地链接可能只解析到宿主的其他版本。验收后用 `npm pack --ignore-scripts` 复用已测试构建。
2. 在独立 DSH 配置环境验收再发布。此分支沿用上游包名与插件标识，不应与原版同时加载；不要直接覆盖已安装目录。
3. 升级前记录原版本、备份配置，并优先等已付费任务完成。回滚时恢复原包与配置，重新加载后核实原渠道。回滚不会取消上游任务。

## GitHub 预编译分支

通过上面的验收后运行 `node scripts/stage-install.mjs`。脚本只在 `dist-147ai` 下新建一个目录，不联网、不改 Git 分支。它保留双端入口、插件声明、许可和必要资源，剔除源码构建脚本与开发依赖。核对输出后只把目录内容提交到独立的 `install` 分支；更新时从远端该分支快进，不强推。不要使用源码标签代替预编译提交。

用隔离的 `DSH_HOME`、空的用户目录和无凭据环境，分别从 GitHub Release 的 `.tgz` 直链及 `#install` 分支安装，检查组合包及设置重启。对照本地已验证构建的两个 JS 文件，确保实际安装的代码逐字节一致。若使用 Git，重装时始终使用完整地址：部分环境仅在锁文件中记录提交号。公开包不需要令牌。
