/** Parsed duration for one storyboard shot. */
export type ShotDuration = { kind: 'default' } | { kind: 'seconds'; seconds: number }

/** One independently readable shot extracted from storyboard text. */
export interface CompiledShotText {
  /** First-frame section text, falling back to the header if the section has no text. */
  firstFrame?: string
  /** Display ordinal from the `#shot` header. */
  index: number
  /** Stable shot identity, when present. */
  shotId?: string
  /** Duration setting, when present. */
  duration?: ShotDuration
  /** Parsed continuation target, retained even when diagnostics flag its order or existence. */
  predecessor?: string
  /** Main video prompt text. */
  body: string
}

/** Stable diagnostic produced while reading storyboard text. */
export interface ShotTextDiagnostic {
  /** Machine-readable diagnostic code. */
  code:
    | 'duplicate_shot_number'
    | 'duplicate_shot_id'
    | 'invalid_duration'
    | 'invalid_predecessor'
    | 'missing_predecessor'
    | 'forward_predecessor'
    | 'predecessor_cycle'
  /** Index of the affected shot in the returned list. */
  shotIndex: number
  /** Relevant predecessor or setting value, when applicable. */
  value?: string
}

/** Parsed shots and deterministic diagnostics. */
export interface ShotTextResult {
  /** Readable shots, including those with diagnostics. */
  shots: CompiledShotText[]
  /** Diagnostics ordered by input position and stable code order. */
  diagnostics: ShotTextDiagnostic[]
}

const shotHeader = /^#shot\s+(\d+)(?:\s*\[(sh_[a-z0-9]{4,8})\])?/i
const durationKeys = new Set(['duration', 'length', '时长', '时间', '镜头时长'])
const predecessorKeys = new Set(['continues', 'continue', 'continuation', 'predecessor', '前驱', '接续', '承接'])
const durationWords = new Set(['default', 'auto', '默认', '自动', '缺省'])
const durationNumber = /^(?:约|大约|大概|about|approx\.?|~|≈)?\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds|秒|秒钟)?$/
const durationRange = /^(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*[-~～到至]\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds|秒|秒钟)?$/
const predecessorValue = /^\[?(sh_[a-z0-9]{4,8})\]?\s*(?:[|｜:：—–-]+\s*([\s\S]*))?$/i

const readDuration = (value: string): ShotDuration | undefined => {
  const normalized = value.trim().toLowerCase().replace(/[（(][^)）]*[)）]/g, '').replace(/[。.,，;；]+$/, '').trim()
  if (!normalized) return undefined
  if (durationWords.has(normalized)) return { kind: 'default' }
  const single = durationNumber.exec(normalized)
  if (single?.[1]) return { kind: 'seconds', seconds: Math.max(1, Math.round(Number(single[1]))) }
  const range = durationRange.exec(normalized)
  if (range?.[1] && range[2]) return { kind: 'seconds', seconds: Math.max(1, Math.round((Number(range[1]) + Number(range[2])) / 2)) }
  return undefined
}

const parseBlocks = (text: string, diagnostics: ShotTextDiagnostic[]): CompiledShotText[] => {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const shots: CompiledShotText[] = []
  let current: { shot: CompiledShotText; headers: string[]; body: string[]; firstFrame: string[]; section: 'headers' | 'body' | 'firstFrame' } | undefined
  const flush = (): void => {
    if (!current) return
    current.shot.body = current.body.join('\n').trim()
    const firstFrame = current.firstFrame.join('\n').trim()
    if (firstFrame) current.shot.firstFrame = firstFrame
    for (const header of current.headers) {
      const match = /^\s*([^:：]+)\s*[:：]\s*(.*?)\s*$/.exec(header)
      if (!match?.[1]) continue
      const key = match[1].trim().toLowerCase()
      const value = match[2] ?? ''
      if (durationKeys.has(key)) {
        const duration = readDuration(value)
        if (duration) current.shot.duration = duration
        else diagnostics.push({ code: 'invalid_duration', shotIndex: shots.length, value })
      } else if (predecessorKeys.has(key)) {
        const predecessor = predecessorValue.exec(value)
        if (predecessor?.[1]) current.shot.predecessor = predecessor[1].toLowerCase()
        else diagnostics.push({ code: 'invalid_predecessor', shotIndex: shots.length, value })
      } else if (key === 'first_frame' || key === 'keyframe' || key === '首帧' || key === '关键帧') {
        if (!firstFrame && value) current.shot.firstFrame = value
      }
    }
    shots.push(current.shot)
    current = undefined
  }

  for (const line of lines) {
    const header = shotHeader.exec(line.trim())
    if (header?.[1]) {
      flush()
      current = {
        shot: { index: Number.parseInt(header[1], 10), body: '', ...(header[2] ? { shotId: header[2].toLowerCase() } : {}) },
        headers: [], body: [], firstFrame: [], section: 'headers',
      }
      continue
    }
    if (!current) continue
    if (/^\s*---+\s*$/.test(line) && current.section === 'headers') {
      current.section = 'body'
      continue
    }
    if (/^\s*---\s*(?:keyframe|first_frame|首帧|关键帧)\s*---\s*$/i.test(line)) {
      current.section = 'firstFrame'
      continue
    }
    if (current.section === 'headers') current.headers.push(line)
    else if (current.section === 'body') current.body.push(line)
    else current.firstFrame.push(line)
  }
  flush()
  return shots
}

