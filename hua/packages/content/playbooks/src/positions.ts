/** 用稳定 ID 展开全剧和逐集位置，顺序门槛与实际送给 CHN 的材料分开。 */
import { z } from 'zod'
import { PlaybookError } from './errors.ts'
import type { BasisChange, Checkpoint, EpisodeBatch, EpisodeSpec, FollowingStep, MethodDefinition, Position, StageId, StageProgress, StepDefinition, StepId, StepState } from './types.ts'

const identifier = z.string().min(1).refine(id => id === id.trim())
/** 发布与导入共用，排除连接参数、凭证和账号字段。 */
export const stepModel = z.strictObject({ provider: identifier, model: identifier })

/** 单个位置独立绑定稿件和采纳历史。 */
export interface Slot {
  readonly position: Position
  readonly batch: EpisodeBatch | null
  readonly definition: StepDefinition
  readonly required: readonly Slot[]
  readonly inputs: readonly Slot[]
  readonly history: Checkpoint[]
}

function invalid(): never {
  throw new PlaybookError('HUA_PLY_INVALID_METHOD')
}

function inRange(n: number, min: number, max: number): boolean {
  return Number.isInteger(n) && n >= min && n <= max
}

/**
 * @param method - 发布前检查步骤次序、输入来源与交付位置。
 */
export function validateMethod(method: MethodDefinition): void {
  const stages = new Map<StageId, boolean>()
  const steps = new Map<StepId, { stageId: StageId; scope: StepDefinition['scope'] }>()
  const legacy = method.formatVersion === 1
  if (!method.name.trim() || (!legacy && method.formatVersion !== 2)) invalid()
  if (legacy && method.modules !== undefined) invalid()
  const keys = new Set<string>()
  for (const module of method.modules ?? []) {
    const { key, name, body, activateWhen, version } = module
    if (!key || key.trim() !== key || key.length > 120 || keys.has(key) || keys.size >= 100
      || !name.trim() || name.length > 200 || body.length > 100_000 || !Number.isSafeInteger(version) || version < 1
      || activateWhen.length > 20 || activateWhen.some(value => !value.trim() || value.length > 1000)) invalid()
    keys.add(key)
  }
  for (const { id, title, episodic, steps: sequence, instruction, openingMessage, deliverable } of method.stages) {
    if (legacy && (instruction !== undefined || openingMessage !== undefined || deliverable !== undefined)) invalid()
    if ((instruction?.length ?? 0) > 100_000 || (openingMessage?.length ?? 0) > 10_000
      || (deliverable !== undefined && (!deliverable.trim() || deliverable.length > 200))) invalid()
    if (!legacy && id === method.delivery.stageId && sequence.at(-1)?.id !== method.delivery.stepId) invalid()
    if (!id.trim() || !title.trim() || stages.has(id) || !sequence.length) invalid()
    const first = sequence.find(step => step.scope === 'episode')
    if (episodic) {
      if (!inRange(episodic.batchSize, 1, 20) || !inRange(episodic.continuity, 0, 5)
        || first?.id !== episodic.resumeStep || (episodic.follows !== undefined && !stages.get(episodic.follows))) invalid()
    } else if (first) invalid()
    let perEpisode = false
    for (const step of sequence) {
      if (!step.id.trim() || !step.title.trim() || !step.instruction.trim() || steps.has(step.id)) invalid()
      if (legacy && (step.modules || step.mayActivate || step.checkpoint)) invalid()
      if (step.model !== undefined && !stepModel.safeParse(step.model).success) invalid()
      const selected = [...step.modules ?? [], ...step.mayActivate ?? []]
      if (new Set(selected).size !== selected.length || selected.some(key => !keys.has(key))) invalid()
      if (step.scope === 'episode') perEpisode = true
      else if (perEpisode) invalid()
      for (const ref of step.context) {
        if (ref.kind === 'step') {
          const other = steps.get(ref.stepId)
          if (other?.stageId !== ref.stageId || (other.scope === 'episode' && !perEpisode)) invalid()
        }
        if (ref.kind === 'follows_delivery' && (!perEpisode || ref.stageId !== episodic?.follows
          || (ref.after !== undefined && (legacy || !inRange(ref.after, 0, 5))))) invalid()
        if (ref.kind === 'continuity') {
          if (!perEpisode) invalid()
          if (ref.stageId === undefined) {
            if (ref.count !== episodic?.continuity) invalid()
          } else if (legacy || !inRange(ref.count, 1, 5)
            || (ref.stageId === id
              ? ref.count !== episodic?.continuity
              : !method.stages.some(stage => stage.id === ref.stageId && stage.episodic?.follows === id))) invalid()
        }
      }
      steps.set(step.id, { stageId: id, scope: step.scope })
    }
    stages.set(id, !!episodic)
  }
  if (steps.get(method.delivery.stepId)?.stageId !== method.delivery.stageId) invalid()
}

