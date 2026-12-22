import { afterEach, expect, it, vi } from 'vitest'
import { api147ai } from '../src/video-147ai.js'
import { connectFailure, VideoTaskFailed } from '../src/video-api.js'

const base = 'https://example.invalid/v1/'
const input = { model: 'omni-fast', prompt: 'demo' }
const signal = new AbortController().signal
const api = api147ai({ base, key: 'fake' })
afterEach(() => { vi.unstubAllGlobals() })

it('submits once, polls and downloads via the configured Videos endpoint', async () => {
  const send = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ id: 'a/b' }))
    .mockResolvedValueOnce(Response.json({ status: 'in_progress', progress: 42 }))
    .mockResolvedValueOnce(Response.json({ status: 'completed' }))
    .mockResolvedValueOnce(new Response('bytes'))
  vi.stubGlobal('fetch', send)
  const job = await api.submit({ ...input, seconds: '10' }, signal)
  expect(job).toEqual({ id: 'a/b', status: 'queued', warnings: [] })
  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual({ ...input, aspect_ratio: '16:9' })
  expect(await api.poll(job.id, signal)).toMatchObject({ status: 'processing', progress: 42 })
  expect(await api.poll(job.id, signal)).toMatchObject({ status: 'completed' })
  const bytes = []
  for await (const chunk of await api.download(job.id, signal)) bytes.push(chunk)
  expect(Buffer.concat(bytes).toString()).toBe('bytes')
  expect(send.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    [base + 'videos', 'POST'], [base + 'videos/a%2Fb', 'GET'], [base + 'videos/a%2Fb', 'GET'], [base + 'videos/a%2Fb/content', 'GET'],
  ])
  for (const [, init] of send.mock.calls) {
    expect(init?.signal).toBe(signal)
    expect(init?.headers).toMatchObject({ authorization: 'Bearer fake' })
    expect(init?.redirect).toBe('error')
  }
})

it('submits a single image as a Data URL array and reduces pixels to a ratio', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'job', status: 'queued' }))
  vi.stubGlobal('fetch', send)
  await api.submit({ ...input, size: '720x1280', reference: { mediaType: 'image/png', data: 'YQ==' } }, signal)
  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual({ ...input, aspect_ratio: '9:16', images: ['data:image/png;base64,YQ=='] })
})

it('passes a custom model ID through to the request without rewriting it', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'job' }))
  vi.stubGlobal('fetch', send)
  const model = 'Custom/Video-v2.1'
  await api.submit({ ...input, model }, signal)
  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual({ model, prompt: 'demo', aspect_ratio: '16:9' })
})

it('rejects unsupported input before charging', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  for (const bad of [{ prompt: ' ' }, { model: ' ' }, { model: 'omni-fast-v2v' }, { size: '1:1' }, { extra: { seconds: 3 } }, { reference: { mediaType: 'video/mp4', data: 'a' } }]) {
    await expect(api.submit({ ...input, ...bad }, signal)).rejects.toThrow()
  }
  expect(send).not.toHaveBeenCalled()
})

it.each(['ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'])('does not expose secrets or trigger automatic creation retries: %s', async code => {
  const send = vi.fn().mockRejectedValue(Object.assign(new Error('fake'), { code }))
  vi.stubGlobal('fetch', send)
  const error = await api.submit(input, signal).catch(e => e)
  expect(error.message).toContain('unconfirmed')
  expect(error.message).not.toContain('fake')
  expect(connectFailure(error)).toBe(false)
  expect(send).toHaveBeenCalledTimes(1)
})

it('rejects invalid task responses and JSON downloads', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ status: 'failed' })).mockResolvedValueOnce(Response.json({})))
  await expect(api.submit(input, signal)).rejects.toThrow('unconfirmed')
  await expect(api.poll('job', signal)).rejects.toBeInstanceOf(VideoTaskFailed)
  await expect(api.download('job', signal)).rejects.toThrow('JSON')
})
