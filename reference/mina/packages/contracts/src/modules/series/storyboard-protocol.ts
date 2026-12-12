/**
 * The storyboard text protocol shared by the writing.storyboard chain
 * output, the production.storyboard_to_video chain input, and the web
 * shot table. Both ends of the protocol live in this file so the
 * grammar and its parser cannot drift apart (same rule as
 * `ReferenceTokenRegex`).
 *
 * ```text
 * #shot 1 [sh_x7k2]
 * duration: 12s
 * ---
 * <free prose, may contain stable @refs>
 * ```
 *
 * A unit may also say that it continues an earlier unit (its last frame is this unit's image 1): a header line
 * `continues: sh_x7k1 | <basis>` (`接续: sh_x7k1｜<依据>`). The compiler then gives it that unit's
 * last frame as its image 1 (docs/design/agent-plaza/36).
 *
 * `[sh_*]` is the stable shot identity that survives conversational
 * re-edits of the document; the header number is only a display
 * ordinal. Rows without an id still parse (hand edits must never make
 * the document invalid) — they simply cannot be bound to canvas nodes.
 */

export const StoryboardShotIdRegex = /^sh_[a-z0-9]{4,8}$/

/**
 * What a quality review read of one shot. Its hash is the shot's review fingerprint: advice on a shot
 * stays applicable while this text is unchanged, whatever happened to the rest of the storyboard.
 */
export const reviewShotText = (shot: Pick<StoryboardShot, 'title' | 'duration' | 'body'>): string => JSON.stringify({
  title: shot.title ?? '', duration: shot.duration ?? null, body: shot.body,
})

export interface StoryboardDuration {
  kind: 'default' | 'seconds'
  seconds?: number
}

/** A unit that continues an earlier one (its last frame is this unit's image 1), and the author's basis for it. */
export interface StoryboardContinuation {
  shotId: string
  basis?: string
}

/**
 * A continuation line the unit carries that is read as a cut, and why (docs/design/agent-plaza/39):
 * it names no `[sh_xxxx]`, names the unit itself, names no unit of the storyboard, or names a later unit.
 */
export interface StoryboardUnreadContinuation {
  written: string
  reason: 'no_shot_id' | 'itself' | 'missing' | 'later'
}

export interface StoryboardShot {
  body: string
  /** The earlier unit this one continues from its last frame; absent for a cut. */
  continues?: StoryboardContinuation
  /** A continuation line that is read as a cut; absent when the unit carries none or it reads. */
  unreadContinuation?: StoryboardUnreadContinuation
  duration?: StoryboardDuration
  /** The number written in the `#shot <n>` header (display ordinal). */
  index: number
  /** Raw protocol text of this shot, header included. */
  raw: string
  /** Stable identity; absent when a hand edit dropped the marker. */
  shotId?: string
  title?: string
}

export interface StoryboardParseError {
  code: string
  line: number
  message: string
  path?: string
}

export interface StoryboardParseResult {
  errors: StoryboardParseError[]
  /**
   * What was read leniently: an unreadable duration that fell back to the default, a missing
   * "---", text before the first shot, header lines that were not settings. None of these
   * makes the document unusable, so none of them sets `ok` to false.
   */
  warnings: StoryboardParseError[]
  /** True only when the whole document is valid; compiling and binding need this. */
  ok: boolean
  /**
   * Every block that could be read, even when others could not. One mistyped
   * duration used to make a whole episode's storyboard report zero shots — the
   * table emptied, the stage said there was nothing to recognise, and the text
   * was sitting right there. Reading surfaces show these and the errors beside
   * them; surfaces that produce work check `ok` first.
   */
  value: StoryboardShot[]
}

export interface StoryboardShotChange {
  after: string
  before: string
  shotId: string
}

export type MergeStoryboardResult =
  | { changes: StoryboardShotChange[]; content: string; outcome: 'merged' }
  | { errors: StoryboardParseError[]; outcome: 'invalid' }

