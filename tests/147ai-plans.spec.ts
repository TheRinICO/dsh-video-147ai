import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VideoStudioInput } from '../src/shared.js'
import { createVideoPlans, registerPlanTool } from '../src/video-plans.js'
import { storeVideo } from '../src/video-store.js'
import { prepareVideo } from '../src/video-tools.js'

vi.mock('../src/workspace-save.js', () => ({ getDshWorkspacesFull: async () => [] }))
vi.mock('../src/video-tools.js', async original => ({ ...await original<typeof import('../src/video-tools.js')>(), prepareVideo: vi.fn() }))

const owner = 'owner'
const model = 'omni-fast'
const input: VideoStudioInput = { provider: '147ai', prompt: 'Film the coast', size: '9:16' }
const images: ImageAttachmentRef[] = Array.from({ length: 5 }, (_, index) => ({
  attachmentId: `sha256:${String(index).repeat(64)}` as ImageAttachmentRef['attachmentId'],
  bytes: 7, width: 720, height: 1280, mediaType: 'image/png',
}))
const first = images[0]!, last = images[1]!

function setup() {
  let tool: ToolDefinition
  const ctx = { effect() {}, tools: { register: (t: ToolDefinition) => { tool = t } } } as unknown as Context
  const config = { videoSource: '147ai', googleVideoModel: 'gemini-omni-1.2-flash',
    videoChannels: { '147ai': { model, baseURL: 'https://video.example/v1' } } }
  const current = () => config
  const exec = { agent: { id: owner, session: { header: { id: owner }, deriveMessages: () => [
    { role: 'user', source: { kind: 'user' }, content: images.map(attachment => ({ type: 'image', attachment })) },
  ] } } } as never
  const plans = createVideoPlans(ctx, current)
  registerPlanTool(ctx, current, plans)
  const call = (args: Record<string, unknown>) => tool.execute(args, exec) as Promise<{ plan_id: string; revision: number; detail: string }>
  const read = (id: string) => plans.access(id, { action: 'read' }, owner)
  return { plans, call, read, config }
}

