/** Source offsets address the untouched input, including CRLF and whitespace. */
export interface EpisodeMarker { start: number; end: number; episodeNumber: number; title: string }
/**
 * A run of headings whose numbering starts over: the source carries the same
 * episodes twice — an alternate take, a rewritten ending, a numbering slip.
 * Imported episode numbers are positional, so a repeat costs nothing downstream
 * and is reported for the author to resolve rather than rejected.
 */
export interface EpisodeRestart {
  /** The span of episode numbers the repeated run declares. */
  from: number
  to: number
  /** Source offsets of the repeated run itself. */
  start: number
  end: number
  /** Where the run sits among the markers, so its imported numbers can be named. */
  markerIndex: number
  length: number
  /**
   * The earlier run, offered as the thing this one replaces. Present only when
   * it declares exactly the same episodes, so replacing can never drop one.
   */
  previous?: { start: number; end: number }
}
export interface ScriptSourceLayout { bodyStart: number; bodyEnd: number; sourceLength: number }
export interface ScriptSourceAnalysis extends ScriptSourceLayout {
  markers: EpisodeMarker[]
  restarts: EpisodeRestart[]
  /** Only what no import can proceed without: a body that cannot be located. */
  issue?: 'reference_only' | 'multiple_bodies'
}

/** The episode length an import assumes when none was chosen. */
export const DEFAULT_EPISODE_SECONDS = 180
export const MAX_SCRIPT_BATCH_EPISODES = 200
export const MAX_SCRIPT_BATCH_CHARS = 500_000
const digits: Record<string, number> = { '〇': 0, '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 }
export const parseScriptOrdinal = (value: string): number => {
  const normalized = value.replace(/[０-９]/g, char => String(char.charCodeAt(0) - 0xff10))
  if (/^\d+$/.test(normalized)) return Number(normalized)
  if (!/[十百千]/.test(normalized)) return Number([...normalized].map(char => digits[char]).join(''))
  let result = 0, digit = 0
  for (const char of normalized) {
    const unit = ({ '十': 10, '百': 100, '千': 1000 } as Record<string, number>)[char]
    if (unit) { result += (digit || 1) * unit; digit = 0 } else digit = digits[char] ?? 0
  }
  return result + digit
}
const markerPattern = /^[ \t]*(?:#{1,6}[ \t]*)?(?:第[ \t]*([0-9０-９]{1,5}|[〇零一二两三四五六七八九十百千]{1,12})[ \t]*[集话話]|(?:EP|Episode)[ \t.]*([0-9]{1,5}))(?:[ \t]*[:：、.\-—][ \t]*|[ \t]+|(?=\r?$))([^\r\n]*)\r?$/gim

/** A short action or dialogue is valid. Only known title/heading material is excluded. */
export function hasScriptBody(source: string, titles: readonly string[] = []): boolean {
  const heading = new RegExp(markerPattern.source, 'i')
  const knownTitles = new Set(titles.map(title => title.trim().replace(/^#{1,6}\s*/, '')))
  return source.split(/\r?\n/).some(line => {
    const text = line.trim()
    const plain = text.replace(/^#{1,6}\s*/, '')
    return Boolean(text) && !heading.test(text) && !/^[-*_＝=]{3,}$/.test(text)
      && !/^《[^》\n]+》(?:\s*[（(].*[）)])?$/.test(plain)
      && !/^(?:剧名|片名|项目名称|title)[：:]\s*.+$/i.test(plain)
      && !knownTitles.has(plain)
  })
}
const sectionName = (line: string) => line.trim().replace(/^#{1,6}\s*/, '')
  .replace(/^(?:第?[一二三四五六七八九十百\d]+(?:部分|章|节)?)[、.．:：)）\s]+/, '')
  .replace(/^[【\[]|[】\]:：]$/g, '').trim().toLowerCase()
const bodySection = /^(?:剧本正文|正片剧本|完整剧本|分集剧本|正文|screenplay(?: body)?|script(?: body)?)$/
const referenceSection = /^(?:分集梗概|分集大纲|分集剧情|剧情梗概|故事梗概|人物介绍|人物小传|人物设定|角色设定|角色介绍|世界观设定|目录|附录|参考资料|episode synopses|synopsis|outline|table of contents|characters|appendix)$/
const dramaticBody = /^[ \t]*(?:\d+[ \t]*[-－—][ \t]*\d+[ \t、.．]+|(?:INT|EXT)\.|第[\d一二三四五六七八九十]+场|[△Δ▲]|人物[：:])/m
const hasDialogue = (block: string) => block.split('\n').slice(1).some(line => {
  const cue = /^[ \t]*([^：:\r\n]{1,24})[：:]\s*\S/.exec(line)
  return cue && !/^(?:第.+集|第三人称|第一人称|作者|简介|故事|梗概|备注|注)$/.test(cue[1]!.trim())
})

/** Locate the actual screenplay before interpreting its episode headings. */
export function analyzeScriptSource(source: string): ScriptSourceAnalysis {
  const raw = [...source.matchAll(markerPattern)].flatMap(match => {
    const episodeNumber = parseScriptOrdinal(match[1] ?? match[2] ?? '')
    return episodeNumber > 0 && episodeNumber <= 10_000 ? [{ start: match.index!, end: source.length,
      episodeNumber, title: (match[3] ?? '').trim() }] : []
  })
  const sections: Array<{ start: number; end: number; kind: 'body' | 'reference' }> = []
  let offset = 0
  for (const line of source.split('\n')) {
    const name = sectionName(line)
    if (bodySection.test(name) || referenceSection.test(name)) sections.push({ start: offset,
      end: Math.min(source.length, offset + line.length + 1), kind: bodySection.test(name) ? 'body' : 'reference' })
    offset += line.length + 1
  }
  let bodyStart = 0, bodyEnd = source.length
  let issue: ScriptSourceAnalysis['issue']
  const body = sections.find(section => section.kind === 'body')
  if (body) {
    // Ordinary title pages stay with the screenplay. Explicit reference material stays in the original version.
    if (sections.some(section => section.kind === 'reference' && section.start < body.start)
      || raw.some(marker => marker.start < body.start)) bodyStart = body.end
    const appendix = sections.find(section => section.kind === 'reference' && section.start > body.start)
    if (appendix) {
      bodyEnd = appendix.start
      if (sections.some(section => section.kind === 'body' && section.start > appendix.start)) issue = 'multiple_bodies'
    }
  } else {
    const blocks = raw.map((marker, index) => source.slice(marker.start, raw[index + 1]?.start ?? source.length))
    const strong = blocks.map(block => dramaticBody.test(block))
    const evidence = strong.some(Boolean) ? strong : blocks.map(hasDialogue)
    const firstBody = evidence.findIndex(Boolean)
    if (firstBody > 0) {
      const prefix = raw.slice(0, firstBody)
      const numberingRestarts = raw[firstBody]!.episodeNumber <= Math.max(...prefix.map(marker => marker.episodeNumber))
      const reference = sections.some(section => section.kind === 'reference' && section.start < raw[firstBody]!.start)
        || prefix.filter(marker => marker.title.length >= 15 || /[.…·]{2,}\s*\d+$/.test(marker.title)).length >= Math.ceil(prefix.length / 2)
      if (numberingRestarts && reference) bodyStart = raw[firstBody]!.start
    }
    const firstReference = sections.find(section => section.kind === 'reference')
    if (firstReference && bodyStart === 0) {
      if (!evidence.some(Boolean)) issue = 'reference_only'
      else if (raw[0] && firstReference.start > raw[0].start) bodyEnd = firstReference.start
      else if (firstBody >= 0 && firstReference.start < raw[firstBody]!.start) bodyStart = raw[firstBody]!.start
    }
  }
  const markers = raw.filter(marker => marker.start >= bodyStart && marker.start < bodyEnd)
    .map((marker, index, selected) => ({ ...marker, end: selected[index + 1]?.start ?? bodyEnd }))
  return { bodyStart, bodyEnd, sourceLength: source.length, markers, restarts: findEpisodeRestarts(markers), ...(issue ? { issue } : {}) }
}

/**
 * Where the numbering goes backwards. Each entry covers the whole repeated run,
 * not one heading: a second version of episodes 94-98 is one decision, not five.
 */
export function findEpisodeRestarts(markers: EpisodeMarker[]): EpisodeRestart[] {
  const restarts: EpisodeRestart[] = []
  let peak = 0
  for (let index = 0; index < markers.length; index += 1) {
    if (markers[index]!.episodeNumber > peak) { peak = markers[index]!.episodeNumber; continue }
    let last = index
    while (last + 1 < markers.length && markers[last + 1]!.episodeNumber <= peak) last += 1
    const numbers = markers.slice(index, last + 1).map(marker => marker.episodeNumber)
    const first = index - numbers.length
    const previous = first >= 0 && markers.slice(first, index).every((marker, position) => marker.episodeNumber === numbers[position])
      ? { start: markers[first]!.start, end: markers[index]!.start } : undefined
    restarts.push({ from: numbers[0]!, to: Math.max(...numbers), start: markers[index]!.start, end: markers[last]!.end,
      markerIndex: index, length: numbers.length, ...(previous ? { previous } : {}) })
    index = last
  }
  return restarts
}

export const findEpisodeMarkers = (source: string): EpisodeMarker[] => analyzeScriptSource(source).markers
export interface MarkerSplitSegment { episodeNumber: number; scriptText: string; title: string }
export const splitByEpisodeMarkers = (source: string): MarkerSplitSegment[] => {
  const analysis = analyzeScriptSource(source)
  return analysis.markers.map((marker, index) => ({ episodeNumber: marker.episodeNumber,
    scriptText: source.slice(index === 0 ? analysis.bodyStart : marker.start, marker.end),
    title: marker.title || `第${marker.episodeNumber}集`,
  }))
}

/** Pack whole episodes, retaining reference material and every separator in the original payload. */
export const splitMarkedScriptForBatches = (source: string, targetChars = 15_000): string[] => {
  const { markers, issue, restarts } = analyzeScriptSource(source)
  if (!markers.length || issue) return [source]
  // A repeated run is one thing the author will decide about, so a length-driven
  // cut steps over it instead of leaving half an alternate version in each batch.
  const withinRestart = (offset: number) => restarts.some(restart => offset > restart.start && offset < restart.end)
  const batches: string[] = []
  let start = 0, episodes = 0
  for (const [index, marker] of markers.entries()) {
    const end = markers[index + 1]?.start ?? source.length
    if (episodes && (episodes >= MAX_SCRIPT_BATCH_EPISODES || (end - start > targetChars && !withinRestart(marker.start)))) {
      batches.push(source.slice(start, marker.start)); start = marker.start; episodes = 0
    }
    episodes++
  }
  batches.push(source.slice(start))
  return batches
}
