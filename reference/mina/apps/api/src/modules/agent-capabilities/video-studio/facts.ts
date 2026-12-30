import { agentContinuityFacts, continuityOffFact, firstFrameContinuationFact, noImageInputFact } from '@mina/contracts/modules/series/shot-continuity-facts'
import type { PackFacts } from '../../agent-kernel/public/capability'
import { digest } from '../../agent-kernel/public/execution-identity'
import type { ReferenceFact, ShotFact, WorkspaceOverview } from './ports'
import { describeImagePlan } from './image-plan'
import { referenceSummary } from './tools/reference'

/**
 * The video-studio pack's reading of its workspace for the model: an overview, the catalogue of
 * identifiers a tool argument may use, and what is out of date. Facts only; the standards for
 * acting on them are in the domain note.
 */
export const ARTIFACT_KINDS = ['reference', 'script', 'style', 'assets', 'storyboard', 'shots', 'edit', 'final'] as const

const staleText: Record<NonNullable<ShotFact['staleReasons']>[number], string> = {
  shot_changed: 'its storyboard text changed',
  reference_changed: 'an image it references changed',
  style_changed: 'the style changed',
  reference_video_changed: 'what it follows in the reference video changed',
  continuity_changed: 'which shot it continues (or shot continuity) changed',
  continuation_unlinked: 'it was compiled to read the last frame of the shot it continues as image 1 but does not read that frame, so every image number in its prompt is one off; it reads it once the shot it continues has a video node, or when compiled again',
}

const unreadText: Record<NonNullable<ShotFact['continuationUnread']>['reason'], string> = {
  no_shot_id: 'it names no [sh_xxxx]',
  itself: 'it names this shot itself',
  missing: 'no shot of the storyboard has that id',
  later: 'that shot comes after this one, so it has no last frame yet when this one renders',
}

/** An outdated bound image, as a fact: it is still bound; what changed since it was made is said in full. */
const outdatedText = (outdated: WorkspaceOverview['assets'][number]['states'][number]['outdated']): string => {
  if (!outdated) return ''
  const parts = outdated.reasons.map(reason => reason === 'style' && outdated.madeUnderStyle !== undefined
    ? `style (made under ${typeof outdated.madeUnderStyle === 'number' ? `v${outdated.madeUnderStyle}` : 'an earlier version'})` : reason)
  const description = outdated.madeFrom !== undefined ? `; made from "${outdated.madeFrom}", the state now reads "${outdated.now ?? ''}"` : ''
  return `, bound image made before its ${parts.join(' and ')} changed (still bound${description})`
}

const referenceLines = (reference: ReferenceFact): string[] => {
  const lines = [`reference video: ${referenceSummary(reference)}`]
  if (reference.status === 'analyzing' && reference.progress) lines.push(`  analysing: ${reference.progress.stage} ${reference.progress.done}/${reference.progress.total}`)
  if (reference.status === 'failed') lines.push(`  the analysis failed: ${reference.error ?? 'no reason recorded'}`)
  if (reference.cast.length) lines.push(`  reference cast: ${reference.cast.slice(0, 30).map(cast => `${cast.id} ${cast.type} "${cast.name}"${cast.states?.length ? ` (looks: ${cast.states.join(', ')})` : ''} ${cast.use}${cast.asset ? ` → ${cast.asset}` : ''}`).join('; ')}`)
  if (reference.limitations?.length) lines.push(`  not observed: ${reference.limitations.slice(0, 4).join('; ')}`)
  lines.push(`  reference clips to the video model: ${reference.allowMediaReference ? 'allowed by the person' : 'not allowed (the person decides)'}`)
  return lines
}

const tailReason: Record<string, string> = { fade_dark: 'fade to black', flash_bright: 'flash to white', flat: 'blank picture', blur: 'blur' }

