export const SCRIPT_SECTION_ID_PATTERN = /^sec_[a-z0-9_]{3,24}$/
// Record ids are opaque anchors: nothing downstream reads their length, and a
// writing agent naturally reaches for a readable slug. An eight-character cap
// only meant that `[ch_guxingzhou]` failed the record line and the character
// vanished from the document.
export const SCRIPT_RECORD_ID_PATTERN = /^(?:sq|ep|ch|th|st)_[a-z0-9_]{1,80}$/

export type ScriptRecordKind = 'seq' | 'ep' | 'char' | 'thread' | 'state'

export interface ScriptSection {
  body: string
  bodyStart: number
  end: number
  id: string
  level: number
  start: number
  title: string
}

export interface ScriptRecord {
  body: string
  end: number
  id?: string
  kind: ScriptRecordKind
  meta: Record<string, string>
  no: number
  start: number
}

export interface ScriptMarker {
  end: number
  key: string
  start: number
  value: string
}

export interface ParsedScriptDocument {
  markers: ScriptMarker[]
  records: ScriptRecord[]
  sections: ScriptSection[]
  source: string
  warnings: string[]
}

/** AI may rename headings and edit prose, but cannot change protocol identities. */
export function scriptSelectionPreservesStructure(before: string, after: string): boolean {
  const identity = (source: string) => {
    const parsed = parseScriptDocument(source)
    const sectionAt = (offset: number) => parsed.sections.find((section) => offset >= section.bodyStart && offset < section.end)?.id
    return { sections: parsed.sections.map(({ id, level, body }) => ({ id, level, fields: Object.keys(parseMetaAndBody(body).meta).sort() })),
      records: parsed.records.map(({ id, kind, no, start, meta }) => ({ id, kind, no,
        sectionId: sectionAt(start),
        fields: Object.keys(meta).sort(),
      })), markers: parsed.markers.map(({ key, value, start }) => ({ key, value, sectionId: sectionAt(start),
        recordId: parsed.records.find((record) => start >= record.start && start < record.end)?.id,
      })), warnings: parsed.warnings }
  }
  return JSON.stringify(identity(before)) === JSON.stringify(identity(after))
}

const SECTION_PATTERN = /^(#{1,6})\s+(.+?)\s+\[(sec_[a-z0-9_]{3,24})\]\s*$/gim
// The bracket is captured loosely on purpose. Judging the id here made a
// malformed one fail the whole line, so the record was never recognised and its
// content silently folded into the record above it; SCRIPT_RECORD_ID_PATTERN is
// the judge, and a bad id becomes a warning on a record that still exists.
const RECORD_PATTERN = /^#{1,6}\s*(seq|ep|char|thread|state)\s+(\d+)(?:\s+[\[［]([^\]］\n]{1,128})[\]］])?\s*$/gim
const MARKER_PATTERN = /<!--\s*([a-z][a-z0-9_-]{1,40})\s*:\s*([^]*?)\s*-->/gim
const META_LINE_PATTERN = /^(?:\*\*)?([A-Za-z][A-Za-z0-9_-]{0,60})(?:\*\*)?[:：]\s*(.*)$/

const SCRIPT_LIST_DELIMITERS = new Set(['/', '、', '|', ';', '；', ',', '，', '\n', '\r'])
const SCRIPT_LIST_QUOTES = new Map([
  ['“', '”'],
  ['「', '」'],
  ['『', '』'],
  ['"', '"'],
])

/**
 * 切分人物口头禅、图腾等自由文本列表，同时保留引号内的标点。
 * 中文口头禅常以 `“整句话，含逗号。”；“第二句。”` 存储，直接按
 * 逗号或分号 split 会把可检索的完整短语破坏掉。
 */
export const splitScriptList = (value: string | undefined): string[] => {
  if (!value?.trim()) return []
  if (value.trim().startsWith('[')) {
    try {
      const items: unknown = JSON.parse(value)
      if (Array.isArray(items) && items.every((item) => typeof item === 'string')) return items.map((item) => item.trim()).filter(Boolean)
    } catch { /* Historical prose lists remain supported. */ }
  }
  const items: string[] = []
  let buffer = ''
  let closingQuote: string | undefined
  const flush = () => {
    const item = buffer.trim()
    if (item) items.push(item)
    buffer = ''
  }
  for (const character of value) {
    if (closingQuote) {
      if (character === closingQuote) closingQuote = undefined
      else buffer += character
      continue
    }
    const quote = SCRIPT_LIST_QUOTES.get(character)
    if (quote) {
      if (buffer.trim()) flush()
      closingQuote = quote
      continue
    }
    if (SCRIPT_LIST_DELIMITERS.has(character)) flush()
    else buffer += character
  }
  flush()
  return items
}

const lineEndAfter = (text: string, start: number): number => {
  const newline = text.indexOf('\n', start)
  return newline === -1 ? text.length : newline + 1
}

const parseMetaAndBody = (text: string): { body: string; meta: Record<string, string> } => {
  const meta: Record<string, string> = {}
  const lines = text.split('\n')
  let bodyStart = lines.length
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? ''
    if (line === '---') {
      bodyStart = index + 1
      break
    }
    const match = line.match(META_LINE_PATTERN)
    if (match?.[1]) meta[match[1]] = match[2]?.trim() ?? ''
    else if (line) { bodyStart = index; break }
  }
  return { body: lines.slice(bodyStart).join('\n').trim(), meta }
}

