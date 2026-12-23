import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ChevronDown, Clapperboard, Copy, Download, Film, Layers, LoaderCircle, Play, RefreshCw, Sparkles, PanelsTopLeft, ArrowLeft, RotateCw } from 'lucide-react'
import { IMPORT_ROUTE, imageUrlFor, MAX_147AI_IMAGES, previewUrlFor, thumbUrlFor, VIDEO_RATIOS, VIDEO_RESOLUTIONS, videoUrl, type VideoHistoryAsset, type VideoStudioInput, type VideoStudioState, type VideoStudioTask } from '../shared.js'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { add147Images, isPendingRequest, needs147Review, remove147Image, running, studioEntries, studioSelection, switch147Channel, useStudioVideos, planRequest, usePlanStatus, videoInputFromAsset, videoRequest, type StudioImageSlot } from './video-studio-state.js'
import { VideoClipStrip, VideoThumbnail } from './video-view.js'
import { VIDEO_STUDIO_STYLE } from './video-studio-style.js'

import { supportsVideoReference, durationRange, inputError, isOmni147, sameShot, splitDuration, totalSeconds, videoMediaError, videoRatioReport, type VideoPlan } from '../video-plan.js'
import { DurationPicker, ShotBoard, repartition } from './video-board.js'

function Elapsed({ task }: { task: VideoStudioTask }) {
  const [now, setNow] = useState(Date.now)
  const start = useRef(now - task.elapsed_seconds * 1000)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - start.current) / 1000))
  return <span>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
}

interface StudioProps {
  lang: 'zh' | 'en'
  initialImage?: VideoStudioInput['reference']
  initialPrompt?: string
  initialSource?: { asset: VideoHistoryAsset; parentId?: string }
  workspaceId?: string | undefined
  initialPlan?: VideoPlan
  onReturn?: ((plan?: VideoPlan) => void) | undefined
}

interface StudioDraft {
  draft: VideoStudioInput
  sourceModel?: string | undefined
  plan?: VideoPlan | undefined
  switched?: string
}

/** Only the existing single-Google shortcut may choose an image provider implicitly. */
export function studioImageChannel(channels?: VideoStudioState['channels'], current?: VideoStudioState['channels'][number]) {
  if (current && supportsVideoReference(current.provider, current.model)) return current
  if (current?.provider === '147ai') return
  const eligible = channels?.filter(channel => channel.configured && supportsVideoReference(channel.provider, channel.model))
  return eligible?.length === 1 && eligible[0]?.provider === 'google' ? eligible[0] : undefined
}

function localDraft(key: string, fallback: VideoStudioInput): StudioDraft {
  try {
    const input = JSON.parse(sessionStorage.getItem(key) ?? 'null') as (VideoStudioInput & { studioModel?: string }) | null
    if (input && typeof input.prompt === 'string' && typeof input.size === 'string' && !videoMediaError(input, input.provider)
      && (!input.shots || Array.isArray(input.shots) && Array.isArray(input.shotSeconds) && input.shotSeconds.length === input.shots.length)) {
      const { studioModel, ...draft } = input
      return { draft, sourceModel: typeof studioModel === 'string' ? studioModel : undefined }
    }
  } catch { /* storage may be disabled */ }
  return { draft: fallback }
}

