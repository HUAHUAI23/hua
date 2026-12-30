import type { MinaLocale } from '@mina/i18n'
import type { MediaViewingFailure, WatchObservation } from '@mina/contracts/modules/production/edit-protocol'
import { label } from '../studio-ports'

type Watched = Extract<WatchObservation, { method: 'video' | 'frames' | 'audio' | 'waveform' }>

export function watchStatistics(observations: WatchObservation[]) {
  const watched = observations.filter((observation): observation is Watched => !('error' in observation))
  const failedCount = observations.length - watched.length
  const comparisonFailures = watched.filter(observation => observation.comparisonFailure).length
  return {
    watched,
    failedCount,
    comparisonFailures,
    status: !watched.length ? 'failed' as const : failedCount || comparisonFailures ? 'partial' as const : 'succeeded' as const,
    watchCacheHitCount: watched.filter(observation => observation.cached).length,
    watchVideoCount: watched.filter(observation => observation.method === 'video').length,
    watchFrameCount: watched.filter(observation => observation.method === 'frames').length,
    watchFallbackCount: watched.filter(observation => observation.fallbackReason || observation.method === 'waveform').length,
    watchTokens: watched.reduce((total, observation) => total + observation.tokens, 0),
  }
}

export function watchSummary(observations: WatchObservation[], locale: MinaLocale): string {
  const { watched, failedCount, comparisonFailures } = watchStatistics(observations)
  const waveforms = watched.filter(item => item.method === 'waveform').length
  if (waveforms) return label(locale,
    `Observed ${watched.length - waveforms} materials. Measured waveform only for ${waveforms}. Failed: ${failedCount}.`,
    `已观察 ${watched.length - waveforms} 个素材，另有 ${waveforms} 个仅测量了波形，${failedCount} 个失败。`)
  return label(locale, `Observed ${watched.length}/${observations.length} materials; ${failedCount} failed.`, `已观看 ${watched.length}/${observations.length} 个素材，${failedCount} 个失败。`)
    + (comparisonFailures ? label(locale, ` ${comparisonFailures} comparisons failed; their observations are retained.`, ` ${comparisonFailures} 个对照判断失败，已保留观看结果。`) : '')
}

const seconds = (value: number) => `${Math.round(value * 100) / 100}`
const span = (item: { from: number; to: number }) => `${seconds(item.from)}–${seconds(item.to)}s`
const joined = (parts: Array<string | undefined>) => parts.map(part => part?.trim()).filter(Boolean).join(' | ')
const failureLine = (failure: MediaViewingFailure | undefined, error: string) =>
  failure ? `${failure.code} (${failure.stage}): ${failure.message}${failure.cause ? ` — ${failure.cause}` : ''}${failure.issues?.length ? ` [${failure.issues.join('; ')}]` : ''}` : error
const retriedLine = (observation: WatchObservation, zh: boolean) => observation.retriedAfter ? (zh ? `第一次观看连接失败（${observation.retriedAfter}），已重看一次。` : `The first attempt lost its connection (${observation.retriedAfter}); it was watched once more.`) : undefined

/**
 * One material as the agent reads it: every observed fact with its source time, in the order it
 * was seen. Nothing is summarised away; what does not fit the agent's window is read in full with
 * read_result.
 */