export const parseScriptDocument = (text: string): ParsedScriptDocument => {
  const warnings: string[] = []
  const sectionMatches = [...text.matchAll(SECTION_PATTERN)]
  const sections = sectionMatches.map((match, index): ScriptSection => {
    const start = match.index ?? 0
    const bodyStart = lineEndAfter(text, start)
    const end = sectionMatches[index + 1]?.index ?? text.length
    return {
      body: text.slice(bodyStart, end).trim(),
      bodyStart,
      end,
      id: match[3] ?? '',
      level: match[1]?.length ?? 2,
      start,
      title: match[2]?.trim() ?? '',
    }
  })

  const seenSections = new Set<string>()
  for (const section of sections) {
    if (seenSections.has(section.id)) warnings.push(`duplicate_section:${section.id}`)
    seenSections.add(section.id)
  }

  const recordMatches = [...text.matchAll(RECORD_PATTERN)]
  const records = recordMatches.map((match, index): ScriptRecord => {
    const start = match.index ?? 0
    const contentStart = lineEndAfter(text, start)
    const nextRecord = recordMatches[index + 1]?.index ?? text.length
    const nextSection = sections.find((section) => section.start > start)?.start ?? text.length
    const end = Math.min(nextRecord, nextSection)
    const id = match[3]
    if (!id) warnings.push(`unbound_record:${match[1] ?? 'unknown'}:${match[2] ?? '0'}`)
    else if (!SCRIPT_RECORD_ID_PATTERN.test(id)) warnings.push(`invalid_record_id:${id}`)
    const parsed = parseMetaAndBody(text.slice(contentStart, end).trim())
    return {
      body: parsed.body,
      end,
      ...(id ? { id } : {}),
      kind: (match[1]?.toLowerCase() ?? 'seq') as ScriptRecordKind,
      meta: parsed.meta,
      no: Number(match[2] ?? 0),
      start,
    }
  })

  const seenRecordIds = new Set<string>()
  for (const record of records) {
    if (!record.id) continue
    // Sequence goals refer to the canonical sequence IDs. Other record IDs
    // remain document-wide identities, including across section boundaries.
    const owner = sections.find((section) => record.start >= section.bodyStart && record.end <= section.end)?.id ?? ''
    if (record.kind === 'seq' && owner === 'sec_goals' && sections.some((section) => section.id === 'sec_sequences')) continue
    if (seenRecordIds.has(record.id)) warnings.push(`duplicate_record:${record.id}`)
    seenRecordIds.add(record.id)
  }

  const markers = [...text.matchAll(MARKER_PATTERN)].map((match): ScriptMarker => ({
    end: (match.index ?? 0) + match[0].length,
    key: match[1]?.toLowerCase() ?? '',
    start: match.index ?? 0,
    value: match[2]?.trim() ?? '',
  }))

  return { markers, records, sections, source: text, warnings }
}

export const sectionById = (parsed: ParsedScriptDocument, id: string): ScriptSection | undefined =>
  parsed.sections.find((section) => section.id === id)

export const scriptRecordsInSection = (parsed: ParsedScriptDocument, sectionId: string, kind: ScriptRecordKind): ScriptRecord[] => {
  const section = sectionById(parsed, sectionId)
  return parsed.records.filter((record) => record.kind === kind && (!section || (record.start >= section.bodyStart && record.end <= section.end)))
}