const shotLine = (shot: ShotFact): string => {
  const state = shot.status === 'failed' ? `failed${shot.error ? `: ${shot.error.slice(0, 160)}` : ''}` : shot.status.replace('_', ' ')
  const stale = shot.stale ? ` (out of date: ${(shot.staleReasons ?? []).map(reason => staleText[reason]).join(', ') || 'its inputs changed'} since it was compiled)` : ''
  const earlier = shot.renderedFromEarlierInputs ? ' [its video was rendered from an earlier prompt or references]' : ''
  // What the compile bound, said only where it is not simply a current image: a ref with no image, or an image older than its state.
  const notable = (shot.bound ?? []).filter(entry => entry.media === 'none' || entry.missing || entry.outdated?.length)
  const bound = notable.length ? ` [bound: ${notable.map(entry => `${entry.ref} ${entry.media === 'none' ? 'no image (words only)'
    : entry.missing ? `${entry.media} (no longer in the assets)` : `${entry.image ?? entry.media} made before its ${entry.outdated!.join(' and ')} changed`}`).join('; ')}]` : ''
  const continues = shot.continues ? ` [continues ${shot.continues.shot} from its last frame${shot.continues.basis ? `; basis: ${shot.continues.basis}` : ''}${shot.continues.between
    ? `; ${shot.continues.between} unit${shot.continues.between === 1 ? '' : 's'} stand between them: after ${shot.continues.between === 1 ? 'it plays' : 'they play'}, this one takes up from that shot's last frame` : ''}]`
    : shot.continuationUnread ? ` [its storyboard line "continues: ${shot.continuationUnread.written}" is read as a cut: ${unreadText[shot.continuationUnread.reason]}]` : ''
  const fromEarlier = shot.continuedFromEarlierVersion ? ' [its video started from an earlier version of the shot it continues]'
    : shot.renderedWithoutContinuation ? ' [its video was rendered before it continued that shot: it does not open on that shot\'s last frame]' : ''
  const waiting = shot.waitingFor ? ` [waits for ${shot.waitingFor} to finish rendering, then reads its new last frame as image 1]` : shot.phase ? ` [video task: ${shot.phase}]` : ''
  // Where the frame a continuation would open on sits, when it is not the literal last one (docs/design/agent-plaza/37 §9).
  const tail = shot.tail && (shot.tail.offsetSeconds > 0 || shot.tail.endsFlat)
    ? ` [last frame for a continuation: ${shot.tail.endsFlat ? `the final second is all ${tailReason[shot.tail.endsFlat] ?? shot.tail.endsFlat}, so the literal last frame`
      : `${shot.tail.offsetSeconds.toFixed(2)}s before the end, past the ${(shot.tail.skipped ?? []).map(reason => tailReason[reason] ?? reason).join(' and ')} after it`}]` : ''
  const takes = shot.takes?.count ? ` takes: ${shot.takes.count}${shot.takes.watched < shot.takes.count ? ` (${shot.takes.count - shot.takes.watched} not watched)` : ' (all watched)'}` : ''
  return `  #${shot.index} ${shot.id}${shot.title ? ` "${shot.title.slice(0, 60)}"` : ''}${shot.seconds ? ` ${shot.seconds}s` : ''} — ${state}${waiting}${stale}${continues}${bound}${earlier}${fromEarlier}${tail}${takes}${shot.promptEdited ? ' [prompt edited by the person]' : ''}${shot.unreferenced ? ' [no asset refs]' : ''}`
}

interface Fingerprint {
  visual?: string
  imagePlan?: string
  script?: number; storyboard?: number; style?: number; target?: number
  reference?: string
  assets: Record<string, number>
  /** States whose bound image predates a later change, with what changed. */
  outdated?: Record<string, string>
  /** Rendered images per state waiting for the person to adopt them. */
  candidates?: Record<string, number>
  shots: Record<string, string>
  editing?: 'simple' | 'advanced'
  viewing?: 'quality' | 'economy'
  review?: { used: number; limit: number; finalChecks: number; stopped: boolean }
  edit?: { version: number; state: string; hash: string; clips: number; durationMs: number; missing: string[]; unusedNewTakes: number; identicalTo?: number; recentChanges?: number }
  final?: { id: string; status: string; sourceEdit?: string; staleReasons?: string[]; viewed?: boolean }
  realPerson?: boolean
  continuity?: boolean
}

