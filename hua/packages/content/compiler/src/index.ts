/** Storyboard and single-shot compiler inputs. */
import { checkShotOrder, type OrderDiagnostic } from './shot-order.ts'
import { durationKeys, readDuration, stripMarks, type ShotDuration } from './settings.ts'

export type { ShotDuration } from './settings.ts'
export * from './envelope.ts'
export * from './references.ts'
export type { ShotCapabilities, ShotSettings } from './capability.ts'
export * from './slot-packer.ts'
export * from './token-renderer.ts'
export * from './plan-graph.ts'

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
    | OrderDiagnostic['code']
    | 'invalid_duration'
    | 'invalid_predecessor'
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
const predecessorKeys = new Set(['continues', 'continue', 'continuation', 'predecessor', '前驱', '接续', '承接'])
const predecessorValue = /^\[?(sh_[a-z0-9]{4,8})\]?\s*(?:[|｜:：—–-]+\s*([\s\S]*))?$/i

const parseBlocks = (text: string, diagnostics: ShotTextDiagnostic[]): CompiledShotText[] => {
  const lines = stripMarks(text).split('\n')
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
  diagnostics.push(...checkShotOrder(shots))
  diagnostics.sort((left, right) => left.shotIndex - right.shotIndex || (left.code < right.code ? -1 : left.code > right.code ? 1 : 0))
  return { shots, diagnostics }
}
