/** Stage a prebuilt DSH bundle for the dedicated Git install branch. Never push or run build scripts here. */
import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
assert.equal(manifest.name, 'dsh-image-gen')
const repo = 'https://github.com/TheRinICO/dsh-video-147ai'
const { scripts, devDependencies, types, packageManager, files, ...pkg } = manifest
pkg.description = 'DSH 图像生成插件 · 含独立 147AI 视频服务商，预编译安装版'
pkg.repository = { type: 'git', url: `git+${repo}.git` }
pkg.homepage = `${repo}#readme`
pkg.bugs = { url: `${repo}/issues` }
const assets = ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'assets/dsh-image-gen-icon.jpg',
  'skills/install-dsh-image-gen/SKILL.md', 'LICENSE']
for (const entry of Object.values(pkg.exports)) {
  if (typeof entry === 'object') delete entry.types
}
for (const path of [pkg.main, pkg.exports['.'].default, pkg.exports['./client'].default, pkg.icon, pkg.dsh.bundle.patch]) {
  assert.ok(assets.includes(path.replace(/^\.\//, '')), `Missing runtime file: ${path}`)
}
const dist = join(root, 'dist-147ai')
await mkdir(dist, { recursive: true })
const output = await mkdtemp(join(dist, 'install-'))
for (const file of assets) {
  const target = join(output, file)
  await mkdir(dirname(target), { recursive: true })
  await copyFile(join(root, file), target)
}
await writeFile(join(output, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
await writeFile(join(output, 'README.md'), `# DSH 图像生成与 147AI 视频 · ${pkg.version}

这是预编译的安装分支。基于 [shanliuling/dsh-image-gen v0.14.0](https://github.com/shanliuling/dsh-image-gen/tree/v0.14.0) 修改，保留原版的包名和插件标识。不要同时安装两份。

在 DSH 的「插件 → 添加插件」粘贴以下地址（无需登录 GitHub）。未配置 Git 时也可以使用[发布页](${repo}/releases)提供的安装包直链：

\`git+${repo}.git#install\`

安装后在视频设置中找到 **147AI**，填写独立 API Key、接口地址和模型 ID。omni-fast 支持单段文生视频、1–5 张参考图或首帧及可选尾帧；时长由上游决定。创建任务超时请先核对上游记录，不要重复提交。

[配置与排障](${repo}/blob/main/docs/147ai/usage.md) · [源码与变更记录](${repo}/tree/main)
`)
console.log(output)