const fenceRegex = /^\s*```(?:[a-zA-Z0-9_-]+)?\s*\n([\s\S]*?)\n```\s*$/
const shotHeaderRegex = /^#shot\s+(\d+)(?:\s*\[(sh_[a-z0-9]{4,8})\])?(?:\s*[-:]\s*(.+))?$/i
const shotHeaderLineRegex = /^#shot\s+\d+(?:\s*\[sh_[a-z0-9]{4,8}\])?(?:\s*[-:]\s*.+)?$/gim
/**
 * A header a person or a model dressed up — `**#shot 3**`, `- #shot 3`, a
 * blockquote — is not a header, and the block behind it used to vanish into the
 * previous shot's prose with nothing reported. Only line-leading decoration
 * counts, so a shot mentioned inside a sentence stays prose.
 */
const decoratedShotHeaderRegex = /^([\t >*_#-]*)(#shot\b[^\r\n]*)/gim

/**
 * Invisible marks some models and relays put in their output (a zero-width space before the
 * first `#shot`, a byte-order mark). They carry no meaning in a storyboard and would otherwise
 * make a header unreadable. The zero-width joiner is kept inside a line, where it may be part of
 * an emoji, and removed only where it touches a line edge.
 */
export const stripInvisibleMarks = (input: string): string => input
  .replace(/[\u200B\u200C\u2060\uFEFF]/g, '')
  .replace(/^\u200D+|\u200D+$/gm, '')

const stripFence = (input: string): string => {
  const text = stripInvisibleMarks(input)
  const match = fenceRegex.exec(text)
  return match?.[1] ?? text
}

const lineNumberAt = (text: string, index: number): number =>
  text.slice(0, index).split('\n').length

const durationWords = new Set(['default', 'auto', '默认', '自动', '缺省'])
const durationNumberRegex = /^(?:约|大约|大概|about|approx\.?|~|≈)?\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds|秒|秒钟)?$/
const durationRangeRegex = /^(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*[-~～到至]\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds|秒|秒钟)?$/

/**
 * Reads a duration the way a person would: `5s`, `5 s`, `5秒`, `5.5s` (rounded), `约5秒`,
 * `4-6秒` (the middle) or `default`. Returns undefined only for text that names no duration.
 */
export const readDurationValue = (value: string): { kind: 'default' } | { kind: 'seconds'; seconds: number } | undefined => {
  const normalized = value.trim().toLowerCase().replace(/[（(][^)）]*[)）]/g, '').replace(/[。.,，;；]+$/, '').trim()
  if (!normalized) return undefined
  if (durationWords.has(normalized)) return { kind: 'default' }
  const single = durationNumberRegex.exec(normalized)
  if (single?.[1]) return { kind: 'seconds', seconds: Math.max(1, Math.round(Number(single[1]))) }
  const range = durationRangeRegex.exec(normalized)
  if (range?.[1] && range[2]) return { kind: 'seconds', seconds: Math.max(1, Math.round((Number(range[1]) + Number(range[2])) / 2)) }
  return undefined
}

const durationKeys = new Set(['duration', 'length', '时长', '时间', '镜头时长'])
const continuationKeys = new Set(['continues', 'continue', 'continuation', '接续', '承接'])
const isSettingKey = (key: string): boolean => durationKeys.has(key) || continuationKeys.has(key)
const continuationValueRegex = /^\[?(sh_[a-z0-9]{4,8})\]?\s*(?:[|｜:：—–-]+\s*([\s\S]*))?$/i

/** Reads `sh_x7k1 | basis`; undefined when the value names no shot id. */
export const readContinuationValue = (value: string): StoryboardContinuation | undefined => {
  const match = continuationValueRegex.exec(value.trim())
  if (!match?.[1]) return undefined
  const basis = match[2]?.trim()
  return { shotId: match[1].toLowerCase(), ...(basis ? { basis } : {}) }
}

/** The header line a unit carries to continue another, in the document's language. */
export const continuationLine = (continuation: StoryboardContinuation, locale: 'en' | 'zh-Hans'): string => locale === 'zh-Hans'
  ? `接续: ${continuation.shotId}${continuation.basis ? `｜${continuation.basis}` : ''}`
  : `continues: ${continuation.shotId}${continuation.basis ? ` | ${continuation.basis}` : ''}`

