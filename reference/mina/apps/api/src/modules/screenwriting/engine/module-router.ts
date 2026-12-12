import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { ScriptPlaybookModule, ScriptRoutingDecision } from '@mina/contracts/modules/screenwriting'

/** One piece of material the router may read, before the budget is applied. */
export interface ScriptRouterMaterial {
  title: string
  /** Where the piece comes from, for example "stage 1 · step 2" or "current draft". */
  source: string
  text: string
  /** Pieces scoped to one episode are judged with that episode only. */
  episodeNumber?: number
}

interface RouterPiece { title: string; source: string; text: string }

/**
 * The router reads what the step reads, whole: a verdict about whether a
 * method's conditions hold can turn on any passage, and an excerpt would hide
 * it. Pieces scoped to one episode are grouped under that episode.
 */
export const routerMaterial = (pieces: readonly ScriptRouterMaterial[]) => {
  const present = pieces.filter(piece => piece.text.trim())
  const whole = (piece: ScriptRouterMaterial): RouterPiece => ({ title: piece.title, source: piece.source, text: piece.text })
  const episodes = [...new Set(present.flatMap(piece => piece.episodeNumber ? [piece.episodeNumber] : []))].sort((a, b) => a - b)
  return {
    shared: present.filter(piece => !piece.episodeNumber).map(whole),
    episodes: episodes.map(episodeNumber => ({ episodeNumber,
      material: present.filter(piece => piece.episodeNumber === episodeNumber).map(whole) })),
  }
}

export const ScriptRouterAnswerSchema = z.object({
  decisions: z.array(z.object({
    key: z.string(),
    episodeNumber: z.number().int().nullable().optional(),
    activate: z.boolean(),
    reason: z.string().default(''),
  })),
})

export interface ScriptRouterRequest {
  candidates: ReadonlyArray<Pick<ScriptPlaybookModule, 'key' | 'name' | 'activateWhen'>>
  step: { title: string; instruction?: string | undefined }
  userNotes?: string | undefined
  priorNotes?: readonly string[] | undefined
  creativeNotes?: string | undefined
  material: ReturnType<typeof routerMaterial>
  /** Episodes the run writes; one verdict per candidate and episode. Empty for whole-work steps. */
  episodes: readonly number[]
}

export const routerUserMessage = (request: ScriptRouterRequest): string => JSON.stringify({
  step: { title: request.step.title, ...(request.step.instruction?.trim() ? { task: request.step.instruction.trim() } : {}) },
  ...(request.userNotes?.trim() ? { authorRequest: request.userNotes.trim() } : {}),
  ...(request.priorNotes?.length ? { earlierRequests: request.priorNotes } : {}),
  ...(request.creativeNotes?.trim() ? { creativeNotes: request.creativeNotes.trim() } : {}),
  candidates: request.candidates.map(candidate => ({ key: candidate.key, name: candidate.name, conditions: candidate.activateWhen })),
  material: request.material,
  ...(request.episodes.length ? { episodes: request.episodes } : {}),
})

/** What a routing verdict depends on; an identical request reuses the earlier verdict. */
export const routingFingerprint = (request: ScriptRouterRequest): string =>
  createHash('sha256').update(routerUserMessage(request)).digest('hex')

/**
 * Normalises the router's answer to exactly one verdict per candidate (and
 * episode). Unknown keys are dropped; a missing verdict is "not loaded".
 */
export const routingDecisions = (
  request: Pick<ScriptRouterRequest, 'candidates' | 'episodes'>,
  answer: z.infer<typeof ScriptRouterAnswerSchema> | undefined,
): ScriptRoutingDecision[] => {
  const scopes: Array<number | undefined> = request.episodes.length ? [...request.episodes] : [undefined]
  return request.candidates.flatMap(candidate => scopes.map(episodeNumber => {
    const verdict = answer?.decisions.find(item => item.key === candidate.key
      && (episodeNumber === undefined || item.episodeNumber === episodeNumber || item.episodeNumber == null))
    return {
      key: candidate.key, name: candidate.name,
      activate: verdict?.activate === true,
      reason: (verdict?.reason ?? '').trim().slice(0, 300),
      ...(episodeNumber !== undefined ? { episodeNumber } : {}),
    }
  }))
}

/** The modules a verdict list loads for one call: whole-work verdicts apply to every episode. */
export const routedModulesFor = (
  decisions: readonly ScriptRoutingDecision[],
  modules: readonly ScriptPlaybookModule[],
  episodeNumber?: number,
): ScriptPlaybookModule[] => {
  const keys = new Set(decisions.filter(decision => decision.activate
    && (decision.episodeNumber === undefined || episodeNumber === undefined || decision.episodeNumber === episodeNumber)).map(decision => decision.key))
  return modules.filter(module => keys.has(module.key)).sort((left, right) => left.key.localeCompare(right.key))
}