/**
 * @param slots - 本作品全部位置。
 * @param position - 调用方选中的坐标。
 * @returns 同时匹配三个坐标的位置。
 */
export function locate(slots: readonly Slot[], position: Position): Slot {
  const match = slots.find(({ position: p }) =>
    p.stageId === position.stageId && p.stepId === position.stepId && p.episode === position.episode)
  if (!match) throw new PlaybookError('HUA_PLY_INVALID_POSITION', { positions: [position] })
  return match
}

/**
 * @param method - 已发布的方法。
 * @param episodes - 从 1 连续编号的分集目录。
 * @returns 按阶段、集、步骤顺序排列的可寻址位置。
 */
export function expand(method: MethodDefinition, episodes: readonly EpisodeSpec[]): Slot[] {
  const slots: Slot[] = []
  const byStep = new Map<StepId, Map<number | null, Slot>>()
  const deliveries = new Map<StageId, Map<number, Slot>>()
  let previous: Slot[] = []
  for (const { id: stageId, steps, episodic } of method.stages) {
    if (episodic && !episodes.length) break
    const stage: Slot[] = []
    const follows = episodic?.follows ? deliveries.get(episodic.follows) : undefined
    const delivered = new Map<number, Slot>()

    function add(definition: StepDefinition, episode: number | null, prior: Slot | undefined, batch: EpisodeBatch | null): Slot {
      const inputs = new Set<Slot>()
      const followed = episode === null ? undefined : follows?.get(episode)
      for (const ref of definition.context) {
        if (ref.kind === 'step') {
          const source = byStep.get(ref.stepId)
          inputs.add(source?.get(episode) ?? source?.get(null) ?? invalid())
        } else if (ref.kind === 'follows_delivery') {
          inputs.add(followed ?? invalid())
        } else if (ref.kind === 'continuity' && ref.stageId === undefined && episode !== null) {
          for (let n = Math.max(1, episode - ref.count); n < episode; n++) {
            inputs.add(delivered.get(n) ?? invalid())
          }
        }
      }
      const required = new Set(inputs)
      if (prior) required.add(prior)
      else if (!episodic?.follows) for (const slot of previous) required.add(slot)
      if (followed) required.add(followed)
      const slot: Slot = {
        position: { stageId, stepId: definition.id, episode }, definition, batch,
        required: [...required], inputs: [...inputs], history: [],
      }
      const indexed = byStep.get(definition.id)
      if (indexed) indexed.set(episode, slot)
      else byStep.set(definition.id, new Map([[episode, slot]]))
      stage.push(slot)
      slots.push(slot)
      return slot
    }

    const resume = episodic ? steps.findIndex(step => step.id === episodic.resumeStep) : steps.length
    if (resume < 0) invalid()
    let batch = episodic ? { index: 1, from: 1, to: Math.min(episodic.batchSize, episodes.length) } : null
    let prepared: Slot | undefined
    for (const step of steps.slice(0, resume)) prepared = add(step, null, prepared, batch)
    if (episodic && batch) {
      const writing = steps.slice(resume)
      for (const { episode } of episodes) {
        if (episode > batch.to) {
          batch = { index: batch.index + 1, from: episode, to: Math.min(batch.to + episodic.batchSize, episodes.length) }
        }
        let prior = prepared
        for (const step of writing) prior = add(step, episode, prior, batch)
        delivered.set(episode, prior ?? invalid())
      }
      deliveries.set(stageId, delivered)
    }
    previous = stage
  }
  return slots
}

function stepState(slot: Slot, valid: ReadonlySet<Slot>, changes: ReadonlyMap<Slot, readonly BasisChange[]>): StepState {
  if (valid.has(slot)) return 'done'
  const saved = slot.history.at(-1)
  if (saved) {
    const edited = changes.get(slot)?.every(change => change.documentId === saved.documentId && change.currentVersion !== null)
    if (saved.kind === 'reopen' && saved.mode === 'redo' && !changes.get(slot)?.length) return 'redo'
    return edited ? 'edited' : 'redo'
  }
  return slot.required.every(input => valid.has(input)) ? 'ready' : 'waiting'
}

