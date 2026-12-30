import { z } from 'zod'

import type { PackState, ReviewPart, SessionRef } from '../../agent-kernel/public/capability'
import { digest } from '../../agent-kernel/public/execution-identity'
import type { ShotFact, WorkspaceOverview } from './ports'
import { compileSelection, continuationPlan, selectShots } from './tools/shot-selection'

export const VISUAL_DECISION = 'decide_visual_inputs'
export const visualScope = z.enum(['objective', 'storyboard', 'compile', 'video'])
type Scope = z.infer<typeof visualScope>
export const visualImpact = {
  visualImpact: z.literal('independent').optional().describe('Only when the remaining visual gaps do not affect this operation. This is your assessment for this call, never a user decision.'),
}
const subjectSchema = z.object({
  scope: visualScope,
  targets: z.array(z.object({ ref: z.string(), revision: z.string() })).min(1).max(200),
})
export type VisualSubject = z.infer<typeof subjectSchema>
type Decision = 'ignore' | 'upload' | 'generate'
type Choice = VisualSubject['targets'][number] & {
  scope: Scope
  decision: Decision
  evidence: { message?: string; gate?: string }
}
type Adoption = { ref: string; selection: string; attachment: string; picture?: string; message?: string; gate?: string }
type Memory = { objective?: string; choices: Choice[]; adoptions: Adoption[] }
const memory = (data?: Readonly<PackState>): Memory => (data?.visuals as Memory | undefined) ?? { choices: [], adoptions: [] }
const objectiveOf = (session: SessionRef) => session.objectiveKey ?? session.objectiveId
const currentChoices = (session: SessionRef, saved: Memory) => saved.objective === objectiveOf(session) ? saved.choices : []

export function parseSubject(subject: string): VisualSubject | undefined {
  try { return subjectSchema.safeParse(JSON.parse(subject)).data } catch { return undefined }
}

/** One active choice per input and scope. New explicit instructions can narrow or replace it.
 * Neither the choice nor an image selection is authority to start a generation. */
export function recordChoice(data: Readonly<PackState>, session: SessionRef, subject: VisualSubject,
  decision: Decision | 'reset', evidence: Choice['evidence']): PackState {
  const previous = memory(data)
  const selected = new Set(subject.targets.map(target => target.ref))
  const choices = currentChoices(session, previous).filter(choice => !selected.has(choice.ref)
    || subject.scope !== 'objective' && choice.scope !== subject.scope)
  if (decision !== 'reset') for (const target of subject.targets) choices.push({ ...target, scope: subject.scope, decision, evidence })
  return { ...data, visuals: { objective: objectiveOf(session), choices, adoptions: previous.adoptions } }
}

export function recordAdoption(data: Readonly<PackState>, adoption: Adoption): PackState {
  const previous = memory(data)
  return { ...data, visuals: { ...previous, choices: previous.choices.filter(choice => choice.ref !== adoption.ref),
    adoptions: [...previous.adoptions.filter(item => item.ref !== adoption.ref || item.picture && item.picture !== adoption.picture), adoption] } }
}

export function visualRef(state: string, view: string, anchor: string) {
  return view === anchor ? state : `${state}#${view}`
}

export function imagePlanChoices(session: SessionRef) {
  const byRef = new Map<string, Pick<Choice, 'decision' | 'revision'>>()
  for (const { ref, decision, revision } of currentChoices(session, memory(session.packState?.('production')))) {
    byRef.set(ref, { decision, revision })
  }
  return byRef
}

/** An upload accepts only its exact primary. Existing pictures and other generated
 * candidates keep their own review identity even when they share the same asset. */
