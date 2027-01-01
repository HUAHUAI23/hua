/** 作品内的人物卡、作者改动、逐字段出处和待确认的差异。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { DocumentIdSchema, TaskInitiatorSchema } from '@hua/contracts'
import { UUID_V7_PATTERN, uuidv7 } from '@hua/ids'
import { z } from 'zod'
import { PlaybookError } from './errors.ts'
import type { CharacterEvidence, CharacterId, CharacterProfile, CheckpointId, RunId, ScriptChange, StepId } from './types.ts'

const fields = ['goal', 'personality', 'relationships', 'address'] as const
const field = z.enum(fields)
const id = z.string().regex(UUID_V7_PATTERN)
const name = z.string().trim().min(1).max(120)
const value = z.string().trim().max(4000)
const profile = z.strictObject({ name, goal: value, personality: value, relationships: value, address: value })
const addition = profile.partial({ goal: true, personality: true, relationships: true, address: true })
const patch = profile.partial().refine(item => Object.values(item).some(v => v !== undefined))
const source = z.strictObject({ documentId: DocumentIdSchema, version: z.int().positive() })
const evidence = source.extend({ quote: z.string().min(1).max(500) })
const characterId = id.transform(v => brandString<CharacterId>(v))
const card = profile.extend({
  id: characterId,
  aliases: z.array(name),
  edited: z.array(field),
  sources: z.partialRecord(field, evidence),
  differences: z.array(evidence.extend({ field, proposed: value })),
})
const selection = z.strictObject({
  stepId: z.string().min(1).transform(v => brandString<StepId>(v)),
  episodeKey: z.int().positive().nullable(),
  ids: z.array(characterId),
})
const job = source.extend({
  checkpointId: id.transform(v => brandString<CheckpointId>(v)),
  runId: id.transform(v => brandString<RunId>(v)),
  origin: TaskInitiatorSchema, ignored: z.array(name),
  dispatched: z.boolean(),
  reason: z.enum(['model_unavailable', 'budget_exceeded', 'budget_unavailable', 'not_started', 'invalid_result', 'chain_failed', 'outcome_unknown']).optional(),
  state: z.enum(['pending', 'failed', 'unknown']),
})
export const characterStore = z.strictObject({
  cards: z.array(card), jobs: z.array(job),
  // 未设置的步骤参考全部人物。保存空数组表示作者主动取消了全部参考。
  selections: z.array(selection).default([]),
})
export type CharacterStore = z.infer<typeof characterStore>
type Card = CharacterStore['cards'][number]
export type CharacterJob = CharacterStore['jobs'][number]
export const finding = profile.extend({ quote: evidence.shape.quote })
export type Finding = z.infer<typeof finding>

const empty = { goal: '', personality: '', relationships: '', address: '' }
// 移植 mina script-cast-identity.ts 的名称规范化与合并后的别名去重。
const normalize = (text: string) => text.normalize('NFKC').trim().toLowerCase()

function aliases(current: string, previous: string[]) {
  const seen = new Set([normalize(current)])
  return previous.filter(item => {
    const key = normalize(item)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function makeCard(title: string): Card {
  return { id: brandString<CharacterId>(uuidv7()), name: title, ...empty, aliases: [], edited: [], sources: {}, differences: [] }
}

/** @param item - 工作台人物卡。
 * @returns 供写作和交接使用的独立文字副本。
 */
export function characterProfile({ id, name, goal, personality, relationships, address }: Card): CharacterProfile {
  return { id, name, goal, personality, relationships, address }
}

/** @param cards - 当前作品的人物。
 * @param key - 其他作品的 ID 视同不存在。
 */
export function character(cards: Card[], key: CharacterId): Card {
  const item = cards.find(c => c.id === key)
  if (!item) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  return item
}