/**
 * Parses shot duration, first-frame prompts and predecessor references without building a graph.
 * Input headers use `#shot <number> [sh_id]`, setting lines, `---`, body text and an optional
 * `--- keyframe ---` section. The function performs no I/O and preserves input ordering.
 * @param text Storyboard text to parse.
 * @returns Parsed shots and stable diagnostics.
 */
export const parseShotText = (text: string): ShotTextResult => {
  const diagnostics: ShotTextDiagnostic[] = []
  const shots = parseBlocks(text, diagnostics)
  const numbers = new Map<number, number>()
  const ids = new Map<string, number>()
  const byId = new Map<string, number>()
  for (const [index, shot] of shots.entries()) {
    if (shot.shotId && !byId.has(shot.shotId)) byId.set(shot.shotId, index)
  }
  for (const [shotIndex, shot] of shots.entries()) {
    const previousNumber = numbers.get(shot.index)
    if (previousNumber !== undefined) diagnostics.push({ code: 'duplicate_shot_number', shotIndex, value: String(shot.index) })
    else numbers.set(shot.index, shotIndex)
    if (shot.shotId) {
      if (ids.has(shot.shotId)) diagnostics.push({ code: 'duplicate_shot_id', shotIndex, value: shot.shotId })
      else ids.set(shot.shotId, shotIndex)
    }
  }
  const predecessors = new Map<number, number>()
  for (const [shotIndex, shot] of shots.entries()) {
    if (!shot.predecessor) continue
    const predecessorIndex = byId.get(shot.predecessor)
    if (predecessorIndex === undefined) {
      diagnostics.push({ code: 'missing_predecessor', shotIndex, value: shot.predecessor })
    } else {
      predecessors.set(shotIndex, predecessorIndex)
    }
  }
  const cycleReported = new Set<number>()
  const visited = new Set<number>()
  for (let start = 0; start < shots.length; start += 1) {
    if (visited.has(start)) continue
    const path: number[] = []
    const positions = new Map<number, number>()
    let cursor: number | undefined = start
    while (cursor !== undefined && !visited.has(cursor) && !positions.has(cursor)) {
      positions.set(cursor, path.length)
      path.push(cursor)
      cursor = predecessors.get(cursor)
    }
    if (cursor !== undefined) {
      const cycleStart = positions.get(cursor)
      if (cycleStart !== undefined) {
        for (const index of path.slice(cycleStart)) cycleReported.add(index)
      }
    }
    for (const index of path) visited.add(index)
  }
  for (const [shotIndex, shot] of shots.entries()) {
    const target = predecessors.get(shotIndex)
    if (cycleReported.has(shotIndex)) {
      diagnostics.push({ code: 'predecessor_cycle', shotIndex })
    } else if (target !== undefined && target > shotIndex && shot.predecessor) {
      diagnostics.push({ code: 'forward_predecessor', shotIndex, value: shot.predecessor })
    }
  }
  diagnostics.sort((left, right) => left.shotIndex - right.shotIndex || (left.code < right.code ? -1 : left.code > right.code ? 1 : 0))
  return { shots, diagnostics }
}