export function pictureReview(view: WorkspaceOverview, session: SessionRef) {
  const known = new Map(session.acceptedParts?.('production', 'images')?.map(item => [item.ref, item.hash]))
  const history = memory(session.packState?.('production')).adoptions
  const adoptions = new Map(history.map(item => [item.ref, item.selection]))
  const kept = new Set(history.flatMap(item => item.picture ? [item.picture] : []))
  const parts: ReviewPart[] = []
  const remaining = new Set<string>()
  for (const asset of view.assets) for (const state of asset.states) {
    if (!state.images && !state.candidates) continue
    const label = (state.isDefault ? asset.name : `${asset.name} · ${state.title}`).slice(0, 200)
    const adopted = Boolean(state.selection && adoptions.get(state.ref) === state.selection && state.bound)
    const add = (ref: string, hash: string, accepted: boolean) => {
      parts.push({ ref, label, hash, refs: [state.ref], hasMedia: true })
      if (!accepted && known.get(ref) !== hash) remaining.add(state.ref)
    }
    if (state.pictures?.length) {
      for (const picture of state.pictures) add(picture.ref, picture.hash, kept.has(picture.hash) || adopted && picture.ref === state.bound)
      if (state.selection) add(state.ref, state.selection, adopted)
    }
    if (state.candidates || !state.pictures?.length) {
      add(state.ref + '#other', state.candidateRevision ?? digest([state.candidates, state.images, state.bound, asset.mediaDigest]), false)
    }
  }
  return { parts, remaining }
}

export type VisualInput = {
  ref: string
  state: string
  asset: string
  label: string
  revision: string
  aliases: string[]
  phase: 'missing' | 'bound' | 'planned' | 'blocked' | 'failed' | 'running' | 'syncing' | 'candidate'
  available: boolean
  decisions: Choice[]
}

export function visualInputs(view: WorkspaceOverview, session: SessionRef): VisualInput[] {
  const choices = currentChoices(session, memory(session.packState?.('production')))
  return view.assets.flatMap(asset => asset.states.flatMap((state, index) => {
    const primary = state.isDefault ?? (index === 0 && !asset.states.some(item => item.isDefault))
    const views = state.views?.length ? state.views : [{ key: '', anchor: true,
      revision: digest([state.ref, state.sourceDigest, view.style?.version]), ...(state.bound || state.images ? { bound: state.bound ?? state.ref } : {}) }]
    return views.map((item): VisualInput => {
      const ref = item.anchor ? state.ref : `${state.ref}#${item.key}`
      const available = Boolean(item.bound)
      const phase = item.phase === 'running' || item.phase === 'syncing' ? item.phase : available ? 'bound'
        : state.candidates && item.anchor ? 'candidate' : item.phase ?? 'missing'
      return { ref, state: state.ref, asset: asset.ref,
        label: [asset.name, ...(!primary ? [state.title] : []), ...(!item.anchor ? [item.title || item.key] : [])].join(' · '),
        revision: item.revision, phase, available,
        aliases: [ref, ...(primary && item.anchor ? [asset.ref] : []), ...(item.bound ? [item.bound] : [])],
        decisions: available ? [] : choices.filter(choice => choice.ref === ref && choice.revision === item.revision) }
    })
  }))
}

export function subjectFor(inputs: VisualInput[], refs: readonly string[], scope: Scope): VisualSubject | undefined {
  const selected = new Map<string, string>()
  for (const ref of refs) {
    const matches = inputs.filter(item => item.aliases.includes(ref))
    const item = matches[0]
    if (!item || matches.length !== 1 || item.available) return undefined
    selected.set(item.ref, item.revision)
  }
  return { scope, targets: [...selected].map(([ref, revision]) => ({ ref, revision })) }
}

export function currentSubject(inputs: VisualInput[], subject?: VisualSubject): boolean {
  return Boolean(subject?.targets.length && subject.targets.every(target =>
    inputs.some(input => input.ref === target.ref && input.revision === target.revision && !input.available)))
}

export function related(input: VisualInput, shot: ShotFact) {
  if (shot.visualRefs) return shot.visualRefs.some(ref => input.aliases.includes(ref))
  return shot.refs?.some(ref => input.aliases.includes(ref)) || shot.bound?.some(item => input.aliases.includes(item.ref))
}

export function visualGaps(inputs: VisualInput[], shots: ShotFact[], stage: Scope, full = false) {
  // A camera angle is optional unless explicitly requested. A storyboard changing
  // its framing must not turn every registered view into a new purchase.
  return inputs.filter(item => !item.available
    && (item.ref === item.state || decisionFor(item, stage))
    && (full || shots.some(shot => related(item, shot)
      || stage !== 'video' && (shot.unreferenced || !shot.refs?.length))))
}

