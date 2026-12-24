import { VIDEO_RATIOS, videoQuotaExhausted } from './shared.js'
import { record, videoHttp, videoId, videoRatio, videoStatus, VideoTaskFailed, type Json, type VideoApi, type VideoApiOptions, type VideoRequest, type VideoState } from './video-api.js'
import { assert147Input, isOmni147 } from './video-plan.js'

const INPUT_MODES = ['text-to-video', 'first-frame', 'first-last-frame', 'reference-images', 'video-extension']

function imageBytes(image: NonNullable<VideoRequest['reference']>) {
  if (!image || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mediaType)
    || typeof image.data !== 'string' || !image.data) {
    throw new Error('Invalid 147ai reference image')
  }
  const bytes = Buffer.from(image.data, 'base64')
  if (bytes.toString('base64') !== image.data) throw new Error('Invalid 147ai reference image')
  return bytes
}

function imageUrl(image: NonNullable<VideoRequest['reference']>) {
  imageBytes(image)
  return `data:${image.mediaType};base64,${image.data}`
}

function requestBody(input: VideoRequest) {
  const { model, prompt, resolution, reference, references, firstFrame, lastFrame, extra } = input
  const aspect_ratio = videoRatio(input.size) ?? '16:9'
  assert147Input({ ...input, size: aspect_ratio })
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('147ai requires a prompt')
  if (extra !== undefined && (!record(extra) || Object.keys(extra).length)) throw new Error('147ai does not support extra parameters')
  if (!isOmni147('147ai', model)) return { model, prompt, aspect_ratio }
  const form = new FormData()
  form.set('model', model)
  form.set('prompt', prompt)
  form.set('aspect_ratio', aspect_ratio)
  if (resolution !== undefined) form.set('resolution', resolution)
  const images = references ?? (reference === undefined ? [] : [reference])
  for (const [index, image] of images.entries()) {
    const file = new Blob([imageBytes(image)], { type: image.mediaType })
    form.set(`images[${index}]`, file, `reference-${index}.${image.mediaType.slice(6)}`)
  }
  // Frame fields are distinct from indexed references. Never retry a paid POST as JSON.
  if (firstFrame !== undefined) form.set('first_image_url', imageUrl(firstFrame))
  if (lastFrame !== undefined) form.set('last_image_url', imageUrl(lastFrame))
  return form
}

function state(data: Json, created = false): VideoState {
  // Some creation responses only acknowledge the public ID. Polling needs an explicit state.
  const status = created && data.status == null ? 'queued' : videoStatus(data.status)
  if (status === 'failed' || data.error) throw new VideoTaskFailed('147ai video generation failed')
  if (status !== 'queued' && status !== 'processing' && status !== 'completed') throw new Error('Unexpected 147ai video status')
  const result: VideoState = { status, warnings: [] }
  const { progress, aspect_ratio, input_mode } = data
  if (typeof progress === 'number' && Number.isInteger(progress) && progress >= 0 && progress <= 100) result.progress = progress
  if (typeof aspect_ratio === 'string' && VIDEO_RATIOS.some(ratio => ratio === aspect_ratio)) result.reportedRatio = aspect_ratio
  if (typeof input_mode === 'string' && INPUT_MODES.includes(input_mode)) result.reportedInputMode = input_mode
  return result
}

// A relay can echo the original prompt or image in its HTTP error body. Keep retry metadata, not that body.
function readError(error: unknown): never {
  if (!(error instanceof Error) || !('status' in error) || typeof error.status !== 'number') throw error
  const quota = videoQuotaExhausted(error.message) ? ': insufficient quota' : ''
  throw Object.assign(new Error(`147ai video HTTP ${error.status}${quota}`), { status: error.status })
}

export function api147ai(options: VideoApiOptions): VideoApi {
  if (!options.key.trim()) throw new Error('Missing 147ai API key')
  const http = videoHttp(options)
  const videos = http.base + '/videos'
  const headers = { authorization: 'Bearer ' + options.key }
  const task = (id: string) => videos + '/' + encodeURIComponent(videoId(id))
  return {
    async submit(input, signal) {
      const body = requestBody(input)
      try {
        const data = await http.json('Submit 147ai video', videos, signal, { headers, body })
        // Prefer the public ID. Later responses can also have a different upstream task_id.
        const id = [data.id, data.task_id].find(value => typeof value === 'string' && value.trim() && value !== '.' && value !== '..')
        return { ...state(data, true), id: videoId(id) }
      } catch (error) {
        if (error instanceof VideoTaskFailed) throw error
        signal.throwIfAborted()
        // Never echo request data or expose a connection cause to the outer submit retry loop.
        throw new Error('147ai submission unconfirmed; check task history before retrying')
      }
    },
    async poll(id, signal) {
      return state(await http.json('Poll 147ai video', task(id), signal, { headers }).catch(readError))
    },
    async download(id, signal) {
      const response = await http.send('Download 147ai video', task(id) + '/content', signal, { headers }).catch(readError)
      if (response.headers.get('content-type')?.toLowerCase().includes('json')) {
        await response.body?.cancel()
        throw new Error('147ai returned JSON instead of video content')
      }
      return http.stream(response)
    },
  }
}
