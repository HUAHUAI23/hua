import type { PlaybookStage, ScriptCheckpointRecord, ScriptContextEpisodes, ScriptContextSource, ScriptDocument, ScriptDocumentVersion, ScriptEpisode, ScriptStageRun } from '@mina/contracts/modules/screenwriting'
import { SCRIPT_TEXT_MAX_CHARS, validateScriptContextSources,scriptCheckpointResultIds,scriptStepIdentity } from '@mina/contracts/modules/screenwriting'
import { HttpError } from '../../lib/http/http-error'
import type { ScriptStepTarget } from './engine/step-runner'
import type { ScriptCurrentSectionContext } from './capability/context-assembler'
import { checkHash } from './validation/core'
import type { ScriptCheckpointChainItem } from './checkpoint-ledger.drizzle-repository'
import { checkpointSnapshot } from './checkpoint-snapshots'

type Provenance = { stage: number; step?: number; checkpointId: string; documentId: string; version: number; title: string; purpose: 'reference' }
const missing = (detail: string) => new HttpError(409, 'SCRIPT_CONTEXT_SOURCE_UNAVAILABLE', { fallbackMessage: `Selected context is unavailable: ${detail}` })

/** What one generation reads: the author's material and the selected results. */
export interface ScriptContextRequest {
  includeInitialInput: boolean
  sources: readonly ScriptContextSource[]
}

/** A reference the step asked for that has no adopted or committed text yet. */
export interface ScriptContextMiss { stage: number; step?: number; title: string; episodeNumber?: number }

/** A result a source offers, before its text is read. */
type Candidate = {
  documentId: string; docType: string; episodeId: string | null; bodySectionId?: string | null | undefined
  version: number; expectedHash?: string | undefined
  provenance: Omit<Provenance, 'purpose'>
}

/**
 * Which episodes of an episodic result one episode reads. An earlier stage's
 * result is read for the episode itself plus the range; a later stage's result
 * (a reverse reference) only for episodes before it, since its own episode is
 * written from this one. `before` counts the nearest earlier episodes that
 * have a result, so a gap in what is adopted does not hide the latest one.
 */
export function referencedEpisodes(available: readonly number[], episode: number, range: ScriptContextEpisodes | undefined, reverse: boolean): number[] {
  const sorted = [...new Set(available)].sort((a, b) => a - b)
  if (range === 'all') return reverse ? sorted.filter(number => number < episode) : sorted
  const before = range?.before ?? 0, after = reverse ? 0 : range?.after ?? 0
  const earlier = before > 0 ? sorted.filter(number => number < episode).slice(-before) : []
  return [...earlier, ...sorted.filter(number => reverse ? false : number >= episode && number <= episode + after)]
}

/**
 * Resolves a step's references to immutable adopted or committed versions.
 * Generation, revision and sync all read through here, so a manuscript's basis
 * is the same whichever way it was written.
 *
 * For an episode-by-episode step each reference carries the episodes of the
 * batch it was chosen for (`forEpisodes`), so every episode's call reads its
 * own range and nothing more. A reference with no adopted text yet is skipped
 * and reported in `misses`; it never falls back to a live draft.
 */
