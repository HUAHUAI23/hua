/** 在本机记住打开的作品、稿件面板布局和未保存的修改，切换页面或重启后恢复。 */
import type { Review } from './SelectionEditor.tsx'
import type { DocumentId } from '@hua/documents/types'
import type { Position, ScriptId } from '@hua/playbooks/types'

const STORAGE_KEY = 'hua.playbooks.place'

/** 稿件面板占工作区宽度的百分比范围。 */
export const PANEL_WIDTH = { min: 30, max: 70, initial: 46 } as const

/** 离开时打开的作品与位置。 */
export interface OpenPlace {
  readonly scriptId: ScriptId
  readonly title: string
  readonly position?: Position | undefined
}

/** 尚未保存的稿件正文及其依据的版本。 */
export interface UnsavedDraft {
  readonly base: number
  readonly content: string
}

interface CandidateDraft {
  readonly runId: string
  readonly content: string
  readonly undo: readonly string[]
  readonly redo: readonly string[]
  readonly typing: boolean
}

/** 整稿对照按永久集键和会话轮次定位。 */
export interface WritingStep extends Position {
  readonly scriptId: ScriptId
  readonly turn?: number
}

interface SelectionResult {
  readonly version: number
  readonly status: 'applied' | 'discarded'
}

/** 本机记录。 */
export interface Place {
  readonly open?: OpenPlace | undefined
  /** 宽度共用。收起的作品记录当时的运行 ID，没有运行时为空串。 */
  readonly panel: { readonly width: number, readonly closed: Readonly<Record<ScriptId, string>> }
  readonly fontSize?: number | undefined
  readonly selectionHintSeen?: boolean
  /** 每部作品最近一次成功交接的工作区，打开选择器时从注册列表核对。 */
  readonly handoffs?: Readonly<Record<ScriptId, string>>
  /** 以运行 ID 隔离逐处决定，按 Host 的修改顺序记录接受、放弃或未决定。 */
  readonly updateReviews?: Readonly<Record<string, { readonly runId: string, readonly choices: string }>>
  /** 链运行对应的步骤，episode 保存永久集键。 */
  readonly writingSteps?: Readonly<Record<string, WritingStep>>
  /** 各会话选段建议的最终决定，按轮次区分重复的要求。 */
  readonly selectionResults?: Readonly<Record<string, SelectionResult>>
  /** 每部作品保留当前待审稿的本机手改，按运行标识隔离。 */
  readonly candidateDrafts?: Readonly<Record<string, CandidateDraft>>
  /** 各稿件的选段请求与建议，按文档或候选运行隔离。 */
  readonly reviews?: Readonly<Record<string, Review>>
  readonly drafts: Readonly<Record<DocumentId, UnsavedDraft>>
}

/** 同步读写的本机记录。 */
export interface PlaceStore {
  subscribe(this: void, listener: () => void): () => void
  read(): Place
  write(change: Partial<Place>): void
}

const EMPTY: Place = { panel: { width: PANEL_WIDTH.initial, closed: {} }, drafts: {} }

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPosition(value: unknown): value is Position {
  return isRecord(value) && typeof value.stageId === 'string' && typeof value.stepId === 'string'
    && (value.episode === null || typeof value.episode === 'number')
}

function isOpen(value: unknown): value is OpenPlace {
  return isRecord(value) && typeof value.scriptId === 'string'
    && typeof value.title === 'string' && (value.position === undefined || isPosition(value.position))
}

function isWritingSteps(value: unknown): value is NonNullable<Place['writingSteps']> {
  return isRecord(value) && Object.values(value).every(item =>
    isRecord(item) && typeof item.scriptId === 'string' && isPosition(item)
    && (item.turn === undefined || (typeof item.turn === 'number' && Number.isSafeInteger(item.turn) && item.turn >= -1)))
}

function isDrafts(value: unknown): value is Place['drafts'] {
  return isRecord(value) && Object.values(value).every(draft =>
    isRecord(draft) && typeof draft.base === 'number' && typeof draft.content === 'string')
}