/**
 * @param slots - 按方法顺序展开的位置。
 * @param valid - 仍然有效的检查点所在位置，不含待审候选。
 * @returns 可继续写作的最早一集，同集按阶段顺序选择。全部完成或都缺前置稿时为 `undefined`。
 */
export function nextSlot(slots: readonly Slot[], valid: ReadonlySet<Slot>): Slot | undefined {
  let next: Slot | undefined
  for (const group of Map.groupBy(slots, slot => slot.position.stageId).values()) {
    const first = group.find(slot => !valid.has(slot))
    if (!first || !first.required.every(input => valid.has(input))) continue
    if (!next || (first.position.episode ?? 1) < (next.position.episode ?? 1)) next = first
  }
  return next
}

/**
 * 假定所选位置已采纳，判断同一阶段的下一个位置能否接着写。
 * @param slots - 按方法顺序展开的位置。
 * @param slot - 所选位置。
 * @param completed - 已完成的位置，包括上游更新后等待作者核对的稿件。
 * @param startable - 前置稿齐全时，该位置能否发起写作。
 * @returns 下一个位置及其最早缺少的前置稿，阶段末为 `null`。
 */
export function followingStep(
  slots: readonly Slot[], slot: Slot, completed: ReadonlySet<Slot>, startable: (slot: Slot) => boolean,
): FollowingStep | null {
  const next = slots[slots.indexOf(slot) + 1]
  if (next?.position.stageId !== slot.position.stageId) return null
  const gapOf = (at: Slot) => at.required.find(input => input !== slot && !completed.has(input))
  let missing = gapOf(next)
  // 前置稿总在更早的位置，沿缺口向前必然终止。
  for (let earlier = missing; earlier; earlier = gapOf(earlier)) missing = earlier
  return { position: next.position, missing: missing?.position ?? null, writable: !missing && !completed.has(next) && startable(next) }
}

/**
 * @param slots - 按方法顺序展开的位置。
 * @param valid - 仍然有效的检查点所在位置，不含待审候选。
 * @param changes - 已采纳稿件的依据变化。
 * @param episode - 所选分集，决定各阶段列出哪一集的步骤。
 * @param finished - 计算进度时保留尚待核对上游的已完成步骤。
 * @returns 各阶段进度与第一处缺口。
 */
export function progression(
  slots: readonly Slot[], valid: ReadonlySet<Slot>, changes: ReadonlyMap<Slot, readonly BasisChange[]>, episode: number | null,
  finished = valid,
): StageProgress[] {
  const stages: StageProgress[] = []
  for (const [stageId, group] of Map.groupBy(slots, slot => slot.position.stageId)) {
    const first = group.find(slot => !valid.has(slot))
    const completed = group.reduce((count, slot) => count + Number(finished.has(slot)), 0)
    const resume = first ?? group.at(-1) ?? invalid()
    const shown = episode ?? resume.position.episode ?? 1
    const states = group.map(slot => ({ position: slot.position, state: stepState(slot, valid, changes) }))
    const perEpisode = new Map<number, StepState[]>()
    for (const item of states) {
      if (item.position.episode === null) continue
      const bucket = perEpisode.get(item.position.episode)
      if (bucket) bucket.push(item.state)
      else perEpisode.set(item.position.episode, [item.state])
    }
    const episodes = perEpisode.size > 0
      ? [...perEpisode.entries()]
          .sort((left, right) => left[0] - right[0])
          .map(([, list]): StepState => {
            if (list.every(state => state === 'done')) return 'done'
            if (list.includes('edited')) return 'edited'
            if (list.includes('redo')) return 'redo'
            const firstPending = list.find(state => state !== 'done')
            return firstPending === 'waiting' ? 'waiting' : 'ready'
          })
      : undefined
    stages.push({
      stageId, completed, total: group.length, batch: first?.batch ?? null, resume: resume.position,
      locked: states.every(({ state }) => state === 'waiting'),
      redo: states.some(({ state }) => state === 'redo'),
      steps: states.filter(({ position }) => position.episode === null || position.episode === shown),
      ...(episodes && { episodes }),
    })
  }
  return stages
}