const decisionFor = (input: VisualInput, stage: Scope) =>
  input.decisions.findLast(entry => entry.scope === 'objective' || entry.scope === stage)?.decision

/** A delivery can reuse an existing document or take without calling its authoring
 * tool. Respect explicit outstanding requests on those inputs even on that path. */
export function pendingDeliveryInputs(view: WorkspaceOverview, session: SessionRef, kind: string, id?: string) {
  if (kind !== 'storyboard' && kind !== 'shots' && kind !== 'final') return []
  const inputs = visualInputs(view, session)
  const missing = new Set<string>()
  const check = (stage: Scope, shots: ShotFact[], full = false) => {
    for (const gap of visualGaps(inputs, shots, stage, full)) {
      const decision = decisionFor(gap, stage)
      if (decision === 'generate' || decision === 'upload') missing.add(gap.ref)
    }
  }
  if (kind === 'storyboard') check('storyboard', view.shots, !view.shots.length || Boolean(view.storyboard?.problems))
  if (kind === 'shots') {
    const shots = view.shots.filter(shot => !id || shot.id === id || shot.videoMediaObjectId === id)
    check('compile', shots.filter(shot => shot.target))
    check('video', shots.filter(shot => shot.videoMediaObjectId))
  }
  if (kind === 'final') {
    const clips = new Set(view.finalCut?.clipMedia)
    check('video', view.shots.filter(shot => shot.videoMediaObjectId && clips.has(shot.videoMediaObjectId)))
  }
  return [...missing]
}

/** A person can have different instructions for compilation and rendering.
 * Include any earlier shot that a continuation would actually start. */
export function panelVisualNeeds(inputs: VisualInput[], view: WorkspaceOverview, shot: ShotFact) {
  if (!inputs.some(input => !input.available)) return {}
  const needs = (stage: 'compile' | 'video', shots: ShotFact[]) => {
    const gaps = visualGaps(inputs, shots, stage).filter(item => decisionFor(item, stage) !== 'ignore')
    return { gaps: gaps.map(item => item.label), waiting: gaps.filter(item => decisionFor(item, stage)).map(item => item.label) }
  }
  const compile = needs('compile', [shot])
  const video = needs('video', selectedShots(view, 'video', { shots: [shot.id] }))
  return {
    ...(compile.gaps.length ? { visualGaps: compile.gaps } : {}),
    ...(compile.waiting.length ? { waitingImages: compile.waiting } : {}),
    ...(video.gaps.length ? { videoGaps: video.gaps } : {}),
    ...(video.waiting.length ? { waitingVideoImages: video.waiting } : {}),
  }
}

export function visualFacts(inputs: VisualInput[], shots: ShotFact[], remaining: Set<string>, review: boolean) {
  const affected = inputs.filter(item => (item.ref === item.state || item.decisions.length || ['running','syncing'].includes(item.phase))
    && (!item.available || item.phase !== 'bound'))
  const lines: string[] = []
  if (affected.length) {
    lines.push(`visual inputs: ${inputs.filter(item => item.ref === item.state && item.available).length}/${inputs.filter(item => item.ref === item.state).length} bound (main images). Additional views are optional unless requested. Gaps and changes:`)
    for (const item of affected.slice(0, 60)) {
      const uses = shots.filter(shot => related(item, shot)).map(shot => shot.index)
      const decisions = item.decisions.map(choice => `${choice.scope}=${choice.decision}`)
      lines.push(`  ${item.ref} ${item.phase}${item.available ? ' (previous binding exists)' : ''}${uses.length ? ' shots ' + uses.slice(0, 16).join(',') : ''}${decisions.length ? ' person: ' + decisions.join(', ') : ''}`)
    }
    if (affected.length > 60) lines.push(`  ${affected.length - 60} more visual inputs in read_workspace (assets).`)
  }
  if (review && remaining.size) lines.push('Reference images without recorded item acceptance: ' + [...remaining].slice(0, 60).join(', '))
  return lines.join('\n')
}

