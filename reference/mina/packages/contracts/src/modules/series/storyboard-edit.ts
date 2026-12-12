/**
 * Structural edits to a storyboard document, expressed as edits to its text.
 *
 * The document is the single source of truth — the shot table is a projection
 * of it — so "delete this row" has to mean "delete this block", not "remember
 * that this row is gone". Everything here is pure text in, text out, and every
 * result is re-parsed before it is returned: an edit that would leave the
 * document less readable than it found it is refused rather than saved.
 */
import {
  continuationLine,
  createStoryboardShotId,
  normalizeStoryboardText,
  parseStoryboardProtocol,
  type StoryboardContinuation,
  type StoryboardParseError,
  type StoryboardShot,
} from './storyboard-protocol'

export type StoryboardEditResult =
  | { content: string; ok: true }
  | { errors: StoryboardParseError[]; ok: false }

export interface StoryboardShotDraft {
  body?: string
  /** `<n>s`, or left out for the model/system default. */
  durationSeconds?: number
  title?: string
}

const shotHeaderLineRegex = /^#shot\s+\d+(?:\s*\[sh_[a-z0-9]{4,8}\])?(?:\s*[-:]\s*.+)?$/gim

/** Byte spans of each shot block, in document order. */
const shotSpans = (text: string): Array<{ end: number; start: number }> => {
  const matches = [...text.matchAll(shotHeaderLineRegex)]
  return matches.map((match, index) => ({
    end: matches[index + 1]?.index ?? text.length,
    start: match.index ?? 0,
  }))
}

/**
 * Display ordinals follow position, always. They are not identity — `[sh_*]`
 * is — so renumbering after an edit is safe and keeps the document readable.
 */