/**
 * Writes the shot headers that people and models dress up — `**#shot 3**`, `- #shot 3`,
 * `### 镜头 3：开场`, `#shot3`, `[SH_AB12]` — in the canonical form, so the shot is read
 * instead of vanishing into the prose of the one before. Canonical lines are left untouched,
 * so this is idempotent, and it is applied where text enters the pipeline (a model's output,
 * a saved edit, a compile) rather than inside the parser, whose block offsets editors rely on.
 */
export const normalizeStoryboardText = (input: string): string => {
  const text = stripFence(input)
  return text.split('\n').map((line) => {
    if (/^#shot\s+\d+(?:\s*\[sh_[a-z0-9]{4,8}\])?(?:\s*[-:]\s*.+)?$/i.test(line.trim()) && line === line.trimStart()) {
      return line.trimEnd()
    }
    const match = /^[\t >*_-]*(?:#{1,6}|＃)\s*(?:shot|镜头|分镜|镜号)\s*(?:第\s*)?(\d+)\s*(?:镜|号)?(.*)$/i.exec(line)
    if (!match?.[1]) return line
    let rest = (match[2] ?? '').replace(/[*_\s]+$/, '').replace(/^[*_\s]+/, '')
    let id = ''
    const identity = /^\[(sh_[a-z0-9]{4,8})\]\s*/i.exec(rest)
    if (identity?.[1]) {
      id = ` [${identity[1].toLowerCase()}]`
      rest = rest.slice(identity[0].length)
    }
    rest = rest.replace(/^[-:：—–|]+\s*/, '').replace(/[*_]+$/, '').trim()
    return `#shot ${Number.parseInt(match[1], 10)}${id}${rest ? ` - ${rest}` : ''}`
  }).join('\n')
}

export const parseStoryboardProtocol = (input: string): StoryboardParseResult => {
  const text = stripFence(input).trim()
  const headerMatches = [...text.matchAll(shotHeaderLineRegex)]
  const errors: StoryboardParseError[] = []
  const warnings: StoryboardParseError[] = []
  const shots: StoryboardShot[] = []
  const seenShotIds = new Set<string>()

  if (headerMatches.length === 0) {
    return {
      errors: [{
        code: 'missing_shot_header',
        line: 1,
        message: 'Storyboard protocol must contain at least one "#shot <n>" header.',
      }],
      ok: false,
      value: [],
      warnings,
    }
  }

  const headerOffsets = new Set(headerMatches.map((match) => match.index ?? 0))
  for (const decorated of text.matchAll(decoratedShotHeaderRegex)) {
    const offset = (decorated.index ?? 0) + (decorated[1]?.length ?? 0)
    if (headerOffsets.has(offset)) {
      continue
    }
    errors.push({
      code: decorated[1]?.length ? 'unanchored_shot_header' : 'invalid_shot_header',
      line: lineNumberAt(text, offset),
      message: decorated[1]?.length
        ? 'A "#shot <n>" header must start its own line, with no surrounding markup.'
        : 'Shot header must be "#shot <n>" with an optional [sh_xxxx] and title.',
    })
  }
  // Text before the first shot (a title, a model's preface) belongs to no shot; it is kept in
  // the document and simply not part of any shot.
  // A preamble that looks like a shot envelope is a deleted header, which would silently unbind
  // a shot, so that stays an error.
  const preamble = text.slice(0, headerMatches[0]?.index ?? 0)
  if (preamble.trim() && !errors.some(error => error.line < lineNumberAt(text, headerMatches[0]?.index ?? 0))) {
    if (/^[ \t]*---+[ \t]*$/m.test(preamble) || /\[sh_[a-z0-9]{4,8}\]/i.test(preamble) || /^\s*duration\s*[:：]/im.test(preamble)) {
      errors.push({ code: 'invalid_shot_header', line: 1, message: 'Content before the first shot is missing its "#shot <n>" header.' })
    } else {
      warnings.push({ code: 'preamble', line: 1, message: 'Text before the first "#shot <n>" header is not part of any shot.' })
    }
  }

  for (const [matchIndex, match] of headerMatches.entries()) {
    const start = match.index ?? 0
    const next = headerMatches[matchIndex + 1]
    const end = next?.index ?? text.length
    const raw = text.slice(start, end).trim()
    const lines = raw.split('\n')
    const headerLine = lines[0] ?? ''
    const header = shotHeaderRegex.exec(headerLine.trim())
    const shotLine = lineNumberAt(text, start)
    if (!header?.[1]) {
      // Without a readable header there is no ordinal and no identity, so
      // there is nothing to show a row for either.
      errors.push({
        code: 'invalid_shot_header',
        line: shotLine,
        message: 'Shot header must be "#shot <n>".',
      })
      continue
    }
    // A repeated identity is reported and then dropped from this block: two
    // blocks claiming one id would bind the same canvas node twice. The block
    // still becomes a row, unbound, so the text is never hidden from the author.
    let shotId = header[2]
    if (shotId && seenShotIds.has(shotId)) {
      errors.push({
        code: 'duplicate_shot_id',
        line: shotLine,
        message: `Shot id "${shotId}" appears more than once.`,
      })
      shotId = undefined
    } else if (shotId) {
      seenShotIds.add(shotId)
    }

    const rest = lines.slice(1).join('\n')
    const delimiterMatch = /^[ \t]*---+[ \t]*$/m.exec(rest)
    let delimiterIndex = delimiterMatch?.index ?? -1
    let delimiterLength = delimiterMatch?.[0].length ?? 0
    if (delimiterIndex < 0) {
      // Without "---", leading setting lines are the header and everything else is the body.
      const restLines = rest.split('\n')
      let settings = 0
      while (settings < restLines.length && /^\s*([^:：\s]{1,20})\s*[:：]/.test(restLines[settings] ?? '')
        && isSettingKey((/^\s*([^:：\s]{1,20})/.exec(restLines[settings] ?? '')?.[1] ?? '').toLowerCase())) settings += 1
      delimiterIndex = restLines.slice(0, settings).join('\n').length
      delimiterLength = 0
      warnings.push({ code: 'missing_delimiter', line: shotLine + 1, message: 'The shot has no "---" line; its settings were read from the lines above the text.' })
    }
    const headerBlock = rest.slice(0, delimiterIndex)
    const extraHeaderLines: string[] = []
    let body = rest.slice(delimiterIndex + delimiterLength).trim()
    // A deleted header must not turn the following envelope into prose and
    // make its still-bound video appear safe to delete.
    if (delimiterIndex >= 0 && (/^\s*duration\s*:/im.test(body) || /^\s*(?:\d+\s*)?\[sh_[a-z0-9]{4,8}\]/im.test(body))) {
      errors.push({ code: 'invalid_shot_header', line: shotLine + 1, message: 'A shot envelope inside the body is missing its "#shot <n>" header.' })
    }

    let duration: StoryboardDuration | undefined
    let continues: StoryboardContinuation | undefined
    let unreadContinuation: StoryboardUnreadContinuation | undefined
    for (const [offset, headerText] of headerBlock.split('\n').entries()) {
      const trimmed = headerText.trim()
      if (!trimmed) {
        continue
      }
      const line = shotLine + 1 + offset
      const separator = /[:：]/.exec(trimmed)
      const key = separator ? trimmed.slice(0, separator.index).trim().toLowerCase() : ''
      if (separator && continuationKeys.has(key)) {
        const value = trimmed.slice(separator.index + 1).trim()
        const read = readContinuationValue(value)
        if (read && read.shotId !== shotId) continues = read
        else unreadContinuation = { written: value, reason: read ? 'itself' : 'no_shot_id' }
        if (!read || read.shotId === shotId) warnings.push({ code: 'invalid_continuation', line, message: `"${value}" does not name another unit's [sh_xxxx]; the unit is read as a cut.`, path: 'continues' })
        continue
      }
      if (!separator || !durationKeys.has(key)) {
        // Not a setting: the line is part of what the shot says, so it moves into the body
        // rather than being refused or lost.
        extraHeaderLines.push(trimmed)
        warnings.push({ code: 'header_kept_as_text', line, message: 'A line above "---" is not a setting; it was kept as shot text.', ...(key ? { path: key } : {}) })
        continue
      }
      const value = trimmed.slice(separator.index + 1).trim()
      const parsedDuration = readDurationValue(value)
      if (parsedDuration) {
        duration = parsedDuration
      } else {
        duration = { kind: 'default' }
        warnings.push({ code: 'invalid_duration', line, message: `Duration "${value}" was not readable; the default duration is used.`, path: 'duration' })
      }
    }
    if (extraHeaderLines.length) body = [extraHeaderLines.join('\n'), body].filter(Boolean).join('\n')

    shots.push({
      body,
      ...(continues ? { continues } : {}),
      ...(unreadContinuation ? { unreadContinuation } : {}),
      ...(duration ? { duration } : {}),
      index: Number.parseInt(header[1], 10),
      raw,
      ...(shotId ? { shotId } : {}),
      ...(header[3]?.trim() ? { title: header[3].trim() } : {}),
    })
  }

  // A unit continues an earlier unit of the same storyboard; a later one has no last frame yet.
  const earlier = new Set<string>()
  const all = new Set(shots.flatMap(shot => shot.shotId ? [shot.shotId] : []))
  for (const shot of shots) {
    if (shot.continues && !earlier.has(shot.continues.shotId)) {
      shot.unreadContinuation = { written: continuationLine(shot.continues, 'en').slice('continues: '.length), reason: all.has(shot.continues.shotId) ? 'later' : 'missing' }
      warnings.push({ code: 'invalid_continuation', line: lineNumberAt(text, text.indexOf(shot.raw)) + 1, path: 'continues',
        message: `Unit ${shot.index} continues ${shot.continues.shotId}, which is not an earlier unit; the unit is read as a cut.` })
      delete shot.continues
    }
    if (shot.shotId) earlier.add(shot.shotId)
  }

  return {
    errors,
    ok: errors.length === 0,
    value: shots,
    warnings,
  }
}

/**
 * Merge a differential storyboard response into the current document.
 * Incoming blocks must retain stable shot ids. Existing blocks not
 * mentioned by the response remain byte-for-byte in place unless new blocks
 * require display ordinal renumbering. New blocks follow their preceding
 * differential block (or precede its next existing block), so splitting a
 * dialogue unit never appends its continuation to the end of the episode.
 */
export const mergeStoryboardByShotId = (
  currentContent: string,
  differentialContent: string,
  targetIds?: readonly string[],
  options: { allowTargetedSplits?: boolean } = {},
): MergeStoryboardResult => {
  const current = parseStoryboardProtocol(currentContent)
  const differential = parseStoryboardProtocol(differentialContent)
  const errors = [...current.errors, ...differential.errors]
  if (errors.length > 0) {
    return { errors, outcome: 'invalid' }
  }
  const currentById = new Map(current.value.flatMap((shot) => shot.shotId ? [[shot.shotId, shot] as const] : []))
  if (targetIds) {
    const missing = targetIds.find((id) => !currentById.has(id) || !differential.value.some((shot) => shot.shotId === id))
    if (missing) {
      return { outcome: 'invalid', errors: [{ code: 'shot_not_found', line: 1, message: `Target storyboard shot "${missing}" is missing.` }] }
    }
    if (!options.allowTargetedSplits && differential.value.some((shot) => shot.shotId && !currentById.has(shot.shotId))) {
      return { outcome: 'invalid', errors: [{ code: 'invalid_shot_header', line: 1, message: 'A targeted revision cannot insert additional shots.' }] }
    }
    const targets = new Set(targetIds)
    let followsTarget = false
    const scoped: StoryboardShot[] = []
    for (const shot of differential.value) {
      if (!shot.shotId) return { outcome: 'invalid', errors: [{ code: 'missing_shot_id', line: 1, message: 'Every revised or split shot needs a stable [sh_xxxx] ID.' }] }
      const previous = currentById.get(shot.shotId)
      if (previous) {
        followsTarget = targets.has(shot.shotId)
        if (followsTarget) scoped.push({ ...shot, raw: shot.raw.replace(/^#shot\s+\d+/i, `#shot ${previous.index}`) })
      } else if (options.allowTargetedSplits && followsTarget) {
        scoped.push(shot)
      } else {
        return { outcome: 'invalid', errors: [{ code: 'invalid_shot_header', line: 1, message: 'New continuation shots must immediately follow a targeted shot, never a neighbouring shot.' }] }
      }
    }
    differential.value = scoped
  }
  const missingId = differential.value.find((shot) => !shot.shotId)
  if (missingId) {
    return {
      errors: [{
        code: 'missing_shot_id',
        line: 1,
        message: 'Differential storyboard blocks must keep their stable shot id.',
      }],
      outcome: 'invalid',
    }
  }
  let content = currentContent
  const renderedById = new Map([...currentById].map(([id, shot]) => [id, shot.raw]))
  for (const shot of differential.value) {
    const shotId = shot.shotId as string
    const previous = currentById.get(shotId)
    if (!previous) {
      continue
    }
    if (previous.raw === shot.raw) {
      continue
    }
    const offset = content.indexOf(previous.raw)
    if (offset < 0) {
      return {
        errors: [{
          code: 'merge_source_missing',
          line: 1,
          message: `Could not locate current storyboard block "${shotId}" for replacement.`,
        }],
        outcome: 'invalid',
      }
    }
    content = `${content.slice(0, offset)}${shot.raw}${content.slice(offset + previous.raw.length)}`
    renderedById.set(shotId, shot.raw)
  }
  let precedingId: string | undefined
  let inserted = false
  for (const [index, shot] of differential.value.entries()) {
    const shotId = shot.shotId as string
    if (!currentById.has(shotId)) {
      const nextExisting = differential.value.slice(index + 1).find(candidate => candidate.shotId && currentById.has(candidate.shotId))
      const anchor = precedingId ? renderedById.get(precedingId) : nextExisting?.shotId ? renderedById.get(nextExisting.shotId) : undefined
      if (anchor) {
        const offset = content.indexOf(anchor)
        const position = precedingId ? offset + anchor.length : offset
        const addition = precedingId ? `\n\n${shot.raw}` : `${shot.raw}\n\n`
        content = `${content.slice(0, position)}${addition}${content.slice(position)}`
      } else {
        content = `${content.trimEnd()}\n\n${shot.raw}`
      }
      renderedById.set(shotId, shot.raw)
      inserted = true
    }
    precedingId = shotId
  }
  if (inserted) {
    let ordinal = 0
    content = content.replace(/^#shot\s+\d+/gim, () => `#shot ${++ordinal}`)
  }
  const merged = parseStoryboardProtocol(content)
  if (!merged.ok) return { errors: merged.errors, outcome: 'invalid' }
  const changes = merged.value.flatMap((shot): StoryboardShotChange[] => {
    if (!shot.shotId) return []
    const before = currentById.get(shot.shotId)?.raw ?? ''
    return before === shot.raw ? [] : [{ after: shot.raw, before, shotId: shot.shotId }]
  })
  return { changes, content, outcome: 'merged' }
}

const shotIdAlphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'

/** Random stable shot id in the `sh_[a-z0-9]{4,8}` grammar. */
export const createStoryboardShotId = (): string => {
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  let suffix = ''
  for (const byte of bytes) {
    suffix += shotIdAlphabet[byte % shotIdAlphabet.length]
  }
  return `sh_${suffix}`
}

/**
 * Deterministic backfill: add stable ids to shot headers that are
 * missing one, preserving every existing id and all other text. Used
 * by the writing chain after generation so a model that forgot ids
 * never breaks the pipeline, and by editors that want to repair hand
 * edits.
 */
export const ensureStoryboardShotIds = (
  text: string,
  createId: () => string = createStoryboardShotId,
): string => {
  text = normalizeStoryboardText(text)
  const seen = new Set<string>()
  for (const match of text.matchAll(/\[(sh_[a-z0-9]{4,8})\]/g)) {
    if (match[1]) {
      seen.add(match[1])
    }
  }
  const uniqueId = (): string => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = createId()
      if (!seen.has(candidate)) {
        seen.add(candidate)
        return candidate
      }
    }
    throw new Error('Could not allocate a unique storyboard shot id.')
  }
  return text
    .split('\n')
    .map((line) => {
      const header = /^(\s*#shot\s+\d+)(\s*\[sh_[a-z0-9]{4,8}\])?(.*)$/i.exec(line)
      if (!header || header[2]) {
        return line
      }
      return `${header[1]} [${uniqueId()}]${header[3] ?? ''}`
    })
    .join('\n')
}
