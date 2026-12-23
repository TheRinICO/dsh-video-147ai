import type { Context } from '@deepseek-ai/cordis'
import { findReferenceImage, parseImageAttachmentRef, type ReferenceImageAgent } from './reference-image.js'
import { MAX_147AI_IMAGES, VIDEO_RESOLUTIONS, type VideoMedia, type VideoProvider } from './shared.js'
import { assert147Input, supportsVideoReference, videoMediaError } from './video-plan.js'

// The model supplies a selector, not trusted attachment metadata. Rehydrate from this conversation.
const attachment = { type: 'object', additionalProperties: false, properties: {
  attachmentId: { type: 'string', required: true }, mediaType: { type: 'string' }, bytes: { type: 'integer' },
  width: { type: 'integer' }, height: { type: 'integer' }, name: { type: 'string' },
  originalDimensions: { type: 'object', additionalProperties: false, properties: { width: { type: 'integer' }, height: { type: 'integer' } } },
} } as const

export const videoMediaParameters = {
  reference: { ...attachment, description: 'One image from this conversation, by attachmentId. Native Google Omni or 147AI omni-fast. No URLs, paths or image data.' },
  references: { type: 'array', items: attachment, description: `147AI omni-fast only: up to ${MAX_147AI_IMAGES} ordered conversation images by attachmentId. Use instead of reference or frames.` },
  first_frame: { ...attachment, description: '147AI omni-fast only: start frame from this conversation by attachmentId. Do not combine frames with references.' },
  last_frame: { ...attachment, description: '147AI omni-fast only: end frame by attachmentId. Requires first_frame.' },
  resolution: { type: 'string', enum: VIDEO_RESOLUTIONS, description: '147AI omni-fast only. Omit for the provider default. Do not specify duration or shots for 147AI.' },
} as const

type VideoMediaArgs = Partial<Record<keyof typeof videoMediaParameters, unknown>>

// DSH's parameter root is open. Do not silently turn a misspelled image request into a paid text-only clip.
const videoArgs = new Set(['provider', 'channel', 'prompt', 'shots', 'size', ...Object.keys(videoMediaParameters)])
const planArgs = new Set([...videoArgs, 'action', 'plan_id', 'revision', 'total_seconds', 'shot_seconds'])
const generateArgs = new Set([...videoArgs, 'model', 'seconds', 'path'])

export function toolVideoMedia(args: VideoMediaArgs, agent?: ReferenceImageAgent, tool: 'plan' | 'generate' = 'generate'): VideoMedia {
  const supported = tool === 'plan' ? planArgs : generateArgs
  if (Object.keys(args).some(key => !supported.has(key))) throw new Error('Unsupported video parameter. Check image, resolution and duration fields.')
  const { reference, references, first_frame, last_frame, resolution } = args
  if (references !== undefined && (!Array.isArray(references) || !references.length || references.length > MAX_147AI_IMAGES)) {
    throw new Error(`Expected 1–${MAX_147AI_IMAGES} video reference images`)
  }
  const media: VideoMedia = {}
  if (resolution !== undefined) {
    const choice = VIDEO_RESOLUTIONS.find(r => r === resolution)
    if (!choice) throw new Error('Invalid video resolution')
    media.resolution = choice
  }
  let messages: ReturnType<ReferenceImageAgent['session']['deriveMessages']> | undefined
  function lookup(value: unknown) {
    const id = (value as { attachmentId?: unknown } | null)?.attachmentId
    if (typeof id !== 'string' || !id.trim() || !agent) throw new Error('Invalid video image attachment')
    const ref = findReferenceImage(messages ??= agent.session.deriveMessages(), id)
    if (!ref) throw new Error('Video image not found in this conversation')
    return ref
  }
  if (reference !== undefined) media.reference = lookup(reference)
  if (references !== undefined) media.references = references.map(lookup)
  if (first_frame !== undefined) media.firstFrame = lookup(first_frame)
  if (last_frame !== undefined) media.lastFrame = lookup(last_frame)
  return media
}

/** Canonicalize host references before saving. Never accept a file path, URL or inline image. */
export function videoReference(value: unknown, provider: VideoProvider, model: string) {
  if (!supportsVideoReference(provider, model)) throw new Error('This video channel does not support reference images')
  const ref = parseImageAttachmentRef(value)
  if (!ref || !ref.attachmentId.trim() || ref.attachmentId.length > 256 || ref.bytes <= 0
    || /^(?:data:|https?:|file:)|[\\/]/i.test(ref.attachmentId) || (ref.name?.length ?? 0) > 512
    || !['image/jpeg', 'image/png', 'image/webp'].includes(ref.mediaType)) throw new Error('Invalid video reference image')
  return ref
}

/** No reads and no inline data on draft save. The same checks run before generation. */
export function canonicalVideoMedia(input: VideoMedia, provider: VideoProvider, model: string): VideoMedia {
  if (provider === '147ai') assert147Input({ ...input, model })
  else if (videoMediaError(input, provider)) throw new Error('This video channel does not support these images or resolution')
  const image = (value: unknown) => videoReference(value, provider, model)
  const media: VideoMedia = {}
  if (input.reference !== undefined) media.reference = image(input.reference)
  if (input.references !== undefined) media.references = input.references.map(image)
  if (input.firstFrame !== undefined) media.firstFrame = image(input.firstFrame)
  if (input.lastFrame !== undefined) media.lastFrame = image(input.lastFrame)
  if (input.resolution !== undefined) media.resolution = input.resolution
  return media
}

/** Resolve once before scheduling any billable requests, including multi-shot jobs. */
export async function readVideoReference(ctx: Context, value: unknown, provider: VideoProvider, model: string) {
  const ref = videoReference(value, provider, model)
  const limit = ctx.attachments.imageLimits.maxImageBytes
  if (ref.bytes > limit) throw new Error('Video reference image too large')
  const stored = await ctx.attachments.readImage(ref, AbortSignal.timeout(15000))
  if (stored.ref.attachmentId !== ref.attachmentId || stored.ref.mediaType !== ref.mediaType
    || stored.data.byteLength !== ref.bytes || stored.data.byteLength > limit) throw new Error('Video reference image changed')
  return { mediaType: stored.ref.mediaType, data: Buffer.from(stored.data).toString('base64') }
}

export async function readVideoMedia(ctx: Context, media: VideoMedia, provider: VideoProvider, model: string) {
  const read = (value: unknown) => readVideoReference(ctx, value, provider, model)
  return {
    ...(media.reference ? { reference: await read(media.reference) } : {}),
    ...(media.references ? { references: await Promise.all(media.references.map(read)) } : {}),
    ...(media.firstFrame ? { firstFrame: await read(media.firstFrame) } : {}),
    ...(media.lastFrame ? { lastFrame: await read(media.lastFrame) } : {}),
    ...(media.resolution ? { resolution: media.resolution } : {}),
  }
}