/** What the session's viewing setting means for the models that look at videos. */
const viewingLine = (viewing: 'quality' | 'economy' | undefined) => viewing === 'quality'
  ? 'quality (analysis, watching and review send every still at the source resolution, one image each; more input tokens)'
  : 'economy (stills share images at a size where faces and movement stay readable; fewer tokens)'

const fingerprintOf = (overview: WorkspaceOverview): Fingerprint => ({
  ...(overview.imagePlan ? { imagePlan: `${overview.imagePlan.planId} ${overview.imagePlan.ready}/${overview.imagePlan.total}` } : {}),
  ...(overview.targetSeconds ? { target: overview.targetSeconds } : {}),
  ...(overview.script ? { script: overview.script.version } : {}),
  ...(overview.storyboard ? { storyboard: overview.storyboard.version } : {}),
  ...(overview.style ? { style: overview.style.version } : {}),
  ...(overview.reference ? { reference: `${overview.reference.id}:${overview.reference.status}:v${overview.reference.version}:${overview.reference.focus.join(',')}:${overview.reference.cast.map(cast => `${cast.id}=${cast.use}${cast.asset ? `>${cast.asset}` : ''}`).join(',')}:${overview.reference.allowMediaReference ? 'clips' : ''}` } : {}),
  assets: Object.fromEntries(overview.assets.flatMap(asset => asset.states.map(state => [state.ref, state.images] as const))),
  outdated: Object.fromEntries(overview.assets.flatMap(asset => asset.states.flatMap(state => state.outdated ? [[state.ref, state.outdated.reasons.join('+')] as const] : []))),
  candidates: Object.fromEntries(overview.assets.flatMap(asset => asset.states.flatMap(state => state.candidates ? [[state.ref, state.candidates] as const] : []))),
  shots: Object.fromEntries(overview.shots.map(shot => [shot.id, `${shot.status}${shot.stale ? ':stale' : ''}${shot.promptEdited ? ':prompt-edited' : ''}${shot.rejection ? `:${shot.rejection}` : ''}${shot.renderedFromEarlierInputs ? ':earlier-inputs' : ''}${shot.continues ? `:continues-${shot.continues.shot}` : ''}${shot.continuationUnread ? `:unread-${shot.continuationUnread.reason}` : ''}${shot.continuedFromEarlierVersion ? ':earlier-continued' : ''}${shot.renderedWithoutContinuation ? ':not-continued' : ''}${shot.waitingFor ? `:waits-${shot.waitingFor}` : ''}${shot.takes ? `:takes-${shot.takes.count}` : ''}`])),
  ...(overview.editing ? { editing: overview.editing } : {}),
  ...(overview.viewing ? { viewing: overview.viewing } : {}),
  ...(overview.review ? { review: overview.review } : {}),
  ...(overview.edit ? { edit: overview.edit } : {}),
  ...(overview.realPerson ? { realPerson: overview.realPerson.on } : {}),
  ...(overview.continuity !== undefined ? { continuity: overview.continuity } : {}),
  ...(overview.finalCut ? { final: {
    id: overview.finalCut.id,
    status: overview.finalCut.status,
    ...(overview.finalCut.sourceEdit ? { sourceEdit: `${overview.finalCut.sourceEdit.version}:${overview.finalCut.sourceEdit.hash}` } : {}),
    ...(overview.finalCut.staleReasons?.length ? { staleReasons: overview.finalCut.staleReasons } : {}),
    ...(overview.finalCut.viewed !== undefined ? { viewed: overview.finalCut.viewed } : {}),
  } } : {}),
})

