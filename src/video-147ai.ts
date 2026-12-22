import { videoHttp, videoId, videoRatio, videoStatus, VideoTaskFailed, type Json, type VideoApi, type VideoApiOptions, type VideoState } from './video-api.js'

function state(data: Json, created = false): VideoState {
  // Some creation responses only acknowledge the public ID. Polling needs an explicit state.
  const status = created && data.status == null ? 'queued' : videoStatus(data.status)
  if (status === 'failed' || data.error) throw new VideoTaskFailed('147ai video generation failed')
  if (!status) throw new Error('Unexpected 147ai video status')
  return { status, warnings: [], ...(typeof data.progress === 'number' ? { progress: data.progress } : {}) }
}

export function api147ai(options: VideoApiOptions): VideoApi {
  if (!options.key.trim()) throw new Error('Missing 147ai API key')
  const http = videoHttp(options)
  const videos = http.base + '/videos'
  const headers = { authorization: 'Bearer ' + options.key }
  const task = (id: string) => videos + '/' + encodeURIComponent(videoId(id))
  return {
    async submit({ model, prompt, size, extra, reference }, signal) {
      const aspect_ratio = videoRatio(size) ?? '16:9'
      if (!model.trim() || model.trim() === 'omni-fast-v2v' || !prompt.trim()) throw new Error('147ai requires a text-to-video model ID and a prompt')
      if (aspect_ratio !== '16:9' && aspect_ratio !== '9:16') throw new Error('147ai supports 16:9 or 9:16')
      if (extra && Object.keys(extra).length) throw new Error('147ai does not support extra parameters')
      if (reference && (!/^image\/(png|jpeg|webp)$/.test(reference.mediaType) || !/^[A-Za-z0-9+/]+={0,2}$/.test(reference.data))) {
        throw new Error('Invalid 147ai reference image')
      }
      const images = reference ? [`data:${reference.mediaType};base64,${reference.data}`] : undefined
      try {
        const data = await http.json('Submit 147ai video', videos, signal, { headers, body: { model, prompt, aspect_ratio, images } })
        return { ...state(data, true), id: videoId(data.id) }
      } catch (error) {
        if (error instanceof VideoTaskFailed) throw error
        signal.throwIfAborted()
        // Never echo request data or expose a connection cause to the outer submit retry loop.
        throw new Error('147ai submission unconfirmed; check task history before retrying')
      }
    },
    async poll(id, signal) {
      return state(await http.json('Poll 147ai video', task(id), signal, { headers }))
    },
    async download(id, signal) {
      const response = await http.send('Download 147ai video', task(id) + '/content', signal, { headers })
      if (response.headers.get('content-type')?.includes('json')) {
        await response.body?.cancel()
        throw new Error('147ai returned JSON instead of video content')
      }
      return http.stream(response)
    },
  }
}
