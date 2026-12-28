/** 草稿保留毫秒。编辑时才把用户输入吸附到十分之一秒。 */
import type { ComposeDraft, ComposeIssue } from '@hua/compose/types'
import type { TranslateFn } from './locales.ts'

export type Clip = ComposeDraft['clips'][number]
export type Selection = { section: 'clips' | 'tracks' | 'captions'; index: number }

/** @returns 素材原件或视频封面的同源地址。 */
export function mediaUrl(id: string, poster = false) {
  return '/hua/media/' + encodeURIComponent(id) + (poster ? '?v=poster' : '')
}

/** @returns 显示用秒数，未填写的时间保留空位。 */
export function seconds(ms: number, t: TranslateFn) {
  return Number.isFinite(ms) ? (ms / 1000).toFixed(1) + ' ' + t('composeSecond') : '—'
}

/** 与 mina 的 editTimeline 相同，叠化占用两段的交集。hua 将叠化记在前一段。 */
export function layoutClips(clips: readonly Clip[]) {
  let end = 0
  let overlap = 0
  return clips.map(clip => {
    // 无效区间也要留出可选区域，不能让后续片段消失。
    const span = clip.outMs > clip.inMs ? clip.outMs - clip.inMs : 100
    const incoming = overlap < span ? overlap : 0
    const start = end - incoming
    end = start + span
    overlap = clip.dissolveMs > 0 && clip.dissolveMs + incoming < span ? clip.dissolveMs : 0
    return { start, span, end, clip, incoming }
  })
}

/** 拖动时限制在原件内，短于一步的原件允许保留整段。 */
export function trim(clip: Clip, edge: 'inMs' | 'outMs', deltaMs: number, duration: number) {
  const value = Math.round((clip[edge] + deltaMs) / 100) * 100
  return edge === 'inMs'
    ? Math.max(0, Math.min(value, clip.outMs - 100))
    : Math.min(duration, Math.max(value, clip.inMs + 100))
}

/** @returns 不能序列化为数字的未填字段，在发送预检请求前定位到对应行。 */
export function incomplete(draft: ComposeDraft): ComposeIssue[] {
  return (['clips', 'tracks', 'captions'] as const).flatMap(section =>
    draft[section].flatMap((row, index) => Object.values(row).some(v => typeof v === 'number' && !Number.isFinite(v))
      ? [{ section, index, code: 'incomplete' }] : []))
}

/** @returns 把预检字段和错误码转换为修改建议。 */
export function issueText({ code, section }: ComposeIssue, t: TranslateFn) {
  switch (code) {
    case 'incomplete': return t('composeIncomplete')
    case 'dissolveMs': return t('composeBadFade')
    case 'gain': return t('composeBadGain')
    case 'atMs': return t('composeBadOffset')
    case 'text': return t('composeBadText')
    case 'HUA_COMPOSE_NO_SPACE': return t('composeSpace')
    case 'HUA_COMPOSE_UNSUPPORTED': return t('composeUnsupported')
    case 'missing_output': return t('composeBadTake')
    case 'mediaId':
    case 'HUA_COMPOSE_MEDIA_UNAVAILABLE': return t(section === 'tracks' ? 'composeBadMusic' : 'composeBadMedia')
    default:
      if (section === 'captions') return t('composeBadCaption')
      if (section === 'clips' || section === 'tracks') return t('composeBadRange')
      return t('composeInvalid')
  }
}
