import { afterEach, expect, it, vi } from 'vitest'
import { api147ai } from '../src/video-147ai.js'
import { connectFailure, transientFailure, VideoTaskFailed, type VideoRequest } from '../src/video-api.js'

const base = 'https://example.invalid/v1/'
const input = { model: 'omni-fast', prompt: 'demo' }
const signal = new AbortController().signal
const api = api147ai({ base, key: 'fake' })
const png = { mediaType: 'image/png', data: 'YQ==' }
const jpeg = { mediaType: 'image/jpeg', data: 'Yg==' }
const webp = { mediaType: 'image/webp', data: 'Yw==' }
const pngFile = { type: 'image/png', bytes: 'a' }
const pngUrl = 'data:image/png;base64,YQ=='
const jpegUrl = 'data:image/jpeg;base64,Yg=='
const webpUrl = 'data:image/webp;base64,Yw=='
afterEach(() => { vi.unstubAllGlobals() })

async function submitBody(options: Partial<VideoRequest>) {
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'job', status: 'queued' }))
  vi.stubGlobal('fetch', send)
  await api.submit({ ...input, ...options }, signal)
  expect(send).toHaveBeenCalledTimes(1)
  const optionsSent = send.mock.calls[0]?.[1]
  if (options.model && options.model !== 'omni-fast') {
    expect(optionsSent?.headers).toMatchObject({ 'content-type': 'application/json' })
    return JSON.parse(String(optionsSent?.body))
  }
  const request = new Request(base, optionsSent)
  expect(request.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/)
  const entries = Array.from((await request.formData()).entries())
  expect(new Set(entries.map(([key]) => key)).size).toBe(entries.length)
  return Object.fromEntries(await Promise.all(entries.map(async ([key, value]) =>
    [key, typeof value === 'string' ? value : { type: value.type, bytes: await value.text() }])))
}

it('submits once, polls and downloads via the configured Videos endpoint', async () => {
  const send = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ id: 'a/b', task_id: 'upstream' }))
    .mockResolvedValueOnce(Response.json({ id: 'a/b', task_id: 'upstream', status: 'in_progress', progress: 42, aspect_ratio: '9:16', input_mode: 'text-to-video' }))
    .mockResolvedValueOnce(Response.json({ status: 'completed', video_url: 'https://ignored.invalid/video.mp4' }))
    .mockResolvedValueOnce(new Response('bytes'))
  vi.stubGlobal('fetch', send)
  const job = await api.submit(input, signal)
  expect(job).toEqual({ id: 'a/b', status: 'queued', warnings: [] })
  expect(Object.fromEntries(send.mock.calls[0]?.[1]?.body as FormData)).toEqual({ ...input, aspect_ratio: '16:9' })
  expect(await api.poll(job.id, signal)).toEqual({ status: 'processing', progress: 42, reportedRatio: '9:16', reportedInputMode: 'text-to-video', warnings: [] })
  expect(await api.poll(job.id, signal)).toEqual({ status: 'completed', warnings: [] })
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

it('accepts a task_id alone and reads the mode and ratio when present on creation', async () => {
  const send = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ task_id: 'alt', input_mode: 'first-frame', aspect_ratio: '1:1', progress: 0 }))
    .mockResolvedValueOnce(Response.json({ id: 'public', task_id: 'alt', status: 'succeeded', aspect_ratio: '16:9', input_mode: 'first-last-frame' }))
  vi.stubGlobal('fetch', send)
  const job = await api.submit({ ...input, firstFrame: png, size: '1:1' }, signal)
  expect(job).toEqual({ id: 'alt', status: 'queued', progress: 0, reportedRatio: '1:1', reportedInputMode: 'first-frame', warnings: [] })
  expect(await api.poll(job.id, signal)).toMatchObject({ status: 'completed', reportedRatio: '16:9', reportedInputMode: 'first-last-frame' })
  expect(send.mock.calls[1]?.[0]).toBe(base + 'videos/alt')
})

it('never copies untrusted reporting fields, URLs or out-of-range progress to task state', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
    status: 'in_progress', progress: 101, input_mode: 'text-to-video\nprivate', aspect_ratio: '9:16 private', video_url: 'private',
  })))
  expect(await api.poll('job', signal)).toEqual({ status: 'processing', warnings: [] })
})

