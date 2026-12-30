import type { ShotFact, WorkspaceOverview } from './ports'
import { compileSelection, continuationPlan, selectShots } from './tools/shot-selection'

/** The compiler can infer a binding from prose. Only a known, disjoint set of
 * references proves that a pending observation is independent of a shot. */
export function observationAffectsShots(view: WorkspaceOverview, tool: string, args: Record<string, unknown>,
  refs: readonly string[], review: boolean): boolean {
  const { assets, shots } = view
  const owner = new Map<string, string | undefined>()
  const identify = (ref: string, asset: string) => {
    // A shared or ambiguous alias cannot prove independence.
    owner.set(ref, owner.has(ref) && owner.get(ref) !== asset ? undefined : asset)
  }
  for (const asset of assets) {
    identify(asset.ref, asset.ref)
    for (const state of asset.states) {
      identify(state.ref, asset.ref)
      if (state.bound) identify(state.bound, asset.ref)
    }
  }
  const watched = new Set(refs.map(ref => owner.get(ref)))
  if (!watched.size || watched.has(undefined)) return true
  const byId = new Map(shots.map(shot => [shot.id, shot]))
  const named = Array.isArray(args.shots) ? new Set<string>(args.shots) : undefined
  let selected: ShotFact[]
  if (review) {
    // The approval covers the entire compiled version, including existing nodes.
    selected = shots.filter(shot => shot.target && shot.status !== 'not_compiled')
  } else if (named && [...named].some(id => !byId.has(id))) {
    return true
  } else if (tool === 'compile_shots') {
    selected = compileSelection(shots, args.scope, named)
  } else if (tool === 'generate_shot_videos') {
    const scope = named ? [...named] : args.shots === 'missing' ? 'missing' : 'all'
    selected = continuationPlan(shots, selectShots(shots, scope).chosen).render
  } else return true

  const visited = new Set<string>()
  for (const start of selected) {
    let shot = start
    while (!visited.has(shot.id)) {
      visited.add(shot.id)
      if (!review && tool === 'compile_shots' && (shot.unreferenced || !shot.refs?.length)) return true
      if (shot.bound?.some(item => item.missing)) return true
      const inputs = [...(shot.refs ?? []), ...(shot.bound ?? []).flatMap(item => item.image ? [item.ref, item.image] : [item.ref])]
      if (!inputs.length || inputs.some(ref => !owner.get(ref) || watched.has(owner.get(ref)))) return true
      if (!shot.continues) break
      const parent = byId.get(shot.continues.shot)
      if (!parent || parent.index >= shot.index) return true
      shot = parent
    }
  }
  return false
}