const describeChange = (before: Fingerprint, after: Fingerprint): string | undefined => {
  const lines: string[] = []
  const version = (label: string, from?: number, to?: number) => {
    if (from === to) return
    lines.push(to === undefined ? `- ${label} was removed` : from === undefined ? `- ${label} now exists (v${to})` : `- ${label} v${from} → v${to}`)
  }
  if (before.imagePlan !== after.imagePlan) lines.push(`- Image plan ${after.imagePlan ?? 'removed'}`)
  if (before.visual !== after.visual) lines.push('- Visual inputs or their recorded decisions changed.')
  version('script', before.script, after.script)
  version('storyboard', before.storyboard, after.storyboard)
  version('style', before.style, after.style)
  if (before.editing !== after.editing) lines.push(`- editing mode: ${after.editing ?? 'simple'}`)
  if (before.viewing !== after.viewing) lines.push(`- viewing detail: ${viewingLine(after.viewing)}`)
  if (before.review?.used !== after.review?.used || before.review?.limit !== after.review?.limit || before.review?.finalChecks !== after.review?.finalChecks || before.review?.stopped !== after.review?.stopped) {
    const review = after.review
    lines.push(`- review rounds: ${review ? `${review.used}/${review.limit}${review.stopped ? ' (stopped)' : ''}; final checks ${review.finalChecks}` : 'none'}`)
  }
  if (before.edit?.version !== after.edit?.version || before.edit?.hash !== after.edit?.hash) {
    lines.push(`- edit: ${after.edit ? `v${after.edit.version} (${after.edit.state}, ${after.edit.clips} clips)` : 'none'}`)
  }
  if (before.edit?.identicalTo !== after.edit?.identicalTo && after.edit?.identicalTo !== undefined) lines.push(`- edit is identical to v${after.edit.identicalTo}`)
  if (before.edit?.recentChanges !== after.edit?.recentChanges && after.edit?.recentChanges !== undefined) lines.push(`- edit recent changes: ${after.edit.recentChanges}`)
  if (before.reference !== after.reference) lines.push(`- reference: ${after.reference ?? 'removed'}`)
  const assetKeys = new Set([...Object.keys(before.assets), ...Object.keys(after.assets)])
  const assetChanges = [...assetKeys].filter(key => before.assets[key] !== after.assets[key])
  if (assetChanges.length) lines.push(`- asset states changed: ${assetChanges.slice(0, 12).map(key =>
    after.assets[key] === undefined ? `${key} removed` : before.assets[key] === undefined ? `${key} added` : `${key} ${before.assets[key]}→${after.assets[key]} images`).join(', ')}`)
  const newlyOutdated = Object.entries(after.outdated ?? {}).filter(([key, reasons]) => before.outdated?.[key] !== reasons)
  if (newlyOutdated.length) lines.push(`- images now older than their state (still bound): ${newlyOutdated.map(([key, reasons]) => `${key} (${reasons.replace(/\+/g, ' and ')} changed)`).join(', ')}`)
  const caughtUp = Object.keys(before.outdated ?? {}).filter(key => after.outdated?.[key] === undefined && after.assets[key] !== undefined)
  if (caughtUp.length) lines.push(`- images current again: ${caughtUp.join(', ')}`)
    const waiting = Object.entries(after.candidates ?? {}).filter(([key, count]) => count > (before.candidates?.[key] ?? 0))
  if (waiting.length) lines.push(`- images waiting for the person to adopt: ${waiting.map(([key, count]) => `${key} ${count}`).join(', ')}`)
  const shotKeys = new Set([...Object.keys(before.shots), ...Object.keys(after.shots)])
  const shotChanges = [...shotKeys].filter(key => before.shots[key] !== after.shots[key])
  if (shotChanges.length) lines.push(`- shots changed: ${shotChanges.slice(0, 16).map(key =>
    after.shots[key] === undefined ? `${key} removed` : `${key} ${before.shots[key] ?? 'new'}→${after.shots[key]}`).join(', ')}`)
  if (before.final?.sourceEdit !== after.final?.sourceEdit && after.final?.sourceEdit) lines.push(`- final cut source edit: ${after.final.sourceEdit}`)
  if (before.final?.staleReasons?.join('|') !== after.final?.staleReasons?.join('|')) lines.push(`- final cut is ${after.final?.staleReasons?.length ? `out of date (${after.final.staleReasons.join(', ')})` : after.final ? 'current' : 'none'}`)
  if (before.final?.id !== after.final?.id || before.final?.status !== after.final?.status) lines.push(`- final cut: ${after.final ? `${after.final.id}:${after.final.status}` : 'none'}`)
  if (before.final?.viewed !== after.final?.viewed && after.final?.viewed !== undefined) lines.push(`- final cut viewed: ${after.final.viewed ? 'yes' : 'no'}`)
  if (before.realPerson !== after.realPerson && after.realPerson !== undefined) lines.push(`- real-person mode is ${after.realPerson ? 'on' : 'off'} now`)
  if (before.continuity !== after.continuity && after.continuity !== undefined) lines.push(`- shot continuity is ${after.continuity ? 'on' : 'off'} now`)
  return lines.length ? lines.join('\n') : undefined
}