function edit(cards: Card[], item: Card, changes: z.infer<typeof patch>) {
  const parsed = patch.safeParse(changes)
  if (!parsed.success) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  const next = parsed.data
  if (next.name !== undefined) {
    const key = normalize(next.name)
    if (cards.some(other => other !== item && [other.name, ...other.aliases].some(alias => normalize(alias) === key))) {
      throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT')
    }
    item.aliases = aliases(next.name, [item.name, ...item.aliases])
    item.name = next.name
  }
  for (const key of fields) {
    const text = next[key]
    if (text === undefined) continue
    const accepted = item.differences.find(d => d.field === key && d.proposed === text)
    if (accepted) {
      const { documentId, version, quote } = accepted
      item.sources[key] = { documentId, version, quote }
    } else if (item[key] !== text) item.sources = Object.fromEntries(Object.entries(item.sources).filter(([k]) => k !== key))
    item[key] = text
    if (!item.edited.includes(key)) item.edited.push(key)
    item.differences = item.differences.filter(d => d.field !== key)
  }
}

/** @param store - 持有作品写锁的快照。
 * @param change - 合并时保留双方的手改和各步骤的选择。
 */
export function changeCharacter(store: CharacterStore, change: Extract<ScriptChange, {
  kind: 'addCharacter' | 'editCharacter' | 'deleteCharacter' | 'mergeCharacters'
}>): void {
  const { cards } = store
  if (change.kind === 'addCharacter') {
    const title = addition.safeParse(change.profile)
    if (!title.success) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
    const item = makeCard(title.data.name)
    edit(cards, item, title.data)
    cards.push(item)
    return
  }
  if (change.kind === 'editCharacter') {
    edit(cards, character(cards, change.id), change.patch)
    return
  }
  const removed = character(cards, change.kind === 'deleteCharacter' ? change.id : change.remove)
  if (change.kind === 'mergeCharacters') {
    const keep = character(cards, change.keep)
    if (keep === removed) throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT')
    const merged = structuredClone(keep)
    merged.aliases = aliases(keep.name, [...keep.aliases, removed.name, ...removed.aliases])
    for (const key of fields) {
      if (!removed[key] || removed[key] === keep[key]) continue
      const combined = [keep[key], removed[key]].filter(Boolean).join('\n')
      if (!value.safeParse(combined).success) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
      merged[key] = combined
      if (keep[key]) merged.sources = Object.fromEntries(Object.entries(merged.sources).filter(([k]) => k !== key))
      else if (removed.sources[key]) merged.sources[key] = removed.sources[key]
    }
    merged.edited = [...new Set([...keep.edited, ...removed.edited, ...fields.filter(key => removed[key])])]
    merged.differences.push(...removed.differences)
    for (const selection of store.selections) {
      if (selection.ids.includes(removed.id) && !selection.ids.includes(keep.id)) selection.ids.push(keep.id)
    }
    cards[cards.indexOf(keep)] = merged
  }
  if (change.kind === 'deleteCharacter') {
    for (const job of store.jobs) job.ignored.push(removed.name, ...removed.aliases)
  }
  for (const selection of store.selections) selection.ids = selection.ids.filter(id => id !== removed.id)
  cards.splice(cards.indexOf(removed), 1)
}

/** @param cards - 应用到副本，任一条无效则不提交本批。
 * @param result - 必须有原文佐证的候选。
 * @param origin - 对应的确切稿件与摘录。
 * @param ignored - 整理期间作者已删除的人物及别名。
 */
export function applyFinding(cards: Card[], result: Finding, origin: CharacterEvidence, ignored: string[]): void {
  const key = normalize(result.name)
  if (ignored.some(title => normalize(title) === key)) return
  const exact = cards.find(item => normalize(item.name) === key)
  const matches = cards.filter(item => item.aliases.some(alias => normalize(alias) === key))
  if (!exact && matches.length > 1) throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT')
  const current = exact ?? matches[0]
  const item = current ?? makeCard(result.name)
  if (!current) cards.push(item)
  for (const field of fields) {
    const proposed = result[field]
    if (!proposed || proposed === item[field]) continue
    if (item.edited.includes(field) || item[field]) {
      if (!item.differences.some(d => d.field === field && d.proposed === proposed && d.documentId === origin.documentId && d.version === origin.version)) {
        item.differences.push({ ...origin, field, proposed })
      }
    } else {
      item[field] = proposed
      item.sources[field] = origin
    }
  }
}