export function renderObservation(observation: WatchObservation, locale: MinaLocale): string {
  const zh = locale === 'zh-Hans'
  if ('error' in observation) {
    const retried = retriedLine(observation, zh)
    return `### ${observation.id}${observation.mediaObjectId ? ` · ${observation.mediaObjectId}` : ''}\n${zh ? '观看失败' : 'Not observed'}: ${failureLine(observation.failure, observation.error)}${retried ? `\n${retried}` : ''}`
  }
  const { result } = observation
  const head = [
    `### ${observation.id} · ${observation.mediaObjectId}`,
    `${zh ? '范围' : 'range'} ${seconds(observation.range[0] / 1000)}–${seconds(observation.range[1] / 1000)}s (${observation.range[0]}–${observation.range[1]} ms${observation.sourceDurationMs !== undefined ? zh ? `，素材长 ${observation.sourceDurationMs} ms` : ` of ${observation.sourceDurationMs} ms` : ''}) · ${observation.method === 'video' ? (zh ? '看视频' : 'video') : observation.method === 'frames' ? (zh ? '看帧' : 'frames') : observation.method}${observation.cached ? (zh ? ' · 缓存' : ' · cached') : ''}${observation.fallbackReason ? ` · ${zh ? '视频失败后改看帧' : 'fell back to frames'}: ${observation.fallbackReason}` : ''}`,
  ]
  const lines: string[] = [...head]
  const retried = retriedLine(observation, zh)
  if (retried) lines.push(retried)
  if (result.summary.trim()) lines.push(`${zh ? '概要' : 'Summary'}: ${result.summary.trim()}`)
  if (observation.method === 'audio' || observation.method === 'waveform') {
    lines.push((zh ? '静音区间（实测）' : 'Measured silence') + ' ' + JSON.stringify(result.sound.pauses))
    return lines.join('\n')
  }
  if (result.cuts) lines.push(result.cuts.length
    ? `${zh ? '硬切（实测）' : 'Hard cuts (measured)'}: ${result.cuts.map(cut => `${seconds(cut)}s`).join(', ')}`
    : zh ? '硬切（实测）: 无，整段是一个连续画面' : 'Hard cuts (measured): none; the range is one continuous picture')
  if (result.picture.length) {
    lines.push(zh ? '画面:' : 'Picture:')
    for (const item of result.picture) lines.push(`- ${span(item)} ${joined([item.place, item.people, item.action, item.expression, item.body ? `${zh ? '身体' : 'body'}: ${item.body}` : undefined, item.gaze ? `${zh ? '视线' : 'eyelines'}: ${item.gaze}` : undefined, item.camera, item.lens ? `${zh ? '焦段与景深' : 'lens'}: ${item.lens}` : undefined, item.light ? `${zh ? '光' : 'light'}: ${item.light}` : undefined, item.words ? `${zh ? '文字' : 'words'}: ${item.words}` : undefined])}`)
  }
  lines.push(result.defects.length ? (zh ? '瑕疵:' : 'Defects:') : (zh ? '瑕疵: 未观察到' : 'Defects: none observed'))
  for (const item of result.defects) lines.push(`- ${span(item)} ${joined([item.kind, item.note])}`)
  if (result.usable.length) {
    lines.push(zh ? '可用段:' : 'Usable:')
    for (const item of result.usable) lines.push(`- ${span(item)} ${item.note.trim()}`)
  }
  const speech = result.sound.speech.map(item => `${span(item)}${item.text ? ` “${item.text}”` : zh ? ' (内容未识别)' : ' (not recognized)'}`)
  const pauses = result.sound.pauses.map(span)
  lines.push(`${zh ? '声音' : 'Sound'}: ${speech.length ? `${zh ? '语音' : 'speech'} ${speech.join('; ')}` : zh ? '无语音' : 'no speech'}${pauses.length ? ` · ${zh ? '停顿' : 'pauses'} ${pauses.join(', ')}` : ''}${result.sound.recognized ? '' : zh ? ' · 语音内容未转写' : ' · speech not transcribed'}`)
  if (observation.comparison) lines.push(`${zh ? '对照' : 'Comparison'}: ${observation.comparison.trim()}`)
  if (observation.comparisonFailure) lines.push(`${zh ? '对照失败' : 'Comparison failed'}: ${failureLine(observation.comparisonFailure, '')}`)
  return lines.join('\n')
}

/** The whole viewing as text: the count first, then each material's facts. */
export function watchReport(observations: WatchObservation[], locale: MinaLocale, notes: string[] = []): string {
  return [watchSummary(observations, locale), ...notes, ...observations.map(observation => renderObservation(observation, locale))].join('\n\n')
}

/** Per material, what the job settled without repeating the facts the report already carries. */
export function watchIndex(observations: WatchObservation[]) {
  return observations.map(observation => 'error' in observation
    ? { id: observation.id, ...(observation.mediaObjectId ? { mediaObjectId: observation.mediaObjectId } : {}), status: 'failed' as const, ...(observation.failure ? { failure: observation.failure } : { error: observation.error }) }
    : { id: observation.id, mediaObjectId: observation.mediaObjectId, rangeMs: observation.range, method: observation.method, cached: observation.cached,
      status: observation.comparisonFailure ? 'partial' as const : 'succeeded' as const, ...(observation.fallbackReason ? { fallbackReason: observation.fallbackReason } : {}) })
}