export const renumberStoryboardShots = (text: string): string => {
  let ordinal = 0
  return text.replace(/^#shot\s+\d+/gim, () => `#shot ${++ordinal}`)
}

/**
 * An edit is judged against the document it started from, not against
 * perfection. A storyboard someone is still fixing has problems in it already;
 * refusing to delete a row until every other block is valid would make the
 * table useless exactly when it is needed. What is refused is an edit that
 * leaves the document worse than it found it.
 */
const finish = (content: string, original: string): StoryboardEditResult => {
  if (!content.trim()) return { content: '', ok: true }
  const normalized = `${renumberStoryboardShots(content).trim()}\n`
  const parsed = parseStoryboardProtocol(normalized)
  if (parsed.ok) {
    return { content: normalized, ok: true }
  }
  const before = parseStoryboardProtocol(original).errors
  const introduced = parsed.errors.filter((error) =>
    parsed.errors.filter((other) => other.code === error.code).length >
    before.filter((other) => other.code === error.code).length)
  return introduced.length > 0
    ? { errors: introduced, ok: false }
    : { content: normalized, ok: true }
}

export const renderStoryboardShot = (
  shot: { body: string; durationSeconds?: number; shotId: string; title?: string; continuesLine?: string },
): string => [
  `#shot 1 [${shot.shotId}]${shot.title ? ` - ${shot.title}` : ''}`,
  `duration: ${shot.durationSeconds === undefined ? 'default' : `${shot.durationSeconds}s`}`,
  ...(shot.continuesLine ? [shot.continuesLine] : []),
  '---',
  shot.body,
].join('\n')

/** The continuation header line as the block wrote it, so an edit that does not touch it keeps its words. */
const continuationLineOf = (raw: string): string | undefined => {
  const header = raw.split(/^[ \t]*---+[ \t]*$/m)[0] ?? ''
  return header.split('\n').map(line => line.trim()).find(line => /^(?:continues|continue|continuation|接续|承接)\s*[:：]/i.test(line))
}

/**
 * Remove whole blocks by identity. Rows without an id cannot be addressed this
 * way — they have nothing stable to address — so the table offers deletion only
 * once a shot has one, which is also what makes the canvas cleanup unambiguous.
 */
export const removeStoryboardShots = (text: string, shotIds: readonly string[]): StoryboardEditResult => {
  const parsed = parseStoryboardProtocol(text)
  const doomed = new Set(shotIds)
  const spans = shotSpans(text)
  const keep = parsed.value.flatMap((shot, index) => {
    const span = spans[index]
    return !span || (shot.shotId && doomed.has(shot.shotId)) ? [] : [text.slice(span.start, span.end).trim()]
  })
  if (keep.length === parsed.value.length) {
    return { errors: [{ code: 'shot_not_found', line: 1, message: 'No storyboard shot matched the ids to remove.' }], ok: false }
  }
  const preamble = spans[0] ? text.slice(0, spans[0].start).trim() : ''
  return finish([...(preamble ? [preamble] : []), ...keep].join('\n\n'), text)
}

/**
 * Insert a new block after `afterShotId`, or at the end when it is left out.
 * The new shot is born with an id, so it is bindable from the moment it exists
 * and a later regeneration can keep it.
 */
export const insertStoryboardShot = (
  text: string,
  options: { afterShotId?: string; createId?: () => string; draft?: StoryboardShotDraft } = {},
): StoryboardEditResult & { shotId?: string } => {
  const parsed = parseStoryboardProtocol(text)
  const spans = shotSpans(text)
  const used = new Set(parsed.value.flatMap((shot) => shot.shotId ? [shot.shotId] : []))
  const createId = options.createId ?? createStoryboardShotId
  let shotId = createId()
  for (let attempt = 0; used.has(shotId) && attempt < 20; attempt += 1) {
    shotId = createId()
  }
  if (used.has(shotId)) return { ok: false, errors: [{ code: 'duplicate_shot_id', line: 1, message: 'Could not allocate a unique shot identity.' }] }
  const block = renderStoryboardShot({
    body: options.draft?.body ?? '',
    ...(options.draft?.durationSeconds === undefined ? {} : { durationSeconds: options.draft.durationSeconds }),
    shotId,
    ...(options.draft?.title ? { title: options.draft.title } : {}),
  })
  const afterIndex = options.afterShotId
    ? parsed.value.findIndex((shot) => shot.shotId === options.afterShotId)
    : parsed.value.length - 1
  if (options.afterShotId && afterIndex < 0) {
    return { ok: false, errors: [{ code: 'shot_not_found', line: 1, message: 'The insertion anchor no longer exists.' }] }
  }
  const anchor = afterIndex >= 0 ? spans[afterIndex] : undefined
  const content = anchor
    ? `${text.slice(0, anchor.end).trim()}\n\n${block}\n\n${text.slice(anchor.end).trim()}`
    : `${text.trim()}\n\n${block}`
  const result = finish(content, text)
  return result.ok ? { ...result, shotId } : result
}

/**
 * Rewrite one block in place: the text, its duration, its title. Identity and
 * position are never part of the edit — this is the same block, said better —
 * so a shot can be written by hand without the storyboard losing the node it
 * is already bound to.
 */
export const replaceStoryboardShot = (
  text: string,
  shotId: string,
  /** `continues`: left out keeps the block's continuation as written; null makes the unit a cut. */
  draft: { body: string; durationSeconds?: number; title?: string; continues?: StoryboardContinuation | null },
): StoryboardEditResult => {
  const parsed = parseStoryboardProtocol(text)
  const index = parsed.value.findIndex((shot) => shot.shotId === shotId)
  const spans = shotSpans(text)
  const span = spans[index]
  if (index < 0 || !span) {
    return { errors: [{ code: 'shot_not_found', line: 1, message: `No storyboard shot with id "${shotId}".` }], ok: false }
  }
  const kept = draft.continues === undefined ? continuationLineOf(parsed.value[index]!.raw) : undefined
  const continuesLine = draft.continues ? continuationLine(draft.continues, /[\u4e00-\u9fff]/.test(text) ? 'zh-Hans' : 'en') : kept
  const block = renderStoryboardShot({
    body: draft.body.trim(),
    ...(draft.durationSeconds === undefined ? {} : { durationSeconds: draft.durationSeconds }),
    shotId,
    ...(draft.title?.trim() ? { title: draft.title.trim() } : {}),
    ...(continuesLine ? { continuesLine } : {}),
  })
  const replacement = parseStoryboardProtocol(block)
  if (!replacement.ok) return { ok: false, errors: replacement.errors }
  if (replacement.value.length !== 1 || /[\r\n]/.test(draft.title ?? '')) {
    return { ok: false, errors: [{ code: 'invalid_shot_header', line: 1, message: 'A shot edit must contain exactly one shot and a single-line title.' }] }
  }
  return finish(`${text.slice(0, span.start)}${block}\n\n${text.slice(span.end)}`, text)
}

export interface StoryboardIdRepair {
  content: string
  /** Blocks whose id was put back after an edit dropped it. */
  restored: number
  /** Blocks that were given a new id: genuinely new, or a copy of another. */
  minted: number
}

/**
 * Keep stable identities across a hand edit.
 *
 * `[sh_*]` is what binds a shot to the video node that produces it, and it is
 * sitting in the middle of text a person is free to edit. Deleting it silently
 * unbinds the shot; duplicating a block (the usual way to add one) gives two
 * shots the same identity, which used to make the whole document unreadable.
 * So an edit never decides identity: an id that went missing is restored from
 * the same position in the previous text, and a repeated id is replaced with a
 * fresh one, because a copy is a new shot.
 */
export const repairStoryboardShotIds = (
  previous: string,
  next: string,
  createId: () => string = createStoryboardShotId,
): StoryboardIdRepair => {
  // Dressed-up headers (`**#shot 3**`, `### 镜头 3`) are written canonically on save, so the
  // shot they open is read instead of being absorbed into the one before.
  next = normalizeStoryboardText(next)
  const previousShots = parseStoryboardProtocol(previous).value
  const nextShots = parseStoryboardProtocol(next).value
  const spans = shotSpans(next)
  const claimed = new Set<string>()
  // Reserve surviving markers before repairing missing ones. Otherwise an
  // inserted/malformed block can steal the identity of a later intact shot.
  const reserved = new Set(nextShots.flatMap(shot => shot.shotId ? [shot.shotId] : []))
  const available = previousShots.flatMap((shot) => shot.shotId ? [shot.shotId] : [])
  let restored = 0
  let minted = 0

  const assign = (shot: StoryboardShot): string | undefined => {
    if (shot.shotId && !claimed.has(shot.shotId)) {
      claimed.add(shot.shotId)
      return undefined
    }
    // Reuse the id this position used to carry before minting a new one, so a
    // deleted marker comes back rather than the binding being replaced.
    const inherited = available.find((id) => !claimed.has(id) && !reserved.has(id))
    const replacement = inherited && !shot.shotId ? inherited : undefined
    if (replacement) {
      claimed.add(replacement)
      restored += 1
      return replacement
    }
    let candidate = createId()
    for (let attempt = 0; (claimed.has(candidate) || reserved.has(candidate) || available.includes(candidate)) && attempt < 20; attempt += 1) {
      candidate = createId()
    }
    if (claimed.has(candidate) || reserved.has(candidate) || available.includes(candidate)) throw new Error('Could not allocate a unique shot identity.')
    claimed.add(candidate)
    minted += 1
    return candidate
  }

  let content = ''
  let cursor = 0
  for (const [index, shot] of nextShots.entries()) {
    const span = spans[index]
    if (!span) {
      continue
    }
    const assigned = assign(shot)
    content += next.slice(cursor, span.start)
    const block = next.slice(span.start, span.end)
    content += assigned
      ? block.replace(/^(\s*#shot\s+\d+)(\s*\[sh_[a-z0-9]{4,8}\])?/i, `$1 [${assigned}]`)
      : block
    cursor = span.end
  }
  content += next.slice(cursor)
  return { content, minted, restored }
}