export function VideoStudio({ lang, initialImage, initialPrompt = '', initialSource, workspaceId, initialPlan, onReturn }: StudioProps) {
  const zh = lang === 'zh'
  const { items, tasks, channels, defaultSource, error, reload } = useStudioVideos(zh)
  const storageKey = 'dsh-ig-video-draft:' + (workspaceId ?? 'local')
  const destination = workspaceId ? { workspaceId } : {}
  const empty = { prompt: initialPrompt, size: '9:16', ...destination }
  const [savedDraft] = useState(() => localDraft(storageKey, empty))
  const [previous, setPrevious] = useState<StudioDraft | undefined>(() => initialSource || initialImage ? savedDraft : undefined)
  const [draft, update] = useState<VideoStudioInput>(() => initialPlan?.input ?? (initialImage
    ? { ...empty, reference: initialImage, size: initialImage.width >= initialImage.height ? '16:9' : '9:16' }
    : initialSource
    ? { ...videoInputFromAsset(initialSource.asset), ...destination }
    : initialPrompt || onReturn ? empty : savedDraft.draft))
  const [sourceModel, setSourceModel] = useState(initialPlan?.model ?? initialSource?.asset.model
    ?? (initialImage || initialPrompt || onReturn ? undefined : savedDraft.sourceModel))
  const [plan, setPlan] = useState(initialPlan)
  // Restore tracking only, not the editor input or a mutable plan to save over.
  const [lastPlan, setLastPlan] = useState(() => {
    if (onReturn || initialSource || initialImage || initialPrompt || savedDraft.draft.provider !== '147ai') return
    try { return sessionStorage.getItem(storageKey + ':last:147ai') ?? undefined } catch { return }
  })
  const [reviewed, setReviewed] = useState<string>()
  const [custom, setCustom] = useState<string>()
  const [selected, setSelected] = useState(initialSource?.parentId ?? initialSource?.asset.id ?? '')
  const [partId, setPartId] = useState(initialSource?.parentId ? initialSource.asset.id : '')
  function select(id: string) {
    setSelected(id)
    setPartId('')
  }
  const [editing, edit] = useState(!!draft.shots)
  const [submitting, setSubmitting] = useState(false)
  const [failure, setFailure] = useState('')
  const [referenceBusy, setReferenceBusy] = useState(false)
  const [broken, setBroken] = useState('')
  const lock = useRef(false)
  const draftRef = useRef<VideoStudioInput>(draft)
  const uploadVersion = useRef(0)
  const editor = useRef<HTMLTextAreaElement>(null)
  const referenceInput = useRef<HTMLInputElement>(null)
  const frameInput = useRef<HTMLInputElement>(null)
  const [imageIndex, setImageIndex] = useState(0)
  const preferred = draft.provider ? draft.provider === 'openai-compat' ? 'openai-compat:' + draft.channel : draft.provider : defaultSource
  const current = preferred ? channels?.find(c => c.id === preferred) : channels?.length === 1 ? channels[0] : undefined
  const range = durationRange(current?.provider, current?.model)
  const single147 = (current?.provider ?? draft.provider) === '147ai'
  const omni147 = isOmni147(current?.provider, current?.model)
  const editingModel = single147 && current?.model.trim().toLowerCase() === 'omni-fast-v2v'
  const modelChanged = current?.provider === '147ai' && sourceModel && sourceModel.trim().toLowerCase() !== current.model.trim().toLowerCase()
  const imageChannel = studioImageChannel(channels, current)
  const channelHint = zh ? '请先选择支持图片的渠道：147AI omni-fast 或 Google 原生 Gemini Omni。' : 'Choose an image channel first: 147AI omni-fast or native Google Gemini Omni.'
  const wideOrTall = current?.provider === 'google' || (current?.provider === '147ai' && !omni147)
  const { prompt, size, shots, shotSeconds } = draft
  const input: VideoStudioInput = current
    ? (() => {
      const { channel: _channel, ...withoutChannel } = draftRef.current
      return { ...withoutChannel, provider: current.provider, ...(current.provider === 'openai-compat' && current.channel ? { channel: current.channel } : {}) }
    })()
    : draft
  const total = totalSeconds(input)
  const invalid = inputError(input, range)
  const reused = plan?.model === current?.model ? (plan?.reuse ?? []).filter(i => sameShot(plan!.input, input, i)) : []
  const requests = (shots?.length ?? 1) - reused.length
  const restoring = !plan && single147 ? lastPlan : undefined
  const tracked = usePlanStatus(plan?.task ? plan.id : restoring)
  const result = restoring && (tracked.plan?.input.provider !== '147ai' || tracked.plan.input.workspaceId !== workspaceId)
    ? undefined : tracked.plan ?? plan
  const latest = result?.task
  const checkingLast = !!restoring && !tracked.plan
  const review = needs147Review(latest, input, reviewed)
  const recentTasks = useMemo(() => latest ? [latest, ...tasks] : tasks, [latest, tasks])
  const duplicate = recentTasks.some(task => isPendingRequest(task, input))
  const pendingChange = custom !== undefined && Number(custom) !== total
  const references = draft.reference ? [draft.reference] : draft.references ?? []
  const images: { slot: StudioImageSlot; image: ImageAttachmentRef; label: string }[] = references.map((image, index) => ({
    slot: 'reference', image, label: single147 ? (zh ? '参考图 ' : 'Image ') + (index + 1) : (zh ? '视频参考图' : 'Video reference'),
  }))
  if (draft.firstFrame) images.push({ slot: 'firstFrame', image: draft.firstFrame, label: zh ? '首帧' : 'First frame' })
  if (draft.lastFrame) images.push({ slot: 'lastFrame', image: draft.lastFrame, label: zh ? '尾帧' : 'Last frame' })
  const previewImage = images[imageIndex] ?? images[0]
  const [unreadable, setUnreadable] = useState<string[]>([])
  function fallbackImage(img: HTMLImageElement, image: ImageAttachmentRef) {
    const src = imageUrlFor(image)
    if (img.getAttribute('src') === src) setUnreadable(ids => ids.includes(image.attachmentId) ? ids : [...ids, image.attachmentId])
    else img.src = src
  }
  const referenceIssue = !images.length ? '' : images.some(({ image }) => !['image/png', 'image/jpeg', 'image/webp'].includes(image.mediaType))
    ? zh ? '请使用 PNG、JPEG 或 WebP 参考图。' : 'Use a PNG, JPEG or WebP reference.'
    : images.some(({ image }) => unreadable.includes(image.attachmentId)) ? zh ? '图片加载失败，请移除后重新选择。' : 'Remove and reselect the unavailable image.'
    : channels && !supportsVideoReference(current?.provider, current?.model)
      ? zh ? '请移除图片，或选择支持图片的渠道（147AI omni-fast、Google 原生 Gemini Omni）。' : 'Remove the images or select a supported channel (147AI omni-fast or native Google Gemini Omni).'
      : ''
  const invalidRatio = invalid === 'ratio' || (wideOrTall && size === '1:1')
  const invalidResolution = invalid === 'resolution' || (!!current && draft.resolution !== undefined && !omni147)
  const ready = !checkingLast && !review && !referenceIssue && !editingModel && !modelChanged && !invalidResolution && !invalidRatio && current?.configured && !invalid && !pendingChange && !submitting && !referenceBusy && !duplicate && !error
  const clips = useMemo(() => studioEntries(items, recentTasks), [items, recentTasks])
  const { entry, partIndex } = studioSelection(clips, selected, partId)
  const showReference = !!previewImage && !selected
  const clip = entry ?? (onReturn || showReference ? undefined : clips[0])
  const task = clip?.task
  const parts = clip?.parts
  const activeIndex = clip?.asset || task ? partIndex : Math.max(0, partIndex)
  const asset = parts?.[activeIndex] ?? clip?.asset
  const previewPrompt = parts?.[activeIndex]?.prompt ?? clip?.asset?.storyboard?.prompt ?? asset?.prompt ?? clip?.prompt ?? ''
  const board = !single147 && editing && !!shots
  const states = zh
    ? { submitting: '正在提交', processing: '视频生成中', downloading: '正在保存', failed: '生成失败', timeout: '生成超时', completed: '已完成' }
    : { submitting: 'Submitting', processing: 'Generating', downloading: 'Saving', failed: 'Failed', timeout: 'Timed out', completed: 'Completed' }
  const example = zh ? '一列红色小火车沿海岸驶过，夕阳洒在海面，镜头从山坡缓缓拉远。'
    : 'A little red train travels along the coast. The camera pulls back from the hillside at sunset.'
  useEffect(() => {
    if (!sourceModel && current?.provider === '147ai') setSourceModel(current.model)
    if (!onReturn) {
      const saved = single147 ? { ...draft, provider: '147ai', studioModel: sourceModel ?? current?.model } : draft
      try { sessionStorage.setItem(storageKey, JSON.stringify(saved)) } catch { /* optional */ }
    }
  }, [storageKey, draft, onReturn, single147, sourceModel, current?.model])
  useEffect(() => {
    if (latest && !running(latest)) reload()
  }, [latest?.status])
  function change(value: VideoStudioInput) {
    draftRef.current = value
    setPrevious(old => old?.switched ? old : undefined)
    if (value.shots !== shots || value.shotSeconds !== shotSeconds || value.provider !== draft.provider) setCustom(undefined)
    update(value)
    setFailure('')
    if (value.shots !== shots) edit(!!value.shots)
  }
  function usePrompt(text: string) {
    change({ ...draft, prompt: text })
    editor.current?.focus()
  }
  async function addImages(files: File[], slot: StudioImageSlot = 'reference') {
    if (!files.length || referenceBusy || lock.current) return
    if (!channels || (single147 && !omni147) || !imageChannel) {
      setFailure(channelHint)
      return
    }
    const available = omni147 && slot === 'reference' ? MAX_147AI_IMAGES - references.length : 1
    if (files.length > available) {
      setFailure(zh ? `本次最多可添加 ${available} 张图片。` : `You can add up to ${available} more image(s).`)
      return
    }
    if (files.some(file => !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))) {
      setFailure(zh ? '请选择 PNG、JPEG 或 WebP 图片。' : 'Choose a PNG, JPEG, or WebP image.')
      return
    }
    if (files.some(file => file.size <= 0 || file.size > 10 * 1024 * 1024)) {
      setFailure(zh ? '请选择非空图片，每张不超过 10 MB。' : 'Use non-empty images up to 10 MB each.')
      return
    }
    lock.current = true
    setReferenceBusy(true)
    setFailure('')
    const uploadStart = { provider: draft.provider, channel: draft.channel, size: draft.size, version: uploadVersion.current }
    try {
      const form = new FormData()
      for (const file of files) form.append('images', file, file.name || 'video-reference.' + file.type.slice('image/'.length))
      const response = await fetch(IMPORT_ROUTE, { method: 'POST', credentials: 'same-origin', body: form })
      if (!response.ok) throw new Error('HTTP ' + String(response.status))
      const payload = await response.json() as { images?: { attachment?: ImageAttachmentRef }[]; failures?: unknown[] }
      if (uploadVersion.current !== uploadStart.version) return
      const imported = (payload.images ?? []).map(item => item.attachment).filter((image): image is ImageAttachmentRef => !!image)
      if (payload.failures?.length || imported.length !== files.length) throw new Error(zh ? '图片未全部上传，未修改草稿，请重试。' : 'Image upload incomplete. Draft unchanged. Try again.')
      const latest = draftRef.current
      if (omni147) {
        const next = add147Images({ ...latest, provider: '147ai' }, slot, imported)
        if (!next) throw new Error(zh ? '无法添加，请检查图片数量及首尾帧。' : 'Check the number of references or frame order.')
        change(next)
        setImageIndex(images.length)
        select('')
        return
      }
      // Preserve the existing Google shortcut but never auto-route an upload to 147AI.
      if (latest.provider === '147ai') return
      const reference = imported[0]!
      const ratio = reference.width >= reference.height ? '16:9' : '9:16'
      const next = { ...latest, reference, ...(latest.size === uploadStart.size ? { size: ratio } : {}) }
      const latestChannel = channels?.find(channel => channel.id === (latest.provider === 'openai-compat' ? 'openai-compat:' + latest.channel : latest.provider))
      if (imageChannel.provider === 'google' && uploadStart.provider === latest.provider && uploadStart.channel === latest.channel
        && !supportsVideoReference(latestChannel?.provider, latestChannel?.model)) {
        delete next.channel
        next.provider = 'google'
      }
      change(next)
      select('')
    } catch (cause) {
      if (uploadVersion.current === uploadStart.version) setFailure((cause as Error).message || (zh ? '图片上传失败，请重试。' : 'Image upload failed.'))
    } finally {
      setReferenceBusy(false)
      lock.current = false
    }
  }
  useEffect(() => {
    if (single147 && !omni147) return
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      const plainText = event.clipboardData?.getData('text/plain') ?? ''
      if (target?.matches('textarea, input, [contenteditable="true"]') || target?.isContentEditable) {
        if (plainText.trim()) return
      }
      const files = Array.from(event.clipboardData?.items ?? [])
        .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
        .map(item => item.getAsFile()).filter((item): item is File => item !== null)
      if (!files.length) return
      event.preventDefault()
      if (draft.lastFrame) setFailure(zh ? '如需更换尾帧，请先移除现有尾帧。' : 'Remove the current last frame before replacing it.')
      else void addImages(files, draft.firstFrame ? 'lastFrame' : 'reference')
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  })
  function reuseSettings(source: VideoHistoryAsset) {
    uploadVersion.current++
    setImageIndex(0)
    change({ ...videoInputFromAsset(source), ...destination })
    setPrevious({ draft, plan, sourceModel })
    setSourceModel(source.model)
    setCustom(undefined)
    setPlan(undefined)
  }
  function setChannel(id: string) {
    const next = channels?.find(c => c.id === id)
    if (!next) return
    if (next.provider === '147ai' || single147) {
      uploadVersion.current++
      setImageIndex(0)
      const fresh = switch147Channel(draft, next)
      const discarded = [
        images.length && !fresh.reference ? zh ? `${images.length} 张图片` : `${images.length} image(s)` : '',
        draft.resolution ?? '',
        shots ? zh ? `${shots.length} 段分镜` : `${shots.length} shots` : draft.seconds ? `${draft.seconds}s` : '',
        referenceBusy ? zh ? '待导入图片' : 'pending uploads' : '',
      ].filter(Boolean)
      const switched = discarded.length ? zh ? '切换渠道后已移除：' + discarded.join('、') : 'Channel change removed: ' + discarded.join(', ')
        : zh ? '已切换渠道' : 'Channel changed'
      change(fresh)
      setPrevious({ draft, plan, sourceModel, switched })
      setSourceModel(next.model)
      setCustom(undefined)
      return
    }
    const { channel: _channel, ...base } = draft
    change({ ...base, provider: next.provider, ...(next.provider === 'openai-compat' && next.channel ? { channel: next.channel } : {}) })
  }
  async function submit(generate = true) {
    if (!current || !ready || lock.current) return
    lock.current = true
    setPrevious(undefined)
    setSubmitting(true)
    setFailure('')
    let saved: VideoPlan | undefined
    try {
      const prior = plan?.task ? undefined : plan
      saved = await planRequest(prior?.id ?? crypto.randomUUID(), { action: 'save', input, model: current.model, revision: prior?.revision ?? 0 })
      setPlan(saved)
      if (generate) {
        // Remember the ID before asking the host to submit: even that response may be lost.
        if (!onReturn && current.provider === '147ai') {
          setLastPlan(saved.id)
          try { sessionStorage.setItem(storageKey + ':last:147ai', saved.id) } catch { /* optional */ }
        }
        const created = await planRequest(saved.id, { action: 'generate', revision: saved.revision })
        setPlan(created)
        select(created.task!.task_id)
        edit(false)
        if (!onReturn && current.provider !== '147ai') {
          try { sessionStorage.setItem(storageKey + ':last', created.id) } catch { /* optional */ }
        }
      }
      onReturn?.(saved)
    } catch (cause) {
      if (saved) {
        const recovered = await planRequest(saved.id, { action: 'read' }).catch(() => undefined)
        if (recovered?.task) {
          setPlan(recovered)
          select(recovered.task.task_id)
          edit(false)
          onReturn?.(recovered)
          return
        }
      }
      setFailure((cause as Error).message + (zh ? '。请先检查任务，避免重复提交。' : '. Check recent tasks before resubmitting.'))
    } finally {
      reload()
      setSubmitting(false)
      lock.current = false
    }
  }
  // Finishing accepted upstream work is free and never submits a request.
  async function resumeTask(target: VideoStudioTask) {
    try {
      if (target.planId) await planRequest(target.planId, { action: 'resume' })
      else await videoRequest('?resume=' + encodeURIComponent(target.task_id), { method: 'POST' })
      setFailure('')
    } catch (cause) { setFailure((cause as Error).message) }
    finally {
      reload()
      tracked.reload()
    }
  }
  async function fork(old: VideoPlan, redo?: number) {
    try {
      const next = await planRequest(old.id, { action: 'fork', revision: old.revision, ...(redo === undefined ? {} : { redo }) })
      uploadVersion.current++
      setPrevious(undefined)
      setSourceModel(next.model)
      setPlan(next)
      change(next.input)
      edit(!!next.input.shots)
    } catch (cause) { setFailure((cause as Error).message) }
  }
  const multiTimes = splitDuration(range, total || Math.max(10, range.min * 2), 2) ?? [range.min, range.min]
  const props = { zh, input: draft, range, update: change }

  return <section className="dsh-ig-workbench ig-vs">
    <style>{VIDEO_STUDIO_STYLE}</style>
    <div className="ig-vs-grid">
      <aside className="ig-vs-history">
        <header>{zh ? '最近' : 'Recent'}<button type="button" aria-label={zh ? '刷新' : 'Refresh'} onClick={reload}><RefreshCw size={14} /></button></header>
        <div className="ig-vs-list">
          {!clips.length && <span className="ig-vs-none">{zh ? '暂无记录' : 'No clips'}</span>}
          {clips.map(({ id, asset, parts, task, prompt }) => {
            const cover = asset ?? (!task ? parts?.[0] : undefined)
            const count = parts?.length ? parts.length + (zh ? ' 段' : ' clips') : ''
            const label = count ? count + ' · ' + prompt : prompt
            return <button type="button" key={id} title={label} aria-label={label} aria-pressed={id === clip?.id} onClick={() => { select(id); edit(false) }}>
              {cover ? <>
                <VideoThumbnail asset={cover} />
                {count && <span className="ig-vs-stack"><Layers size={11} />{count}</span>}
                {asset && <span><Play size={10} fill="currentColor" />{Number(asset.seconds.toFixed(1))}s</span>}
              </> : task && <>
                {running(task) ? <LoaderCircle className="ig-vs-spin" size={18} /> : <AlertCircle size={18} />}
                {states[task.status]}
              </>}
            </button>
          })}
        </div>
      </aside>
      <div className="ig-vs-preview">
        {board ? <>
          <header><b><PanelsTopLeft size={16}/>{zh ? '镜头设计' : 'Shots'}</b>
            {clip && <button type="button" onClick={() => edit(false)}><Play size={14}/>{zh ? '查看作品' : 'Preview'}</button>}
          </header>
          <ShotBoard {...props} reused={reused}/>
        </> : <>
        <header>
          <b><Film size={16} />{showReference ? previewImage.label : zh ? '视频预览' : 'Preview'}</b>
          {!single147 && shots && <button type="button" onClick={() => edit(true)}><PanelsTopLeft size={14}/>{zh ? '分镜' : 'Shots'}</button>}
          {asset && !onReturn ? <button type="button" disabled={submitting || referenceBusy} onClick={() => reuseSettings(asset)}>
            <Copy size={14} />{zh ? '复用设置' : 'Reuse settings'}</button>
            : clip && <button type="button" onClick={() => usePrompt(previewPrompt)}><Copy size={14} />{zh ? '复用提示词' : 'Use prompt'}</button>}
          {asset && <a href={videoUrl(asset.id) + '&download=1'} download={'video-' + asset.id + '.mp4'}><Download size={15} />{zh ? '下载' : 'Download'}</a>}
        </header>
        <div className="ig-vs-stage">
          {showReference ? <img key={previewImage.image.attachmentId} className="ig-vs-still" src={previewUrlFor(previewImage.image)} onError={e => fallbackImage(e.currentTarget, previewImage.image)} alt={previewImage.label} />
            : asset ? <video key={asset.id} src={videoUrl(asset.id)} controls playsInline preload="metadata" aria-label={asset.prompt} onError={() => setBroken(asset.id)} />
            : task ? <div className="ig-vs-message" role="status">
              {running(task) ? <LoaderCircle className="ig-vs-spin" size={34} /> : <AlertCircle size={34} />}
              <strong>{states[task.status]} {task.progress !== undefined && task.progress + '%'} · {running(task) ? <Elapsed key={task.task_id} task={task} /> : task.elapsed_seconds + 's'}</strong>
              {task.shot_count && <span>{zh ? '分镜' : 'Shots'} {task.finished_shots ?? 0} / {task.shot_count}</span>}
              <span>{task.error ?? (task.status === 'downloading'
                ? (zh ? '正在保存到素材库' : 'Saving to your library') + (task.downloadedBytes ? ' · ' + (task.downloadedBytes / 1048576).toFixed(2) + ' MB' : '')
                : (zh ? '可以离开此页面，DSH 会继续生成。' : 'DSH will keep working if you leave this page.'))}</span>
              {task.resumable && !running(task) && <button type="button" onClick={() => void resumeTask(task)}>
                <RotateCw size={14} />{zh ? '继续完成（不重新生成）' : 'Finish without regenerating'}</button>}
              <small>{task.model} · {videoRatioReport(task, zh) || task.size}{task.seconds ? ' · ' + task.seconds + 's' : ''}</small>
            </div> : <div className="ig-vs-message">
              <div className="ig-coast" aria-hidden="true">
                <svg viewBox="0 0 320 160" fill="none">
                  <circle cx="215" cy="67" r="35" fill="#ffe9b0"/>
                  <path d="M0 83L76 46 124 67 150 65 205 90 291 45 320 51V110H0" fill="#af7982"/>
                  <path d="M0 83L46 68 104 91 149 78 191 96 269 73 320 79V105H0" fill="#6c6481"/>
                  <path d="M0 96H320V160H0" fill="#7591a0"/>
                  <path d="M177 100h59m-51 6h31m-11 10h27m-20 5h36M138 115h26" stroke="#ffd6a0" strokeWidth="2"/>
                  <path d="M0 90L31 95 60 124 130 156H0M320 87L277 106 253 135 190 160H320" fill="#454562"/>
                  <path d="M-12 92H330M32 94V160M92 96V160M152 96V160M212 96V160M272 95V160" stroke="#30364f" strokeWidth="5"/>
                  <path d="M0 105L44 130 105 144 145 160H0M320 116L270 125 196 160H320" fill="#2e344b"/>
                  {[73,104,135,166].map(x=><g key={x}><rect x={x} y="78" width="30" height="12" rx="2" fill="#b93b34"/><path d={'M'+(x+3)+' 83h22'} stroke="#ffe0a5" strokeWidth="4" strokeDasharray="5 3"/></g>)}
                  <path d="M86 30l6 3 7-5m8 12 5 2 5-4" stroke="#593844" strokeWidth="1.8"/>
                </svg>
              </div>
              <strong>{zh ? '从一段描述开始' : 'Start with a scene'}</strong>
              <span>{zh ? '写下画面里的动作和镜头变化，生成后在这里播放。' : 'Describe the action and camera movement. Play the result here.'}</span>
              <button type="button" onClick={() => usePrompt(example)}><Sparkles size={14} />{zh ? '试试「海边列车」' : 'Try “Coastal train”'}</button>
            </div>}
        </div>
        {clip && parts && <VideoClipStrip key={clip.id} assets={parts} index={activeIndex} zh={zh}
          select={id => { setSelected(clip.id); setPartId(id) }}
          overview={clip.asset || task ? {
            label: clip.asset ? (zh ? '成片' : 'Film') : (zh ? '任务' : 'Task'),
            show: () => select(clip.id),
          } : undefined} />}
        {clip && <div className="ig-vs-info">
          {asset?.provider === '147ai' && <span>{videoRatioReport(asset, zh)}</span>}
          {asset && <span>{asset.model} · {asset.provider === '147ai' ? 'MP4 ' : ''}{asset.width} × {asset.height} · {asset.seconds}s · {(asset.bytes / 1048576).toFixed(1)} MB</span>}
          {asset && broken === asset.id && <div role="alert">{zh ? '视频加载失败，请检查源文件是否已移动、删除或修改。' : 'Check whether the video was moved, deleted or changed.'}</div>}
          {parts ? <details key={asset?.id ?? clip.id} className="ig-vs-prompt">
            <summary><span>{zh ? '提示词' : 'Prompt'}</span><span>{previewPrompt}</span><ChevronDown size={14} /></summary>
            <div>{previewPrompt}</div>
          </details> : <div>{previewPrompt}</div>}
          {(asset ?? task)?.warnings.map((warning, i) => <div key={i} role="note">{zh ? warning
            .replace(/^Requested (.+), received (.+)\.$/, '请求 $1，实际生成 $2。')
            .replace(/^Requested (.+), provider reported (.+)\.$/, '请求 $1，上游回报 $2。') : warning}</div>)}
        </div>}
        {result?.task && clip?.id === result.task.task_id && !running(result.task) && <div className="ig-takes">
          {result.task.clips?.map(c => <button type="button" key={c.id} onClick={() => void fork(result, c.shotIndex! - 1)}>
            <RotateCw size={12}/>{zh ? '重做第 ' + c.shotIndex + ' 段' : 'Redo shot ' + c.shotIndex}</button>)}
          {result.task.error && !result.task.resumable && !!result.task.clips?.length && (result.task.finished_shots ?? 0) < (result.task.shot_count ?? 0) &&
            <button type="button" onClick={() => void fork(result, -1)}>{zh ? '只补未完成片段' : 'Retry missing shots'}</button>}
        </div>}
        </>}
      </div>
      <form onSubmit={event => { event.preventDefault(); void submit() }}>
        <header><b><Clapperboard size={16} />{zh ? '视频创作' : 'Create video'}</b>
          {onReturn && <button type="button" onClick={() => onReturn()}><ArrowLeft size={14}/>{zh ? '返回对话' : 'Back to chat'}</button>}</header>
        {previous && <div className="ig-vs-handoff" role="status">
          <span>{previous.switched ? previous.switched
            : images.length && !shots ? zh ? `已带入 ${images.length} 张图片` : `${images.length} image(s) loaded` : shots ? zh ? '已带入 ' + shots.length + ' 段分镜' : shots.length + ' shots loaded'
            : zh ? '已带入视频设置' : 'Video settings loaded'}</span>
          <small>{size}{total ? ' · ' + total + 's' : ''}</small>
          <button type="button" disabled={referenceBusy} onClick={() => {
            uploadVersion.current++
            setImageIndex(0)
            setSourceModel(previous.sourceModel)
            setPlan(previous.plan)
            setCustom(undefined)
            change(previous.draft)
            setPrevious(undefined)
          }}>{previous.switched ? zh ? '恢复原草稿' : 'Restore draft' : zh ? '撤销' : 'Undo'}</button>
        </div>}
        <div className="ig-vs-settings">
          {!single147 && <div className="ig-modes">
            <button type="button" aria-pressed={!shots} onClick={() => change(repartition(draft, total ? [Math.min(total, range.max)] : [], zh))}>
              <Film size={15}/>{zh ? '单段' : 'Single'}</button>
            <button type="button" aria-pressed={!!shots} onClick={() => shots ? edit(true) : change(repartition(draft, multiTimes, zh))}>
              <PanelsTopLeft size={15}/>{zh ? '分镜' : 'Storyboard'}</button>
          </div>}
          <label>{zh ? '生成渠道' : 'Channel'}
            <select disabled={!channels?.length || submitting} value={current?.id ?? ''} onChange={event => setChannel(event.target.value)}>
              {!current && <option value="">{channels?.length ? (zh ? '请选择生成渠道' : 'Choose a channel') : channels ? (zh ? '未配置渠道' : 'No channels') : (zh ? '加载中…' : 'Loading…')}</option>}
              {channels?.map(c => <option value={c.id} key={c.id}>{c.label} · {c.model}</option>)}
            </select>
          </label>
          {channels && !current?.configured && <div role="note">{preferred && !current
            ? zh ? '原生成渠道已不可用，请重新选择。' : 'The original channel is unavailable. Choose another.'
            : !current && channels.length > 1
            ? zh ? '请为本次生成选择视频渠道，或在设置中指定默认渠道。' : 'Choose a video channel for this request or set a default in settings.'
            : zh ? '请在插件设置中为一个渠道或厂商填写视频模型、地址和 API Key。' : 'Set a video model, address and API key for a channel or provider in the plugin settings.'}</div>}
          {editingModel && <div role="alert">{zh ? '这里不支持视频编辑，请在设置中改用视频生成模型。' : 'Video editing is not supported here. Choose a generation model in settings.'}</div>}
          {modelChanged && !editingModel && <div role="alert">{zh ? `原模型为 ${sourceModel}，当前模型为 ${current.model}。请确认后再生成。`
            : `This draft used ${sourceModel}. Confirm the current model (${current.model}) before generating.`}
            <button type="button" onClick={() => setSourceModel(current.model)}>{zh ? '使用当前模型' : 'Use current model'}</button>
          </div>}
          {!!images.length && <div className={single147 ? 'ig-vs-images' : undefined}>
            {images.map(({ image, slot, label }, index) => {
              const removeBoth = slot === 'firstFrame' && !!draft.lastFrame
              const remove = removeBoth ? zh ? '移除首尾帧' : 'Remove both frames' : zh ? '移除' : 'Remove'
              return <div className="ig-vs-reference" key={slot + index + image.attachmentId}>
              <button type="button" title={(zh ? '预览' : 'Preview ') + label} aria-pressed={showReference && previewImage === images[index]}
                onClick={() => { setImageIndex(index); select(''); edit(false) }}>
                <img src={thumbUrlFor(image, 128)} alt={label}
                  onLoad={() => setUnreadable(ids => ids.includes(image.attachmentId) ? ids.filter(id => id !== image.attachmentId) : ids)}
                  onError={e => fallbackImage(e.currentTarget, image)} />
              </button>
              <div><strong>{shots ? zh ? '所有分镜共用参考图' : 'Reference for all shots' : label}</strong>
                {!single147 && <small>{zh ? '生成时随提示词发送，不锁定首帧' : 'Sent with your prompt. First frame may vary.'}</small>}</div>
              <button type="button" disabled={referenceBusy || submitting} aria-label={removeBoth ? remove : remove + (zh ? '' : ' ') + label}
                onClick={() => {
                  setImageIndex(0)
                  if (single147) change(remove147Image(draft, slot, index))
                  else { const { reference, ...rest } = draft; change(rest) }
                }}>{remove}</button>
            </div>})}
          </div>}
          {referenceIssue && <div role="alert">{referenceIssue}</div>}
          {!single147 && !images.length && !imageChannel && channels && <small>{channelHint}</small>}
          {(omni147 || (!single147 && !images.length && imageChannel)) && <div className="ig-vs-reference-add">
            {!draft.firstFrame && references.length < MAX_147AI_IMAGES && <>
              <input ref={referenceInput} type="file" accept="image/png,image/jpeg,image/webp" multiple={omni147} hidden
                onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void addImages(files) }} />
              <button type="button" disabled={referenceBusy || submitting} onClick={() => referenceInput.current?.click()}>
                <Sparkles size={14} />{zh ? '添加参考图' : 'Add reference'}{omni147 && ` ${references.length}/${MAX_147AI_IMAGES}`}
              </button>
            </>}
            {omni147 && !references.length && !draft.lastFrame && <>
              <input ref={frameInput} type="file" accept="image/png,image/jpeg,image/webp" hidden
                onChange={event => {
                  const files = Array.from(event.target.files ?? [])
                  event.target.value = ''
                  void addImages(files, draft.firstFrame ? 'lastFrame' : 'firstFrame')
                }} />
              <button type="button" disabled={referenceBusy || submitting} onClick={() => frameInput.current?.click()}>
                <Film size={14} />{draft.firstFrame ? zh ? '添加尾帧' : 'Add last frame' : zh ? '添加首帧' : 'Add first frame'}
              </button>
            </>}
            {referenceBusy ? <small role="status"><LoaderCircle className="ig-vs-spin" size={14} /> {zh ? '正在导入图片…' : 'Importing images…'}</small> : <small>{!omni147
              ? zh ? '也可以直接 Ctrl+V 粘贴。当前图片会随提示词发送，暂不保证严格首帧。' : 'You can also paste with Ctrl+V. The image is sent with the prompt and is not guaranteed to be an exact first frame.'
              : !images.length ? zh ? '不添加图片即为文生视频。可粘贴参考图，或选择首帧，二者不能混用。' : 'Leave empty for text only. Paste references or choose a first frame, not both.'
              : draft.firstFrame && !draft.lastFrame ? zh ? '可选择或粘贴尾帧。移除首帧后可改用参考图。' : 'Choose or paste an optional last frame. Remove the first frame to use references.'
              : draft.lastFrame ? zh ? '首尾帧将随提示词发送。移除首尾帧后可改用参考图。' : 'Both frames will be sent with the prompt. Remove both to use references.'
              : zh ? `按顺序发送 ${references.length} 张参考图。移除全部参考图后可添加首帧。` : `Sending ${references.length} reference(s) in order. Remove all to use a first frame.`}</small>}
          </div>}
          <label>{shots ? zh ? '公共提示词' : 'Shared prompt' : zh ? '提示词' : 'Prompt'}
            <textarea ref={editor} rows={4} maxLength={8000} value={prompt} onChange={e => change({ ...draft, prompt: e.target.value })}
              placeholder={zh ? '描述主体、动作、环境和镜头运动…' : 'Subject, action, setting and camera movement…'}
              onKeyDown={e => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void submit()
                }
              }} />
          </label>
          <div className="ig-vs-count">
            {asset && !board && !onReturn ? <button type="button" onClick={() => usePrompt(previewPrompt)}>{zh ? '仅复用提示词' : 'Use prompt only'}</button>
              : <button type="button" onClick={() => usePrompt(example)}>{zh ? '填入示例' : 'Use example'}</button>}
            {prompt.length} / 8000</div>
          <fieldset>
            <legend>{zh ? '画面比例' : 'Aspect ratio'}</legend>
            <div>{VIDEO_RATIOS.filter(ratio => !wideOrTall || ratio !== '1:1').map(ratio => <button type="button" key={ratio} aria-pressed={size === ratio} onClick={() => change({ ...draft, size: ratio })}>
              <i style={{ aspectRatio: ratio.replace(':', '/'), width: ratio === '9:16' ? 9 : 15 }} />{ratio}
            </button>)}</div>
          </fieldset>
          {omni147 && <label>{zh ? '分辨率' : 'Resolution'}
            <select value={draft.resolution ?? ''} onChange={event => {
              const { resolution: previous, ...rest } = draft
              const resolution = VIDEO_RESOLUTIONS.find(option => option === event.target.value)
              change({ ...rest, provider: '147ai', ...(resolution ? { resolution } : {}) })
            }}>
              <option value="">{zh ? '服务商默认' : 'Provider default'}</option>
              {VIDEO_RESOLUTIONS.map(option => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>}
          {single147 ? !editingModel && <small>{omni147 ? zh ? '147AI 仅生成单段视频，时长由服务商决定。' : '147AI generates a single clip. The provider sets its duration.'
            : zh ? '此模型仅支持单段文生视频，时长由服务商决定。' : 'This model supports a single text-only clip. The provider sets its duration.'}</small>
            : <DurationPicker key={current?.id} {...props} custom={custom} setCustom={setCustom}/>}
          {!single147 && shots && !board && <button type="button" className="ig-edit-shots" onClick={() => edit(true)}>
            <PanelsTopLeft size={14}/>{zh ? '编辑分镜' : 'Edit shots'} · {shotSeconds?.join(' + ')}s</button>}
          {invalidRatio && <div role="alert">{wideOrTall ? zh ? `当前画幅 ${size} 不受支持，请选择 16:9 或 9:16。` : `The current ratio (${size}) is unsupported. Choose 16:9 or 9:16.`
            : zh ? '请重新选择画面比例。' : 'Choose another aspect ratio.'}</div>}
          {invalidResolution && <div role="alert">{zh ? '当前模型不支持已选分辨率。' : 'The selected resolution is unsupported.'}
            <button type="button" onClick={() => { const { resolution, ...rest } = draft; change(rest) }}>{zh ? '恢复默认分辨率' : 'Reset resolution'}</button></div>}
          {invalid === 'media' && <div role="alert">{zh ? '请选择参考图或首尾帧，不能混用。尾帧必须搭配首帧。' : 'Choose references or frames, not both. A last frame requires a first frame.'}</div>}
          {invalid === 'time' && <div role="alert">{single147 ? <>{zh ? '147AI 不接受时长或分镜设置。' : '147AI does not accept durations or shots.'}
            <button type="button" onClick={() => {
              const { seconds, shots, shotSeconds, ...rest } = draft
              change(rest)
              setPrevious({ draft, plan, sourceModel })
            }}>{zh ? '移除时长和分镜' : 'Remove durations and shots'}</button></> : zh ? '时长超出当前模型范围，请调整秒数或分镜数。' : 'Adjust the duration or number of shots for this model.'}</div>}
          {invalid === 'shot' && <div role="alert">{zh ? '请为每段填写 1–2000 字的描述。' : 'Provide 1–2000 characters per shot.'}</div>}
          {checkingLast && !tracked.error && <div role="status">{zh ? '正在核对上次提交…' : 'Checking the previous submission…'}</div>}
          {(review || checkingLast && tracked.error) && <div role="alert">
            {zh ? '上次任务未确认完成。再次生成可能重复计费，请先核对 147AI 任务记录。' : 'The last job is unresolved. Check 147AI history before risking a second charge.'}
            {latest?.resumable && <button type="button" onClick={() => void resumeTask(latest)}>{zh ? '继续完成原任务' : 'Resume original job'}</button>}
            <button type="button" onClick={() => latest ? setReviewed(latest.task_id) : setLastPlan(undefined)}>{zh ? '已核对，允许重新生成' : 'Checked, allow new generation'}</button>
          </div>}
          {tracked.error && <button type="button" onClick={tracked.reload}>{zh ? '重新查询任务' : 'Check task again'}</button>}
          {(error || failure) && <div role="alert">{error || failure}</div>}
        </div>
        <footer>
          <small>{pendingChange ? (zh ? '请应用自定义时长，或收起取消' : 'Apply or close custom duration first') : shots ? (zh ? '各段独立生成后拼接，动作可能不连续。' : 'Joined clips may differ in motion.') : (zh ? '实际时长以成片为准，按渠道计费' : 'Actual length and cost depend on the provider.')}</small>
          {onReturn && initialPlan && <button className="ig-save" type="button" disabled={!ready} onClick={() => void submit(false)}>
            {zh ? '保存并返回对话' : 'Save and return to chat'}</button>}
          <button disabled={!ready} type="submit"><Sparkles size={16} />{duplicate ? (zh ? '此视频正在生成' : 'Already generating') : submitting ? (zh ? '正在提交…' : 'Submitting…')
            : shots ? (zh ? '生成 ' + requests + ' 段 · ' + requests + ' 次请求' : 'Generate · ' + requests + ' requests') : (zh ? '生成视频' : 'Generate video')}</button>
        </footer>
      </form>
    </div>
  </section>
}
