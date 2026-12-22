import { describe, expect, it } from 'vitest'
import type { Config } from '../src/config.js'
import { IMAGE_PROVIDERS, VIDEO_PROVIDERS } from '../src/shared.js'
import { videoRows, videoCredentialRefForWrite } from '../src/video-config.js'
import { selectVideoSource, videoSources } from '../src/video-sources.js'

describe('147AI native video source', () => {
  it('stays disabled until a video model is configured, never inheriting the image relay', () => {
    const config = { openaiCompatBaseURL: 'https://example.com/v1' } as Config
    expect(VIDEO_PROVIDERS).toContain('147ai')
    expect(IMAGE_PROVIDERS).not.toContain('147ai')
    expect(videoRows(config).find(row => row.id === '147ai')).toMatchObject({
      model: '', baseURL: 'https://nn.147ai.com/v1', keyRef: 'DSH_VIDEO_GEN_147AI_KEY', legacy: false,
    })
    expect(videoSources(config)).toHaveLength(0)
  })

  it('keeps a saved video credential and does not accept an OpenAI channel', () => {
    const keyRef = videoCredentialRefForWrite('147ai', undefined, 'DSH_VIDEO_GEN_147AI_KEY', true)
    expect(keyRef).toMatch(/^DSH_VIDEO_GEN_147AI_KEY_[A-Z0-9]+$/)
    const config = { videoSource: '147ai', videoChannels: {
      '147ai': { baseURL: 'https://example.com/v1', model: 'omni-fast', keyRef },
      'openai-compat:default': { baseURL: 'https://relay.example.com/v1', model: 'other', keyRef: undefined },
    } } as Config
    expect(selectVideoSource(config)).toMatchObject({ provider: '147ai', model: 'omni-fast', baseURL: 'https://example.com/v1', keyRef })
    expect(selectVideoSource(config, 'openai-compat').model).toBe('other')
    expect(() => selectVideoSource(config, '147ai', 'default')).toThrow(/channel/)
  })
})