export function selectedShots(view: WorkspaceOverview, stage: Scope, args: Record<string, unknown>): ShotFact[] {
  const named = Array.isArray(args.shots) ? new Set<string>(args.shots) : undefined
  if (stage === 'compile') return compileSelection(view.shots, args.scope, named)
  if (stage === 'video') {
    const scope = named ? [...named] : args.shots === 'missing' ? 'missing' : 'all'
    return continuationPlan(view.shots, selectShots(view.shots, scope).chosen).render
  }
  return named ? view.shots.filter(shot => named.has(shot.id)) : view.shots
}

const stageFor = (tool: string) => tool === 'write_storyboard' ? 'storyboard' : tool === 'compile_shots' ? 'compile'
  : tool === 'generate_shot_videos' ? 'video' : undefined

/** A question is already a judgment that the choice matters. A sibling call
 * cannot assume the answer, regardless of the order the model emitted them. */
export function awaitsVisualChoice(inputs: VisualInput[], view: WorkspaceOverview, tool: string, args: Record<string, unknown>,
  question: string, details: Record<string, unknown>) {
  const stage = stageFor(tool)
  const allShots = stage === 'storyboard' && !Array.isArray(args.shots)
  if (question === 'use_attached_image') {
    // A replacement can change a shot even when the previous primary exists.
    let ref = details.asset
    if (typeof details.subject === 'string') {
      try { ref = JSON.parse(details.subject).ref } catch { return allShots }
    }
    const target = inputs.find(item => item.aliases.includes(String(ref)))
    if (tool === 'generate_asset_images') return !Array.isArray(args.only) || args.only.some(key => target?.aliases.includes(key))
    return allShots || Boolean(stage && target && selectedShots(view, stage, args).some(shot =>
      related(target, shot) || stage !== 'video' && (shot.unreferenced || !shot.refs?.length)))
  }
  if (question !== VISUAL_DECISION) return false
  const subject = typeof details.subject === 'string' ? parseSubject(details.subject)
    : Array.isArray(details.refs)
      ? subjectFor(inputs, details.refs, visualScope.parse(details.scope)) : undefined
  if (!subject) return false
  const selected = new Set(subject.targets.map(item => item.ref))
  if (details.action && details.action !== 'ask' && details.action !== 'upload'
    && inputs.filter(item => selected.has(item.ref)).every(item =>
      (decisionFor(item, subject.scope) ?? 'reset') === details.action)) return false
  if (tool === 'generate_asset_images') {
    const only = Array.isArray(args.only) ? new Set(args.only) : undefined
    return !only || inputs.some(item => selected.has(item.ref) && item.aliases.some(ref => only.has(ref)))
  }
  if (!stage || subject.scope !== 'objective' && subject.scope !== stage) return false
  return visualGaps(inputs, selectedShots(view, stage, args), stage, allShots)
    .some(input => selected.has(input.ref))
}

/** No universal image requirement. An independent operation can proceed in the same
 * call. A request to obtain specific inputs remains in force until the person changes it. */
export function visualIssue(inputs: VisualInput[], view: WorkspaceOverview, tool: string, args: Record<string, unknown>) {
  const stage = stageFor(tool)
  if (!stage) return
  const shots = selectedShots(view, stage, args)
  const full = stage === 'storyboard' && !Array.isArray(args.shots)
  const gaps = visualGaps(inputs, shots, stage, full)
  const waiting: string[] = [], unclear: string[] = []
  for (const gap of gaps) {
    const choice = decisionFor(gap, stage)
    if (choice === 'ignore') continue
    if (choice) waiting.push(`${gap.ref} (${choice})`)
    else if (args.visualImpact !== 'independent') unclear.push(gap.ref)
  }
  if (waiting.length) return `The person requested visual material still missing for ${stage}: ${waiting.slice(0, 24).join(', ')}. No operation started. A changed instruction can be recorded with ${VISUAL_DECISION}.`
  if (unclear.length) return `Missing visual inputs for ${stage}: ${unclear.slice(0, 24).join(', ')}. If independent, visualImpact="independent" applies to this call alone. Material effects belong to the person (${VISUAL_DECISION}). Planning and acceptance of other work do not supply images.`
}