export const spliceScriptSection = (text: string, sectionId: string, body: string): string | undefined => {
  const section = sectionById(parseScriptDocument(text), sectionId)
  if (!section) return undefined
  const normalized = body.trim()
  const prefix = text.slice(0, section.bodyStart)
  const separator = normalized && prefix && !prefix.endsWith('\n') ? '\n' : ''
  return `${prefix}${separator}${normalized}${normalized ? '\n' : ''}${text.slice(section.end)}`
}

const parseNumber = (value: string | undefined): number | undefined => {
  if (value === undefined || value.trim() === '') return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

const sectionMeta = (parsed: ParsedScriptDocument, id: string): Record<string, string> => {
  const section = sectionById(parsed, id)
  return section ? parseMetaAndBody(section.body).meta : {}
}

export const projectSynopsis = (parsed: ParsedScriptDocument) => {
  const audience = sectionMeta(parsed, 'sec_audience')
  return {
    archetype: audience.archetype,
    archetypeParts: audience.archetype_parts?.split('/').map((part) => part.trim()).filter(Boolean) ?? [],
    audience: audience.audience,
    channel: audience.channel,
    drive: audience.drive,
    logline: audience.logline,
    protagonist: sectionById(parsed, 'sec_protagonist')?.body ?? '',
    synopsis: sectionById(parsed, 'sec_synopsis')?.body ?? '',
    tension: sectionById(parsed, 'sec_tension')?.body ?? '',
  }
}

export const projectOutline = (parsed: ParsedScriptDocument) => ({
  anchor: sectionMeta(parsed, 'sec_anchor'),
  eightElements: sectionMeta(parsed, 'sec_eight'),
  matrix: sectionById(parsed, 'sec_matrix')?.body ?? '',
  sequences: scriptRecordsInSection(parsed, 'sec_sequences', 'seq').map((record) => ({
    E: parseNumber(record.meta.E),
    R: parseNumber(record.meta.R),
    body: record.body,
    id: record.id,
    name: record.meta.name,
    no: record.no,
    size: record.meta.size,
  })),
})

const CHARACTER_FIELD_KEYS: ReadonlySet<string> = new Set([
  'name', 'vocabulary', 'syntax', 'catchphrases', 'signature_actions', 'totems',
])
const THREAD_FIELD_KEYS: ReadonlySet<string> = new Set(['raised_at', 'due_by', 'resolved_at'])
const CHARACTER_STATE_FIELD_KEYS: ReadonlySet<string> = new Set([
  'character_id', 'episode', 'motive', 'objective', 'knowledge', 'alliances', 'condition', 'ending',
])

/**
 * A record's fields belong above its `---`. A writing agent puts them below it
 * often enough that treating that as "the field is absent" is the wrong call:
 * the card view then claims a field is unwritten while displaying its value,
 * and the lock check compares undefined to undefined and silently holds
 * nothing. Only the known keys move, and only when the record's own metadata
 * does not already carry them, so prose can never be mistaken for a field.
 */
const liftRecordFields = (record: ScriptRecord, keys: ReadonlySet<string>): {
  body: string
  meta: Record<string, string>
} => {
  const meta = { ...record.meta }
  const body: string[] = []
  let lifted = false
  for (const line of record.body.split('\n')) {
    const match = line.match(META_LINE_PATTERN)
    const key = match?.[1]
    if (key && keys.has(key) && meta[key] === undefined) {
      meta[key] = match[2]?.trim() ?? ''
      lifted = true
      continue
    }
    body.push(line)
  }
  return lifted ? { body: body.join('\n').trim(), meta } : { body: record.body, meta: record.meta }
}

export const projectBible = (parsed: ParsedScriptDocument) => ({
  characters: parsed.records.filter((record) => record.kind === 'char').map((record) => {
    const { body, meta } = liftRecordFields(record, CHARACTER_FIELD_KEYS)
    return {
      ...meta,
      body,
      id: record.id,
      locked: meta.locked?.split(',').map((value) => value.trim()).filter(Boolean) ?? [],
      meta,
      no: record.no,
    }
  }),
  rules: sectionById(parsed, 'sec_rules')?.body ?? '',
  threads: parsed.records.filter((record) => record.kind === 'thread').map((record) => {
    const { body, meta } = liftRecordFields(record, THREAD_FIELD_KEYS)
    return {
      body,
      dueBy: parseNumber(meta.due_by),
      id: record.id,
      no: record.no,
      raisedAt: parseNumber(meta.raised_at),
      resolvedAt: parseNumber(meta.resolved_at),
    }
  }),
})

export const projectEpisodeContinuity = (parsed: ParsedScriptDocument) => ({
  states: parsed.records.filter((record) => record.kind === 'state').map((record) => {
    const { body, meta } = liftRecordFields(record, CHARACTER_STATE_FIELD_KEYS)
    return {
      alliances: meta.alliances,
      body,
      characterId: meta.character_id,
      condition: meta.condition,
      ending: meta.ending,
      episode: parseNumber(meta.episode),
      id: record.id,
      knowledge: meta.knowledge,
      meta,
      motive: meta.motive,
      no: record.no,
      objective: meta.objective,
    }
  }),
})

export const projectPlan = (parsed: ParsedScriptDocument) => ({
  episodes: parsed.records.filter((record) => record.kind === 'ep').map((record) => ({
    body: record.body,
    eventId: record.meta.event_id,
    durationTargetSeconds: parseNumber(record.meta.duration_target_seconds),
    id: record.id,
    milestone: record.meta.milestone,
    no: record.no,
    sequence: parseNumber(record.meta.sequence),
    size: record.meta.size,
    title: record.meta.title,
  })),
  total: parseNumber(sectionMeta(parsed, 'sec_plan').total),
})

const normalizeQdn = (value: string | undefined): string | undefined =>
  value?.replace(/[\[\]\s]/g, '')

export const projectBeatsheet = (parsed: ParsedScriptDocument) => {
  const meta = sectionMeta(parsed, 'sec_meta')
  return {
    flow: sectionById(parsed, 'sec_flow')?.body ?? '',
    hook: meta.hook,
    loop: meta.loop,
    qdn: normalizeQdn(meta.qdn),
    ratio: meta.ratio?.split('/').map(Number),
    sequence: parseNumber(meta.sequence),
    size: meta.size,
    subtext: sectionById(parsed, 'sec_subtext')?.body ?? '',
  }
}

export const projectScreenplay = (parsed: ParsedScriptDocument) => {
  const phaseCounts = new Map<string, number>()
  const phaseMarkers = parsed.markers.filter((item) => item.key === 'phase')
  for (const [index, marker] of phaseMarkers.entries()) {
    const next = phaseMarkers[index + 1]
    const sourceEnd = next?.start ?? parsed.source.length
    const length = Array.from(stripScriptMarkers(parsed.source.slice(marker.end, sourceEnd)).replace(/\s/g, '')).length
    phaseCounts.set(marker.value, (phaseCounts.get(marker.value) ?? 0) + length)
  }
  const total = [...phaseCounts.values()].reduce((sum, value) => sum + value, 0)
  const ratio = (key: string) => total === 0 ? 0 : ((phaseCounts.get(key) ?? 0) / total) * 100
  return {
    phaseRatios: {
      ignite: ratio('ignite'),
      pressure: ratio('pressure'),
      show: ratio('show'),
      win: ratio('win'),
    },
    totems: parsed.markers.filter((item) => item.key === 'totem').map((item) => item.value),
  }
}

export const stripScriptMarkers = (text: string): string =>
  text.replace(MARKER_PATTERN, '').replace(/\n{3,}/g, '\n\n').trim()

export interface AssembleScriptEpisode {
  content: string
  number: number
  synopsis?: string
  title: string
}

const stripEpisodeHeading = (content: string): string => content
  .replace(/^#\s+.*?\u7b2c\s*\d+\s*\u96c6.*(?:\r?\n|$)/i, '')
  .replace(/^\s*\u7b2c\s*\d+\s*\u96c6\s*[:：-]?.*(?:\r?\n|$)/i, '')
  .trim()

export const assembleScript = (
  episodes: AssembleScriptEpisode[],
  startNumber = 1,
): string => episodes
  .slice()
  .sort((left, right) => left.number - right.number)
  .map((episode, index) => {
    const target = startNumber + index
    const title = episode.title.trim() || `Episode ${target}`
    const body = stripEpisodeHeading(stripScriptMarkers(episode.content))
    return `# \u7b2c${target}\u96c6 \u00b7 ${title}\n\n${body}`.trim()
  })
  .join('\n\n---\n\n')
