import type { ShotFact } from '../ports'

export const compileSelection = (shots: readonly ShotFact[], scope: unknown, named?: ReadonlySet<string>) =>
  shots.filter(shot => (!named || named.has(shot.id))
    && (scope === 'missing' ? shot.status === 'not_compiled' : scope === 'stale' ? shot.stale : true))

export const selectShots = (shots: readonly ShotFact[], scope: 'all' | 'missing' | readonly string[]): { chosen: ShotFact[]; unknown: string[]; stale: ShotFact[]; skippedStale: ShotFact[] } => {
  const compiled = shots.filter(shot => shot.target)
  // Naming an out-of-date node is not consent to use obsolete footage.
  if (scope === 'all') return { chosen: compiled.filter(shot => !shot.stale && shot.status !== 'running'), stale: [], skippedStale: compiled.filter(shot => shot.stale), unknown: [] }
  if (scope === 'missing') return { chosen: compiled.filter(shot => !shot.stale && (shot.status === 'ready' || shot.status === 'failed')), stale: [], skippedStale: compiled.filter(shot => shot.stale), unknown: [] }
  const byId = new Map(shots.map(shot => [shot.id, shot]))
  const unique = [...new Set(scope)]
  const chosen = unique.flatMap(id => { const shot = byId.get(id); return shot?.target && shot.status !== 'running' ? [shot] : [] })
  const stale = chosen.filter(shot => shot.stale)
  return { chosen: chosen.filter(shot => !shot.stale), stale, skippedStale: stale, unknown: unique.filter(id => !byId.get(id)?.target) }
}
export const shotList = (shots: readonly ShotFact[]) => shots.map(shot => `#${shot.index} ${shot.id}`).join(', ')
/**
 * A shot that continues another opens on that shot's last frame. The platform holds a continuation until the
 * shot it continues has finished rendering, then reads its latest successful version, so every chosen shot is
 * started at once (docs/design/agent-plaza/38). A chosen continuation whose earlier shot has no video and is not
 * rendering brings that shot along; one whose earlier shot cannot be rendered (not compiled) is left out.
 */
export const continuationPlan = (shots: readonly ShotFact[], chosen: readonly ShotFact[]) => {
  const byId = new Map(shots.map(shot => [shot.id, shot]))
  const requested = new Set(chosen.map(shot => shot.id))
  const picked = new Map<string, ShotFact>()
  const brought: ShotFact[] = [], blocked: Array<{ shot: ShotFact; on: ShotFact }> = []
  const hasVideo = (shot: ShotFact) => Boolean(shot.videoMediaObjectId || shot.earlierVideo) || shot.status === 'running'
  // Walk even selected parents, so a cycle of selected shots cannot bypass dependency validation.
  const renderable = (shot: ShotFact, seen: Set<string>): boolean => {
    if (seen.has(shot.id)) return false
    if (picked.has(shot.id)) return true
    const previous = shot.continues ? byId.get(shot.continues.shot) : undefined
    if (shot.continues && (!previous || previous.stale)) return false
    if (previous && (requested.has(previous.id) || !hasVideo(previous))) {
      if (!previous.target || previous.index >= shot.index || !renderable(previous, new Set([...seen, shot.id]))) return false
    }
    picked.set(shot.id, shot)
    if (!requested.has(shot.id)) brought.push(shot)
    return true
  }
  for (const shot of [...chosen].sort((a, b) => a.index - b.index)) {
    if (!renderable(shot, new Set())) {
      const parent = shot.continues!.shot
      blocked.push({ shot, on: byId.get(parent) ?? { id: parent, index: 0, title: parent, status: 'not_compiled' } })
    }
  }
  const render = [...picked.values()].sort((a, b) => a.index - b.index)
  const rendering = new Set(render.map(shot => shot.id))
  const waiting = render.flatMap(shot => {
    const previous = shot.continues ? byId.get(shot.continues.shot) : undefined
    return previous && (rendering.has(previous.id) || previous.status === 'running') ? [{ shot, on: previous }] : []
  })
  return { render, brought, blocked, waiting }
}
export const planNote = (plan: ReturnType<typeof continuationPlan>) => [
  plan.brought.length ? ` Rendered along with the shots that continue them, having no video: ${shotList(plan.brought)}.` : '',
  plan.waiting.length ? ` Each of these starts once the shot it continues has finished rendering and reads that shot's new last frame as image 1 (its earlier version's if the new render fails): ${plan.waiting.map(({ shot, on }) => `#${shot.index} ${shot.id} (after #${on.index})`).join(', ')}.` : '',
  plan.blocked.length ? ` Not rendered, the shot they continue has no video and cannot be rendered: ${plan.blocked.map(({ shot, on }) => `#${shot.index} ${shot.id} (continues #${on.index} ${on.id}, ${on.status.replace('_', ' ')})`).join(', ')}.` : '',
].join('')