export async function resolveExplicitScriptContext(input: {
  request: ScriptContextRequest
  stages: readonly PlaybookStage[]; run: ScriptStageRun; initialInput: string; targets: ScriptStepTarget[]
  documents: ScriptDocument[]; episodes: ScriptEpisode[]
}, repository: {
  /** Selection topology only; snapshots are loaded with `checkpoint` after a choice is made. */
  history(stage: number): Promise<{ headId: string | null; items: ScriptCheckpointChainItem[] }>
  checkpoint(id: string): Promise<ScriptCheckpointRecord | undefined>
  version(documentId: string, version: number): Promise<ScriptDocumentVersion>
  stepNumber(stepRunId: string): Promise<number | undefined>
}) {
  if (validateScriptContextSources(input.stages).length) throw missing('the workflow contains missing or forward references')
  const currentIndex = input.stages.findIndex(stage => stage.stage === input.run.stage)
  const currentStage = input.stages[currentIndex]
  const episodeNumbers = new Map(input.episodes.map(episode => [episode.id, episode.number]))
  const numberOf = (episodeId: string | null | undefined) => episodeId ? episodeNumbers.get(episodeId) : undefined
  const targetNumbers = [...new Set(input.targets.flatMap(target => target.episodeNumber ? [target.episodeNumber] : []))].sort((a, b) => a - b)
  // An episode-by-episode step chooses references per episode; a whole-work step reads every episode.
  const perEpisode = Boolean(currentStage?.episodic) && targetNumbers.length > 0
  const inCursor = (episodeId: string | null | undefined) => !episodeId
    || input.episodes.some(episode => episode.id === episodeId && episode.number >= (input.run.cursorFrom ?? 0) && episode.number <= (input.run.cursorTo ?? 0))
  const adoptedCandidate = (document: ScriptDocument, stage: number): Candidate => ({ documentId: document.id, docType: document.docType,
    episodeId: document.episodeId ?? null, bodySectionId: document.bodySectionId, version: document.finalizedVersion!,
    provenance: { stage, checkpointId: `adopted_${document.id}_${document.finalizedVersion}`, documentId: document.id, version: document.finalizedVersion!, title: document.title } })
  const sourceCache = new Map<string, Promise<Candidate[]>>()
  const readSource = (source: ScriptContextSource) => {
    const key = JSON.stringify([source.kind, source.stage, source.kind === 'step_final' ? source.stepId ?? source.step : null])
    if (!sourceCache.has(key)) sourceCache.set(key, (async () => {
      const definition = input.stages.find(stage => stage.stage === source.stage)
      if (!definition) throw missing(`stage ${source.stage}`)
      const producer = source.kind === 'step_final' ? definition.steps.find(step => source.stepId ? scriptStepIdentity(source.stage, step) === source.stepId : step.no === source.step) : undefined
      const history = await repository.history(source.stage)
      const byId = new Map(history.items.map(item => [item.id, item])), seen = new Set<string>()
      let id = history.headId, chosen: ScriptCheckpointChainItem | undefined
      while (id && !seen.has(id)) {
        seen.add(id)
        const checkpoint = byId.get(id)
        if (!checkpoint) break
        // An amend re-adopts a manuscript in place, so it answers the same reference.
        if (checkpoint.kind === 'commit' || checkpoint.kind === 'amend') {
          const step = checkpoint.label?.step ?? (checkpoint.stepRunId ? await repository.stepNumber(checkpoint.stepRunId) : undefined)
          const covers = !definition.episodic || (checkpoint.cursorFrom <= (input.run.cursorFrom ?? 0) && checkpoint.cursorTo >= (input.run.cursorTo ?? 0))
          const matchesStep = source.kind === 'step_final' && (source.stepId ? (checkpoint.label?.stepId ?? `step_${source.stage}_${step}`) === source.stepId : step === source.step)
          if (source.kind === 'stage_final' ? checkpoint.resumeState.status === 'stage_done' : matchesStep && covers) { chosen = checkpoint; break }
        }
        id = checkpoint.parentId
      }
      if (!chosen && source.kind === 'stage_final') {
        // Adopted manuscripts exist before their stage finishes (an episodic
        // stage mid-way). Read the immutable adopted version, never a live edit.
        const types = new Set(definition.deliverable.map(item => item.docType))
        return input.documents.filter(document => types.has(document.docType) && document.finalizedVersion).map(document => adoptedCandidate(document, source.stage))
      }
      // Not written on the current line of work yet: nothing to read.
      if (!chosen) return []
      const checkpoint = await repository.checkpoint(chosen.id)
      if (!checkpoint) throw missing(`checkpoint ${chosen.id}`)
      const resultTypes = new Set((producer ?? definition.steps.at(-1))?.writes.map(write => write.docType) ?? [])
      const snapshots = checkpointSnapshot(checkpoint, 'after', input.documents.map(document => ({ ...document, episodeId: document.episodeId ?? null })))
        .filter(snapshot => source.kind === 'step_final'
          ? scriptCheckpointResultIds(checkpoint).includes(snapshot.id) && resultTypes.has(snapshot.docType)
            && (snapshot.docType !== 'step_result' || snapshot.ownerStepId === producer?.id && snapshot.ownerStage === source.stage)
            && (!definition.episodic || inCursor(snapshot.episodeId))
          : resultTypes.has(snapshot.docType) && snapshot.finalizedVersion !== null)
      if (!snapshots.length) throw missing(`checkpoint ${checkpoint.id} has no manuscripts`)
      return snapshots.map(snapshot => {
        const version = source.kind === 'stage_final' ? snapshot.finalizedVersion! : snapshot.version
        return { documentId: snapshot.id, docType: snapshot.docType, episodeId: snapshot.episodeId ?? null, bodySectionId: snapshot.bodySectionId, version,
          ...(version === snapshot.version && snapshot.contentHash ? { expectedHash: snapshot.contentHash } : {}),
          provenance: { stage: source.stage, ...(source.kind === 'step_final' ? { step: checkpoint.label?.step ?? source.step } : {}),
            checkpointId: checkpoint.id, documentId: snapshot.id, version, title: snapshot.title } }
      })
    })())
    return sourceCache.get(key)!
  }

  // Selected results in reading order; `episodes` is absent when every target reads the result.
  const selected = new Map<string, { candidate: Candidate; episodes?: Set<number> }>()
  const select = (candidate: Candidate, episode?: number) => {
    const key = `${candidate.documentId}:${candidate.version}`
    const entry = selected.get(key)
    if (!entry) { selected.set(key, { candidate, ...(episode === undefined ? {} : { episodes: new Set([episode]) }) }); return }
    if (episode === undefined) delete entry.episodes
    else entry.episodes?.add(episode)
  }
  const misses: ScriptContextMiss[] = []
  for (const source of input.request.sources) {
    const candidates = await readSource(source)
    const sourceIndex = input.stages.findIndex(stage => stage.stage === source.stage)
    const definition = input.stages[sourceIndex]!
    const step = source.kind === 'step_final' ? definition.steps.find(item => source.stepId ? scriptStepIdentity(source.stage, item) === source.stepId : item.no === source.step) : undefined
    const miss = { stage: source.stage, ...(step ? { step: step.no } : {}), title: step?.title ?? definition.deliverable[0]?.title ?? definition.title }
    if (!perEpisode || !definition.episodic) {
      if (!candidates.length) misses.push(miss)
      for (const candidate of candidates) select(candidate)
      continue
    }
    const shared = candidates.filter(candidate => numberOf(candidate.episodeId) === undefined)
    for (const candidate of shared) select(candidate)
    const byEpisode = new Map<number, Candidate[]>()
    for (const candidate of candidates) {
      const number = numberOf(candidate.episodeId)
      if (number !== undefined) byEpisode.set(number, [...byEpisode.get(number) ?? [], candidate])
    }
    const reverse = sourceIndex > currentIndex
    for (const episode of targetNumbers) {
      const numbers = source.kind === 'stage_final' ? referencedEpisodes([...byEpisode.keys()], episode, source.episodes, reverse) : byEpisode.has(episode) ? [episode] : []
      for (const number of numbers) for (const candidate of byEpisode.get(number) ?? []) select(candidate, episode)
      // A reverse reference is context that may not exist yet; an episode's own source is reported when it is not there.
      if (!reverse && !shared.length && !byEpisode.has(episode)) misses.push({ ...miss, episodeNumber: episode })
    }
  }
  // Continuity: an episodic stage reads the adopted results its own earlier
  // episodes delivered, never their live drafts.
  const continuity = currentStage?.episodic?.continuity ?? 0
  if (currentStage && continuity > 0 && perEpisode) {
    const resultTypes = new Set(currentStage.deliverable.map(item => item.docType))
    const previous = input.documents.filter(document => resultTypes.has(document.docType) && document.finalizedVersion && numberOf(document.episodeId) !== undefined)
      .sort((a, b) => numberOf(a.episodeId)! - numberOf(b.episodeId)!)
    for (const episode of targetNumbers) for (const document of previous) {
      const number = numberOf(document.episodeId)!
      if (number < episode && number >= episode - continuity) select(adoptedCandidate(document, currentStage.stage), episode)
    }
  }
  const entries = await Promise.all([...selected.values()].map(async ({ candidate, episodes }) => {
    const saved = await repository.version(candidate.documentId, candidate.version)
    if (candidate.expectedHash && checkHash(saved.content) !== candidate.expectedHash) throw missing(`${candidate.provenance.title}, version ${candidate.version}`)
    return { candidate, content: saved.content, ...(episodes ? { episodes: [...episodes].sort((a, b) => a - b) } : {}) }
  }))
  const inputRefs: Array<{ kind: 'document'; id: string; revision: number; contentHash: string }> = []
  const contextSources: Provenance[] = []
  for (const entry of entries) {
    if (!inputRefs.some(ref => ref.id === entry.candidate.documentId && ref.revision === entry.candidate.version)) inputRefs.push({ kind: 'document', id: entry.candidate.documentId, revision: entry.candidate.version, contentHash: checkHash(entry.content) })
    contextSources.push({ ...entry.candidate.provenance, purpose: 'reference' })
  }
  for (const target of input.targets) {
    const document = input.documents.find(document => document.id === target.documentId)
    if (document) inputRefs.push({ kind: 'document', id: document.id, revision: document.version, contentHash: checkHash(target.content) })
  }
  const readSections: ScriptCurrentSectionContext[] = entries.map(entry => {
    const episodeNumber = numberOf(entry.candidate.episodeId)
    return { documentId: entry.candidate.documentId, docType: entry.candidate.docType, sectionId: entry.candidate.bodySectionId ?? 'sec_body', content: entry.content,
      source: { ...entry.candidate.provenance, purpose: 'reference' as const },
      ...(episodeNumber !== undefined ? { episodeNumber } : {}), ...(entry.episodes ? { forEpisodes: entry.episodes } : {}) }
  })
  const upstream = input.request.includeInitialInput ? input.initialInput : ''
  if (inputRefs.length > 100 || upstream.length + readSections.reduce((size, section) => size + section.content.length, 0) + input.targets.reduce((size, target) => size + target.content.length, 0) > SCRIPT_TEXT_MAX_CHARS) {
    throw new HttpError(400, 'SCRIPT_CONTEXT_TOO_LARGE', { fallbackMessage: 'The selected context is too large. Select fewer manuscripts.' })
  }
  return { documents: input.documents, episodes: input.episodes, targets: input.targets, upstream, readSections, inputRefs, contextSources, misses,
    relatedDocuments: readSections.map(section => ({ id: section.documentId, docType: section.docType, content: section.content, ...(section.episodeNumber ? { episodeNumber: section.episodeNumber } : {}) })) }
}