describe('147AI Studio and chat video plans', () => {
  let home: string
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'ig-147ai-plan-'))
    vi.stubEnv('DSH_HOME', home)
    vi.clearAllMocks()
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request') }))
  })
  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  })

  it('persists only host refs in order and keeps Studio media through a restart and a prompt-only edit', async () => {
    const { plans } = setup()
    const id = randomUUID()
    const references = images.map(image => ({ ...image, data: 'not persisted', url: 'file:///not-saved', action: 'generate' }))
    await plans.access(id, { action: 'save', model, revision: 0, input: { ...input, size: '1:1', references, resolution: '1080p' } }, owner)
    const { call, read } = setup()
    const edit = { action: 'save', plan_id: id, prompt: 'Sunset' }
    expect((await read(id)).input.references).toEqual(images)
    await call({ ...edit, revision: 1 })
    expect((await read(id)).input).toEqual({ ...input, prompt: 'Sunset', size: '1:1', references: images, resolution: '1080p' })
    await call({ ...edit, revision: 2, resolution: '720p' })
    expect((await read(id)).input).toMatchObject({ references: images, resolution: '720p' })
    expect(prepareVideo).not.toHaveBeenCalled()
  })

  it('maps tool frames, replaces the whole image set without dropping resolution and never saves foreign refs', async () => {
    const { call, read } = setup()
    const { plan_id } = await call({ action: 'save', prompt: input.prompt, first_frame: first, last_frame: last, resolution: '1080p' })
    const edit = { action: 'save', plan_id }
    await call({ ...edit, revision: 1, prompt: 'Changed' })
    expect((await read(plan_id)).input).toEqual({ ...input, prompt: 'Changed', firstFrame: first, lastFrame: last, resolution: '1080p' })
    await expect(call({ ...edit, revision: 2, last_frame: last })).rejects.toThrow()
    await expect(call({ ...edit, revision: 2, reference: { ...first, attachmentId: `sha256:${'a'.repeat(64)}` } })).rejects.toThrow()
    await call({ ...edit, revision: 2, first_frame: last })
    expect((await read(plan_id)).input).toEqual({ ...input, prompt: 'Changed', firstFrame: last, resolution: '1080p' })
    await call({ ...edit, revision: 3, references: [last, first] })
    expect((await read(plan_id)).input).toEqual({ ...input, prompt: 'Changed', references: [last, first], resolution: '1080p' })
    expect(prepareVideo).not.toHaveBeenCalled()
  })

  it('requires an explicit replacement instead of transferring attachments or silently dropping them on channel changes', async () => {
    const { call, read, config } = setup()
    const { plan_id } = await call({ action: 'save', prompt: input.prompt, reference: first, resolution: '720p' })
    const edit = { action: 'save', plan_id, revision: 1 }
    await expect(call({ ...edit, provider: 'google' })).rejects.toThrow(/channel changed/)
    config.videoChannels['147ai'].baseURL = 'https://other.example/v1'
    await expect(call({ ...edit, prompt: 'Still the coast' })).rejects.toThrow(/channel changed/)
    expect((await read(plan_id)).input).toEqual({ ...input, reference: first, resolution: '720p' })
    await call({ ...edit, provider: 'google', reference: last })
    expect((await read(plan_id)).input).toEqual({ ...input, provider: 'google', reference: last })
    await expect(call({ ...edit, revision: 2, provider: '147ai' })).rejects.toThrow(/channel changed/)
    expect(prepareVideo).not.toHaveBeenCalled()
  })

  it('blocks automatic Studio save before generation when the pinned account changes', async () => {
    const { plans, call, read, config } = setup()
    const { plan_id, revision } = await call({ action: 'save', prompt: input.prompt, first_frame: first, last_frame: last })
    const saved = await read(plan_id)
    const channel = config.videoChannels['147ai']
    for (const change of [{ baseURL: 'https://other.example/v1' }, { keyRef: 'DSH_VIDEO_GEN_147AI_KEY_OTHER' }]) {
      config.videoChannels['147ai'] = { ...channel, ...change }
      await expect(plans.access(plan_id, { action: 'save', input: saved.input, revision, model })).rejects.toThrow(/endpoint or credential/)
      await expect(plans.access(plan_id, { action: 'generate', revision })).rejects.toThrow(/endpoint or credential/)
      expect(await read(plan_id)).toEqual(saved)
    }
    expect(prepareVideo).not.toHaveBeenCalled()
  })

  it('refuses invalid Studio fields before persisting or billing', async () => {
    const { plans } = setup()
    for (const patch of [
      { references: [] }, { references: [...images, first] }, { references: [{ url: 'https://example.com' }] },
      { reference: first, firstFrame: first }, { reference: first, references: [last] }, { lastFrame: last },
      { resolution: '4k' }, { reportedRatio: '9:16' }, { image_url: 'file:///image' },
    ]) {
      await expect(plans.access(randomUUID(), { action: 'save', model, revision: 0,
        input: { ...input, ...patch } as VideoStudioInput }, owner)).rejects.toThrow()
    }
    expect(prepareVideo).not.toHaveBeenCalled()
  })

  it('does not turn misspelled tool image parameters into text-only plans', async () => {
    const { call } = setup()
    for (const key of ['firstFrame', 'lastFrame', 'image_url', 'images', 'first_image_url', 'last_image_url']) {
      const value = key.includes('url') ? 'https://example.invalid/frame.png' : key === 'images' ? [first] : first
      await expect(call({ action: 'save', prompt: input.prompt, [key]: value })).rejects.toThrow()
    }
    expect(prepareVideo).not.toHaveBeenCalled()
  })

  it('generates only the saved revision and separates requested fields from provider reports', async () => {
    const { call, read } = setup()
    const { plan_id, revision } = await call({ action: 'save', prompt: input.prompt, first_frame: first, last_frame: last, resolution: '720p' })
    const confirm = { action: 'generate', plan_id, revision }
    await expect(call({ ...confirm, resolution: '1080p' })).rejects.toThrow(/save/)
    await expect(call({ ...confirm, size: '1:1' })).rejects.toThrow(/save/)
    await expect(call({ ...confirm, provider: 'google' })).rejects.toThrow(/save/)
    expect(prepareVideo).not.toHaveBeenCalled()
    const run = vi.fn(() => ({ done: new Promise(() => {}) }))
    const task = { id: randomUUID(), owner, model, createdAt: Date.now(), status: 'processing', warnings: [],
      reportedRatio: '16:9', reportedInputMode: 'first-last-frame' }
    vi.mocked(prepareVideo).mockResolvedValueOnce({ task, run } as never)
    await call(confirm)
    await call(confirm)
    expect(run).toHaveBeenCalledTimes(1)
    expect(prepareVideo).toHaveBeenCalledTimes(1)
    expect(vi.mocked(prepareVideo).mock.calls[0]![3]).toMatchObject({ ...input, firstFrame: first, lastFrame: last, resolution: '720p' })
    const plan = await read(plan_id)
    expect(plan.task).toMatchObject({ size: '9:16', reportedRatio: '16:9', reportedInputMode: 'first-last-frame' })
    expect(plan.input).not.toHaveProperty('reportedRatio')
    const report = JSON.parse((await call({ action: 'read', plan_id })).detail)
    expect(report).toMatchObject({ size: '9:16', reportedRatio: '16:9', reportedInputMode: 'first-last-frame' })
  })

  it('reads older plans without rewriting them and revalidates stored media before submission', async () => {
    const { plans, read } = setup()
    const dir = join(home, 'image-gen', 'video-plans')
    await mkdir(dir, { recursive: true })
    const id = randomUUID()
    const file = join(dir, id + '.json')
    const plan = { id, revision: 1, model, input }
    const saved = JSON.stringify({ owner, plan })
    await writeFile(file, saved)
    expect(await read(id)).toEqual(plan)
    expect(await readFile(file, 'utf8')).toBe(saved)
    await writeFile(file, JSON.stringify({ owner, plan: { ...plan, input: { ...input, lastFrame: last } } }))
    await expect(plans.access(id, { action: 'generate', revision: 1 }, owner)).rejects.toThrow()
    expect(prepareVideo).not.toHaveBeenCalled()
  })

  it('recovers the final provider report from a completed asset after interruption', async () => {
    const id = randomUUID(), task_id = randomUUID()
    const dir = join(home, 'image-gen', 'video-plans')
    await mkdir(dir, { recursive: true })
    const plan = { id, revision: 2, model, input, task: { ...input, task_id, status: 'downloading' } }
    await writeFile(join(dir, id + '.json'), JSON.stringify({ owner, plan }))
    const asset = { ...input, model, id: task_id, createdAt: 1, bytes: 1, width: 1280, height: 720, seconds: 8,
      warnings: [], reportedRatio: '16:9', reportedInputMode: 'text' }
    await storeVideo({ asset, owner, elapsed: 1, savedTo: join(home, 'clip.mp4'), sha256: '0'.repeat(64) })
    const { read } = setup()
    expect((await read(id)).task).toMatchObject({ size: '9:16', status: 'completed', reportedRatio: '16:9', reportedInputMode: 'text' })
    expect(prepareVideo).not.toHaveBeenCalled()
  })
})