function texts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isReview(item: unknown): item is Review {
  if (!isRecord(item)) return false
  const { key, source, instruction, start, end, versions, index, pending, unchanged } = item
  return typeof key === 'string' && typeof source === 'string' && typeof instruction === 'string'
    && (item.visibleText === undefined || typeof item.visibleText === 'string')
    && typeof start === 'number' && Number.isInteger(start) && start >= 0
    && typeof end === 'number' && Number.isInteger(end) && end > start && end <= source.length
    && (item.resultKeys === undefined || (texts(item.resultKeys) && texts(versions) && item.resultKeys.length === versions.length))
    && texts(versions) && typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < Math.max(1, versions.length)
    && (item.decisions === undefined || (isRecord(item.decisions) && versions.length > 0
      && Object.entries(item.decisions).every(([key, value]) => /^(0|[1-9]\d*)$/u.test(key) && typeof value === 'boolean')))
    && (unchanged === undefined || typeof unchanged === 'boolean')
    && (pending === undefined || (isRecord(pending) && typeof pending.prompt === 'string'
      && (pending.steeringOffset === undefined || (typeof pending.steeringOffset === 'number' && Number.isSafeInteger(pending.steeringOffset) && pending.steeringOffset >= 0))
      && (pending.intent === 'ask' || pending.intent === 'auto' || pending.intent === 'rewrite') && typeof pending.after === 'number' && Number.isInteger(pending.after)))
}

function isCandidateDrafts(value: unknown): value is NonNullable<Place['candidateDrafts']> {
  return isRecord(value) && Object.values(value).every(draft =>
    isRecord(draft) && typeof draft.runId === 'string' && typeof draft.content === 'string'
    && texts(draft.undo) && texts(draft.redo) && typeof draft.typing === 'boolean')
}

function parse(raw: string | null): Place {
  const value: unknown = JSON.parse(raw ?? '{}')
  if (!isRecord(value)) return EMPTY
  const { open, panel, drafts } = value
  return {
    open: isOpen(open) ? open : undefined,
    panel: isRecord(panel) && typeof panel.width === 'number' ? {
      width: clampPanelWidth(panel.width),
      closed: isRecord(panel.closed) ? Object.fromEntries(
        Object.entries(panel.closed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      ) : {},
    } : EMPTY.panel,
    ...(typeof value.selectionHintSeen === 'boolean' && { selectionHintSeen: value.selectionHintSeen }),
    fontSize: typeof value.fontSize === 'number' ? value.fontSize : undefined,
    ...(isRecord(value.handoffs) && { handoffs: Object.fromEntries(
      Object.entries(value.handoffs).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    ) }),
    ...(isRecord(value.updateReviews) && { updateReviews: Object.fromEntries(
      Object.entries(value.updateReviews).filter((entry): entry is [string, { runId: string, choices: string }] => {
        const item = entry[1]
        return isRecord(item) && typeof item.runId === 'string' && typeof item.choices === 'string' && /^[+?-]+$/.test(item.choices)
      }),
    ) }),
    ...(isWritingSteps(value.writingSteps) ? { writingSteps: value.writingSteps } : {}),
    ...(isRecord(value.selectionResults) && { selectionResults: Object.fromEntries(
      Object.entries(value.selectionResults).filter((entry): entry is [string, SelectionResult] => {
        const item = entry[1]
        return isRecord(item) && (item.status === 'applied' || item.status === 'discarded')
          && typeof item.version === 'number' && Number.isSafeInteger(item.version) && item.version >= 2
      }),
    ) }),
    ...(isRecord(value.reviews) && { reviews: Object.fromEntries(
      Object.entries(value.reviews).filter((entry): entry is [string, Review] => isReview(entry[1]) && entry[0] === entry[1].key),
    ) }),
    ...(isCandidateDrafts(value.candidateDrafts) && { candidateDrafts: value.candidateDrafts }),
    drafts: isDrafts(drafts) ? drafts : EMPTY.drafts,
  }
}

/**
 * @param width - 百分比。
 * @returns 限制在可用范围内的整数百分比。
 */
export function clampPanelWidth(width: number): number {
  return Math.round(Math.min(PANEL_WIDTH.max, Math.max(PANEL_WIDTH.min, width)))
}

/**
 * @param storage - 浏览器本地存储，省略时只在内存中保留。
 * @returns 本机记录。存储不可用或内容损坏时从空记录开始，不影响写作。
 */
export function createPlaceStore(storage?: Pick<Storage, 'getItem' | 'setItem'>): PlaceStore {
  const listeners = new Set<() => void>()
  let current = EMPTY
  try {
    if (storage) current = parse(storage.getItem(STORAGE_KEY))
  } catch (error) {
    console.error('hua-ui-playbooks: 无法读取本机位置', error)
  }
  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    read: () => current,
    write: change => {
      current = { ...current, ...change }
      for (const listener of listeners) listener()
      try {
        storage?.setItem(STORAGE_KEY, JSON.stringify(current))
      } catch (error) {
        console.error('hua-ui-playbooks: 无法保存本机位置', error)
      }
    },
  }
}
