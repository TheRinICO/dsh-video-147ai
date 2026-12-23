# DSH 图像生成与 147AI 视频 · 0.14.1-147ai.4

这是预编译的安装分支。基于 [shanliuling/dsh-image-gen v0.14.0](https://github.com/shanliuling/dsh-image-gen/tree/v0.14.0) 修改，保留原版的包名和插件标识。不要同时安装两份。

在 DSH 的「插件 → 添加插件」粘贴以下地址（无需登录 GitHub）。未配置 Git 时也可以使用[发布页](https://github.com/TheRinICO/dsh-video-147ai/releases)提供的安装包直链：

`git+https://github.com/TheRinICO/dsh-video-147ai.git#install`

安装后在视频设置中找到 **147AI**，填写独立 API Key、接口地址和模型 ID。omni-fast 支持单段文生视频、1–5 张参考图或首帧及可选尾帧；时长由上游决定。创建任务超时请先核对上游记录，不要重复提交。

[配置与排障](https://github.com/TheRinICO/dsh-video-147ai/blob/main/docs/147ai/usage.md) · [源码与变更记录](https://github.com/TheRinICO/dsh-video-147ai/tree/main)
