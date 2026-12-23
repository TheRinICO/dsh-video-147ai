import { describe, expect, it } from 'vitest'
import type { VideoHistoryAsset, VideoStudioInput, VideoStudioTask } from '../src/shared.js'
import { add147Images, isPendingRequest, needs147Review, remove147Image, studioEntries, switch147Channel, videoInputFromAsset } from '../src/client/video-studio-state.js'
import { studioImageChannel } from '../src/client/video-studio.js'
import { sameVideoMedia, videoRatioReport } from '../src/video-plan.js'

const image = (id: string): NonNullable<VideoStudioInput['reference']> => ({
  attachmentId: `sha256:${id.repeat(64)}`, mediaType: 'image/png', width: 640, height: 480, bytes: 2048,
})
const a = image('a'), b = image('b'), c = image('c'), d = image('d'), e = image('e')
const square = { provider: '147ai', prompt: 'The sun rises.', size: '1:1' } as const
const film: VideoHistoryAsset = {
  ...square, id: 'clip', model: 'omni-fast', width: 1280, height: 720, bytes: 4000, seconds: 8, warnings: [], createdAt: 100,
}

describe('147AI studio drafts', () => {
  it('requires a choice when more than one provider could receive an image', () => {
    const google = { provider: 'google', id: 'google', label: 'Google', configured: true, model: 'gemini-omni-1.2-flash' } as const
    const omni = { provider: '147ai', id: '147ai', label: '147AI', configured: true, model: 'omni-fast' } as const
    expect(studioImageChannel([google, omni])).toBeUndefined()
    expect(studioImageChannel([omni, google], omni)).toBe(omni)
    expect(studioImageChannel([omni, google], google)).toBe(google)
    expect(studioImageChannel([google, { ...omni, configured: false }])).toBe(google)
    expect(studioImageChannel([omni])).toBeUndefined()
    expect(studioImageChannel([google, omni], { ...omni, model: 'custom' })).toBeUndefined()
  })

  it('blocks the immediate accepted request but allows a different image order or resolution', () => {
    const task: VideoStudioTask = { ...square, task_id: 'pending', status: 'processing', createdAt: 1, elapsed_seconds: 0,
      model: 'omni-fast', warnings: [], references: [a, b], resolution: '720p' }
    const input = { ...square, prompt: `  ${square.prompt} `, references: [a, b], resolution: '720p' as const }
    expect(isPendingRequest(task, input)).toBe(true)
    expect(isPendingRequest(task, { ...input, references: [b, a] })).toBe(false)
    expect(isPendingRequest(task, { ...input, resolution: '1080p' })).toBe(false)
    expect(isPendingRequest({ ...task, status: 'completed' }, input)).toBe(false)
  })

  it('asks for review when the restored 147AI task did not finish, without blocking a different request', () => {
    const input = { ...square, workspaceId: 'w', firstFrame: a, lastFrame: b }
    const task: VideoStudioTask = { ...input, task_id: 'prior', status: 'failed', createdAt: 1, elapsed_seconds: 0, model: 'omni-fast', warnings: [] }
    expect(needs147Review(task, input)).toBe(true)
    expect(needs147Review({ ...task, status: 'timeout', resumable: true }, input)).toBe(true)
    expect(needs147Review(task, input, task.task_id)).toBe(false)
    expect(needs147Review(task, { ...input, workspaceId: 'elsewhere' })).toBe(false)
    expect(needs147Review(task, { ...input, lastFrame: c })).toBe(false)
    expect(needs147Review({ ...task, status: 'completed' }, input)).toBe(false)
  })

  it('keeps the selected aspect ratio and omits provider defaults when references are added or removed', () => {
    const one = add147Images(square, 'reference', [a])!
    expect(one).toStrictEqual({ ...square, reference: a })
    const five = add147Images(one, 'reference', [b, c, d, e])!
    expect(five).toStrictEqual({ ...square, references: [a, b, c, d, e] })
    expect(add147Images(five, 'reference', [a])).toBeUndefined()
    expect(add147Images(one, 'reference', [a, b, c, d, e])).toBeUndefined()
    expect(add147Images(one, 'firstFrame', [b])).toBeUndefined()
    expect(remove147Image(five, 'reference', 2).references).toEqual([a, b, d, e])
    expect(remove147Image({ ...square, references: [a, b] }, 'reference', 1)).toStrictEqual(one)
    expect(remove147Image(one, 'reference', 0)).toStrictEqual(square)
  })

  it('starts with one frame, permits one tail and never creates a tail-only or mixed request', () => {
    const draft = { ...square, resolution: '1080p' as const }
    expect(add147Images(draft, 'lastFrame', [b])).toBeUndefined()
    expect(add147Images(draft, 'firstFrame', [a, b])).toBeUndefined()
    const first = add147Images(draft, 'firstFrame', [a])!
    expect(add147Images(first, 'reference', [b])).toBeUndefined()
    const pair = add147Images(first, 'lastFrame', [b])!
    expect(pair).toStrictEqual({ ...draft, firstFrame: a, lastFrame: b })
    expect(add147Images(pair, 'lastFrame', [c])).toBeUndefined()
    expect(remove147Image(pair, 'lastFrame', 1)).toStrictEqual(first)
    expect(remove147Image(pair, 'firstFrame', 0)).toStrictEqual(draft)
    expect(sameVideoMedia(pair, first)).toBe(false)
    expect(sameVideoMedia(pair, { ...pair, resolution: '720p' })).toBe(false)
    expect(sameVideoMedia({ references: [a, b] }, { references: [b, a] })).toBe(false)
  })

  it('never forwards media, timing, or relay-specific settings to or from an independent provider', () => {
    const relay = { provider: 'openai-compat', id: 'openai-compat:relay', channel: 'relay', label: 'Relay', configured: true, model: 'other' } as const
    const omni = { provider: '147ai', id: '147ai', label: '147AI', configured: true, model: 'omni-fast' } as const
    const kept = { prompt: square.prompt, workspaceId: 'work', size: '1:1' }
    const base = { ...kept, provider: relay.provider, channel: relay.channel }
    const on147 = switch147Channel({ ...base, reference: a, shots: ['a', 'b'], shotSeconds: [4, 4] }, omni)
    expect(on147).toStrictEqual({ ...kept, provider: omni.provider })
    expect(switch147Channel({ ...kept, reference: a }, omni)).toStrictEqual({ ...on147, reference: a })
    expect(switch147Channel({ ...kept, reference: a }, { ...omni, model: 'custom' })).toStrictEqual(on147)
    expect(switch147Channel({ ...kept, provider: 'google', reference: a }, omni)).toStrictEqual(on147)
    expect(switch147Channel({ ...on147, firstFrame: a, lastFrame: b, resolution: '720p' }, relay)).toStrictEqual(base)
    expect(add147Images(base, 'reference', [a])).toBeUndefined()
  })

  it('restores the request, not returned dimensions, actual duration, or reports, in all four media modes', () => {
    for (const media of [{}, { reference: a }, { references: [a, b] }, { firstFrame: a }, { firstFrame: a, lastFrame: b }]) {
      const asset = { ...film, ...media, resolution: '1080p' as const, reportedRatio: '16:9', reportedInputMode: 'image-to-video' }
      expect(videoInputFromAsset(asset)).toStrictEqual({ ...square, ...media, resolution: '1080p' })
    }
    expect(videoRatioReport(film, true)).toContain('上游未回传画幅')
    expect(videoInputFromAsset(film)).toStrictEqual(square)
  })

  it('retains the original 9:16 request and upstream report before and during a gallery sync', () => {
    const task: VideoStudioTask = {
      ...square, size: '9:16', resolution: '720p', references: [b, a], reportedRatio: '16:9', reportedInputMode: 'image-to-video',
      task_id: film.id, model: film.model, asset: film, status: 'completed', warnings: [], elapsed_seconds: 90, createdAt: film.createdAt,
    }
    for (const items of [[], [{ ...film, sessionId: 's' }]]) {
      const entries = studioEntries(items, [task])
      expect(entries).toHaveLength(1)
      const asset = entries[0]!.asset!
      expect(videoInputFromAsset(asset)).toStrictEqual({ ...square, size: '9:16', resolution: '720p', references: [b, a] })
      expect(videoRatioReport(asset, false)).toBe('Requested 9:16 · 720p / Provider 16:9 (image-to-video)')
    }
  })
})