it('sends native portrait and square forms with no duration, size or extra fields', async () => {
  expect(await submitBody({ size: '9:16', prompt: '海边小火车' })).toEqual({ ...input, prompt: '海边小火车', aspect_ratio: '9:16' })
  expect(await submitBody({ size: '9:16', resolution: '1080p' })).toEqual({ ...input, aspect_ratio: '9:16', resolution: '1080p' })
  expect(await submitBody({ size: '1:1', resolution: '720p' })).toEqual({ ...input, aspect_ratio: '1:1', resolution: '720p' })
})

it('reduces pixel dimensions and uploads a single reference as images[0]', async () => {
  for (const options of [{ reference: png }, { references: [png] }]) {
    expect(await submitBody({ size: '720x1280', ...options })).toEqual({ ...input, aspect_ratio: '9:16', 'images[0]': pngFile })
  }
})

it('preserves the order of up to five reference images', async () => {
  expect(await submitBody({ references: [png, jpeg, webp, jpeg, png] })).toEqual({
    ...input, aspect_ratio: '16:9', 'images[0]': pngFile, 'images[1]': { type: 'image/jpeg', bytes: 'b' },
    'images[2]': { type: 'image/webp', bytes: 'c' }, 'images[3]': { type: 'image/jpeg', bytes: 'b' }, 'images[4]': pngFile,
  })
})

it('uses dedicated first-frame and last-frame fields, not an images array', async () => {
  const first = { ...input, aspect_ratio: '16:9', first_image_url: jpegUrl }
  expect(await submitBody({ firstFrame: jpeg })).toEqual(first)
  expect(await submitBody({ firstFrame: jpeg, lastFrame: webp })).toEqual({ ...first, last_image_url: webpUrl })
})

it('passes a custom model ID through to the request without rewriting it', async () => {
  const model = 'Custom/Video-v2.1'
  expect(await submitBody({ model })).toEqual({ model, prompt: 'demo', aspect_ratio: '16:9' })
})

it('rejects unsupported input before charging', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  for (const bad of [
    { prompt: ' ' }, { model: ' ' }, { model: 'omni-fast-v2v' }, { size: '4:3' }, { resolution: '4k' },
    { seconds: '10' }, { shots: ['one', 'two'] }, { shotSeconds: [5, 5] }, { extra: { seconds: 3 } },
    { reference: png, references: [jpeg] }, { reference: png, firstFrame: jpeg }, { references: [png], firstFrame: jpeg },
    { lastFrame: jpeg }, { references: [] }, { references: Array(6).fill(png) },
    { model: 'Custom/Video-v2.1', resolution: '720p' }, { model: 'custom', reference: png },
    { reference: { ...png, mediaType: 'video/mp4' } }, { references: [png, { ...jpeg, data: 'Y===' }] },
    { firstFrame: { ...png, data: '' } }, { firstFrame: jpeg, lastFrame: { ...webp, data: 'abc' } },
    { reference: { ...png, data: pngUrl } },
  ]) {
    await expect(api.submit({ ...input, ...bad } as VideoRequest, signal)).rejects.toThrow()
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

it('does not echo a failed task or HTTP error body, but retains read-only retry classification', async () => {
  const message = 'private prompt ' + pngUrl
  const send = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: { message } }, { status: 500 }))
    .mockResolvedValueOnce(Response.json({ status: 'cancelled', error: { message } }))
    .mockResolvedValueOnce(Response.json({ error: { message } }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ error: { message: 'insufficient quota ' + message } }, { status: 429 }))
  vi.stubGlobal('fetch', send)
  await expect(api.submit(input, signal)).rejects.toThrow(/^147ai submission unconfirmed; check task history before retrying$/)
  await expect(api.poll('job', signal)).rejects.toThrow(/^147ai video generation failed$/)
  const error = await api.poll('job', signal).catch(e => e)
  expect(error.message).toBe('147ai video HTTP 503')
  expect(transientFailure(error)).toBe(true)
  await expect(api.download('job', signal)).rejects.toThrow(/^147ai video HTTP 429: insufficient quota$/)
  expect(send.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
})