export const renderProductionFacts = (overview: WorkspaceOverview | undefined, visual = ''): PackFacts => {
  if (!overview) return {
    text: 'workspace: not created yet (it is created by the first tool that writes).',
    fingerprint: '', describeChange: () => undefined,
    artifacts: ARTIFACT_KINDS.map(kind => ({ kind, exists: false })),
  }
  const { script, storyboard, style, assets, shots, finalCut, targetSeconds, video, image } = overview
  const lines: string[] = []
  lines.push(targetSeconds ? `target length: ${targetSeconds}s` : 'target length: not set')
  if (video) lines.push(`video model: ${video.model}; ${video.minSeconds !== undefined && video.maxSeconds !== undefined ? `one shot runs ${video.minSeconds}–${video.maxSeconds}s; ` : ''}a shot without a length runs ${video.defaultSeconds}s${video.aspect ? `; frame ${video.aspect}` : ''}`)
  if (video?.unavailable) lines.push(`  no connection can run ${video.model} (${video.unavailable}): shot videos cannot be rendered until the person adds one or picks another video model`)
  if (image?.unavailable) lines.push(`image model: ${image.model}; no connection can run it (${image.unavailable}): reference images cannot be rendered until the person adds one or picks another image model`)
  if (overview.reference) lines.push(...referenceLines(overview.reference))
  lines.push(`editing mode: ${overview.editing ?? 'simple'}${overview.editing === 'advanced' ? ' (the edit table is the source of the final cut)' : ' (the final cut follows current storyboard shot versions)'}`)
  lines.push(`viewing detail: ${viewingLine(overview.viewing)}`)
  if (overview.review) lines.push(`review rounds: ${overview.review.used}/${overview.review.limit}; final checks: ${overview.review.finalChecks}${overview.review.stopped ? '; review stopped' : ''}`)
  lines.push(script ? `script: v${script.version}${script.by ? ` by the ${script.by}` : ''}, ${script.characters} characters` : 'script: none')
  lines.push(style ? `style: set (v${style.version})${style.summary ? `: ${style.summary.slice(0, 160)}` : ''}${style.staleShots ? `; ${style.staleShots} compiled shot${style.staleShots === 1 ? ' was' : 's were'} made for an earlier version` : ''}` : 'style: not set')
  if (overview.imagePlan && (overview.imagePlan.remaining !== 0 || overview.imagePlan.issues.length)) lines.push(describeImagePlan(overview.imagePlan))
  if (visual) lines.push(visual)
  if (assets.length) {
    lines.push(`assets (${assets.length}):`)
    for (const asset of assets.slice(0, 60)) lines.push(`  ${asset.ref} ${asset.type} "${asset.name}" — ${asset.states.map(state =>
      `${state.ref} "${state.title}" ${state.images ? `${state.images} image${state.images === 1 ? '' : 's'}` : 'no image'}${state.supplied ? ', main image is the person\'s own' : state.chosen ? ', main image chosen by the person' : ''}${state.candidates ? `, ${state.candidates} rendered image${state.candidates === 1 ? '' : 's'} waiting for the person to adopt` : ''}${outdatedText(state.outdated)}`).join('; ') || 'no states'}`)
    if (assets.length > 60) lines.push(`  … ${assets.length - 60} more (read_workspace section "assets")`)
  } else lines.push('assets: none')
  if (storyboard) {
    const total = shots.reduce((sum, shot) => sum + (shot.seconds ?? 0), 0)
    const stale = script && script.updatedAt > storyboard.updatedAt ? '; the script changed after this storyboard was written' : ''
    // A length the model does not offer is moved to the nearest one it does when the shot is compiled, which changes the total.
    const outside = video?.minSeconds !== undefined && video.maxSeconds !== undefined
      ? shots.filter(shot => shot.seconds !== undefined && (shot.seconds < video.minSeconds! || shot.seconds > video.maxSeconds!)) : []
    lines.push(`storyboard: v${storyboard.version}${storyboard.by ? ` by the ${storyboard.by}` : ''}, ${shots.length} shots${total ? `, ${total}s in total` : ''}${stale}${outside.length ? `; outside the model's range: ${outside.map(shot => `#${shot.index} (${shot.seconds}s)`).join(', ')}` : ''}`)
    // How it is divided and how it meets the target: facts the agent reads against its standards, not limits.
    const division: string[] = []
    if (storyboard.singleComposition && shots.length) division.push(`${storyboard.singleComposition} of ${shots.length} shots hold a single composition${total ? `, ${Math.round(total / shots.length)}s per shot on average` : ''}`)
    if (targetSeconds && total && total !== targetSeconds) division.push(`${Math.abs(total - targetSeconds)}s ${total > targetSeconds ? 'longer' : 'shorter'} than the target`)
    if (division.length) lines.push(`  ${division.join('; ')}`)
    const unreferenced = shots.filter(shot => shot.unreferenced)
    if (unreferenced.length) lines.push(`  shots whose text names no asset ref: ${unreferenced.length} of ${shots.length} (they compile by what the text describes)`)
    if (storyboard.assetsChangedAfter?.length) lines.push(`  assets added or changed after the storyboard was written: ${storyboard.assetsChangedAfter.join(', ')} (compiling chooses them by description; this alone needs no storyboard rewrite)`)
    if (storyboard.imagelessRefs?.length) lines.push(`  refs the storyboard names that have no reference image yet: ${storyboard.imagelessRefs.join(', ')}`)
    if (storyboard.problems) lines.push(`  ${storyboard.problems} part${storyboard.problems === 1 ? '' : 's'} of the storyboard could not be read; the readable shots are unaffected`)
    for (const shot of shots.slice(0, 80)) lines.push(shotLine(shot))
    if (shots.length > 80) lines.push(`  … ${shots.length - 80} more (read_workspace section "shots")`)
  } else lines.push('storyboard: none')
  if (overview.edit) {
    const edit = overview.edit
    lines.push(`edit: v${edit.version}, ${edit.state}, by ${edit.by}, ${edit.clips} clips, ${edit.durationMs}ms, hash ${edit.hash}`)
    if (edit.unusedNewTakes) lines.push(`  shots whose current take is not in the edit: ${edit.unusedNewTakes} (watch those takes before deciding whether the edit uses them)`)
    if (edit.missing.length) lines.push(`  edit materials missing or deleted: ${edit.missing.join(', ')}`)
    if (edit.identicalTo !== undefined) lines.push(`  identical to edit v${edit.identicalTo}`)
    if (edit.recentChanges !== undefined) lines.push(`  changes since the previous edit version: ${edit.recentChanges}`)
  } else if (overview.editing === 'advanced') lines.push('edit: none')
  if (finalCut) {
    lines.push(`final cut: ${finalCut.status}, ${finalCut.clips} clips (${finalCut.id})${finalCut.sourceEdit ? `, from edit v${finalCut.sourceEdit.version} (${finalCut.sourceEdit.hash})` : ''}${finalCut.viewed !== undefined ? `, ${finalCut.viewed ? 'viewed' : 'not viewed'}` : ''}`)
    if (finalCut.staleReasons?.length) lines.push(`  final cut is out of date: ${finalCut.staleReasons.join(', ')}`)
  } else lines.push('final cut: none')
  const compiled = shots.filter(shot => shot.status !== 'not_compiled')
  const done = shots.filter(shot => shot.status === 'succeeded').length
  const failed = shots.some(shot => shot.status === 'failed')
  const staleShots = shots.filter(shot => shot.stale)
  if (staleShots.length) lines.push(`out-of-date compiled shots: ${staleShots.length} (${staleShots.slice(0, 20).map(shot => `#${shot.index} ${shot.id}`).join(', ')}); compile_shots with scope "stale" brings them up to date, rendering them as they are uses what they were compiled from`)
  if (overview.realPerson) lines.push(`real-person mode: ${overview.realPerson.on ? 'on' : 'off'}${overview.realPerson.on ? '' : overview.realPerson.available ? ' (the person can switch it on)' : ' (no video connection can register media for it now)'}`)
  if (overview.continuity === false) lines.push(continuityOffFact)
  else if (overview.continuity) {
    const continuing = shots.filter(shot => shot.continues)
    const seams = Math.max(0, shots.length - 1)
    const across = continuing.filter(shot => shot.continues?.between)
    lines.push(`shot continuity: on (the person can switch it off); ${seams} seam${seams === 1 ? '' : 's'} between units, ${continuing.length - across.length} of them continued from the previous unit's last frame, the rest are cuts${across.length ? `; ${across.length} unit${across.length === 1 ? ' continues' : 's continue'} a unit further back (${across.map(shot => `#${shot.index} ${shot.id}`).join(', ')})` : ''}`)
    if (overview.video?.takesImages === false) lines.push(`  ${noImageInputFact('en')}`)
    else if (overview.video?.firstFrameOnly) lines.push(`  ${firstFrameContinuationFact('en')}`)
    if (continuing.length) lines.push(...agentContinuityFacts('en').map(line => `  ${line}`))
  }
  const supplied = overview.assets.flatMap(asset => asset.states.filter(state => state.supplied).map(state => state.ref))
  if (supplied.length && overview.realPerson && !overview.realPerson.on) lines.push(`person photos the person supplied as references: ${supplied.slice(0, 12).join(', ')}; with real-person mode off the video provider may refuse shots that use them`)
  const refused = shots.filter(shot => shot.rejection === 'real_person')
  if (refused.length) lines.push(`shots the provider refused for a real person's face: ${refused.slice(0, 20).map(shot => `#${shot.index} ${shot.id}`).join(', ')}; ${overview.realPerson?.on ? 'real-person mode is on now, so they can be rendered again' : 'they need real-person mode, which only the person switches on'}`)
  const tailRefused = shots.filter(shot => shot.rejection === 'continued_tail')
  if (tailRefused.length) lines.push(`continuations whose opening frame (the last frame of the shot they continue) did not pass media registration: ${tailRefused.slice(0, 20).map(shot => `#${shot.index} ${shot.id} (continues ${shot.continues?.shot ?? '?'})`).join(', ')}; rendering the continued shot again gives it another last frame, and a storyboard line without the continuation makes the seam a cut`)
  const edited = shots.filter(shot => shot.promptEdited)
  if (edited.length) lines.push(`shots whose video prompt the person edited by hand: ${edited.slice(0, 20).map(shot => `#${shot.index} ${shot.id}`).join(', ')}; compile_shots keeps their prompt unless told to replace it (replaceEdited), and rewriting their storyboard shot recompiles them`)
  const print = fingerprintOf(overview)
  if (visual) print.visual = digest(visual)
  return {
    text: lines.join('\n'),
    fingerprint: JSON.stringify(print),
    describeChange: previous => {
      try { return describeChange(JSON.parse(previous) as Fingerprint, print) } catch { return undefined }
    },
    artifacts: [
      { kind: 'reference', exists: Boolean(overview.reference), ...(overview.reference?.shotCount ? { count: String(overview.reference.shotCount) } : {}),
        attention: overview.reference?.status === 'failed' || Boolean(overview.reference?.unread) },
      { kind: 'script', exists: Boolean(script) },
      { kind: 'style', exists: Boolean(style) },
      { kind: 'assets', exists: assets.length > 0, ...(assets.length ? { count: String(assets.length) } : {}) },
      { kind: 'storyboard', exists: Boolean(storyboard), ...(storyboard ? { count: String(shots.length) } : {}) },
      { kind: 'shots', exists: compiled.length > 0, ...(compiled.length ? { count: `${done}/${shots.length}` } : {}), attention: failed },
      { kind: 'edit', exists: Boolean(overview.edit), ...(overview.edit ? { count: String(overview.edit.clips) } : {}), attention: Boolean(overview.edit?.missing.length) },
      { kind: 'final', exists: finalCut?.status === 'succeeded', attention: finalCut?.status === 'failed' },
    ],
  }
}
