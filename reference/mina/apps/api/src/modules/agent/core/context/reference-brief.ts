import { referenceSetupLabeller, referenceShotLines, referenceSpaceLines, referenceSpacesOf, referenceWorldLine, renderReferenceBrief } from '@mina/contracts/modules/reference-video'
import type { MinaLocale } from '@mina/i18n'

import type { ReferenceRecord } from '../../../reference-video/reference.repository'

/**
 * The reference as every chain reads it: all of its layers, with the layers the person chose
 * (`focus`) named as the ones the new video follows (docs/design/agent-plaza/30 §A3). A choice says
 * what matters; it never hides a fact a chain might need to judge by.
 */
export const referenceBriefFor = (reference: ReferenceRecord, locale: MinaLocale): string =>
  renderReferenceBrief(reference, locale)

const layerWords = (layers: readonly string[], zh: boolean) => layers.map(layer => zh
  ? ({ style: '风格', camera: '运镜', narrative: '叙事', structure: '结构与节奏', cast: '出场' } as Record<string, string>)[layer] ?? layer
  : layer).join(zh ? '、' : ', ')

/**
 * Which of the followed layers a step carries and which later steps carry the rest
 * (docs/design/agent-plaza/34 §5.2): a fact about the pipeline, set beside the full brief, which
 * stays whole. Empty when the step carries every layer the person chose.
 */
export const referenceStepLayersText = (reference: ReferenceRecord, carries: readonly string[], locale: MinaLocale): string => {
  const zh = locale === 'zh-Hans'
  const elsewhere = reference.focus.filter(layer => !carries.includes(layer))
  const own = reference.focus.filter(layer => carries.includes(layer))
  const owner = (layer: string) => layer === 'camera' ? (zh ? '分镜' : 'the storyboard') : layer === 'style' ? (zh ? '画面风格设定' : 'the style') : (zh ? '后续步骤' : 'later steps')
  const rest = elsewhere.map(layer => `${layerWords([layer], zh)}${zh ? '由' : ' by '}${owner(layer)}`).join(zh ? '，' : ', ')
  const layers = reference.focus.length && elsewhere.length ? zh
    ? `这一步写的是文案${own.length ? `，承接参考片的${layerWords(own, zh)}` : ''}。人选择跟随的其余层由读同一份拆解的步骤跟随：${rest}。写进文案的机位、景别与时间点，会被分镜当作已经定好的构图。`
    : `This step writes the script${own.length ? `, carrying the reference's ${layerWords(own, zh)}` : ''}. The other layers the person chose are followed by steps that read the same breakdown: ${rest}. Camera positions, framings and timings written into the script are taken by the storyboard as compositions already decided.`
    : ''
  // The staging prints camera setups beside where people are: whose each part is (34 §5).
  const staging = reference.breakdown?.staging?.length && !carries.includes('camera') ? zh
    ? '空间与调度里的机位（P1A 这类）和每个机位看到的画面归分镜；每个空间里谁在哪、彼此多远、面对谁、看向谁，文案与分镜共用。'
    : 'The camera setups in the space and staging (P1A and the like) and what each sees belong to the storyboard; where each person is in a space, how far apart, whom they face and look at, the script and the storyboard share.'
    : ''
  return [layers, staging].filter(Boolean).join(zh ? '' : ' ')
}

/**
 * What one storyboard shot takes from the reference when it is compiled: everything observed in
 * the reference shots it names, and the clip it may bind. The `参考镜头` line itself is a pointer
 * for this step, not content of the video prompt.
 */
export const referenceShotText = (reference: ReferenceRecord, shots: readonly number[], locale: MinaLocale, clipRef?: string): string => {
  const zh = locale === 'zh-Hans'
  const pointer = zh
    ? '分镜正文里的「参考镜头: R…」一行只说明本镜复刻参考片的哪些镜头，不写进视频提示词。'
    : 'The "Reference shots: R…" line of the storyboard text only names the reference shots this shot follows; it is not written into the video prompt.'
  if (!shots.length) return ''
  if (!reference.breakdown) return pointer
  const followed = reference.breakdown.shots.filter(shot => shots.includes(shot.index))
  const castName = (id: string) => reference.breakdown?.cast.find(cast => cast.id === id)?.name ?? id
  const chosen = reference.focus
  return [
    zh ? '## 本镜对应的参考镜头' : '## Reference shots this shot follows',
    pointer,
    chosen.length
      ? zh ? `人选择让新片跟随参考片的：${layerWords(chosen, zh)}。下列是这些参考镜头里观察到的全部事实；本镜分镜已写的内容与人物以分镜为准。`
        : `The person chose for the new video to follow the reference's ${layerWords(chosen, zh)}. Below is everything observed in these reference shots; what this shot's storyboard states about content and people stands.`
      : zh ? '人还没有选择跟随参考片的哪些层；下列是这些参考镜头里观察到的事实，供理解。' : 'The person has not chosen which layers to follow; below is what was observed in these reference shots, for understanding.',
    ...followed.map(shot => referenceShotLines(shot, zh, castName, referenceSetupLabeller(reference.breakdown!))),
    // The space these shots are slices of, whole: where everyone is, which setup sees which face (docs/design/agent-plaza/34 §5.5).
    ...(() => {
      const spaces = referenceSpacesOf(reference.breakdown, shots)
      return spaces.length ? [zh ? '### 这些参考镜头所在的空间与调度' : '### The space and staging these reference shots are slices of', ...spaces.map(space => referenceSpaceLines(space, zh))] : []
    })(),
    referenceWorldLine(reference.breakdown.world, zh),
    clipRef ? (zh
      ? `参考视频 @${clipRef} 是参考片中这些镜头的原片段，只用来复刻运镜与节奏；在提示词中引用一次，并说明它只提供运镜，其中的人物、场景与文字不进入画面。`
      : `Reference video @${clipRef} is the reference's own clip of these shots, for its camera and rhythm only; bind it once in the prompt and state that it supplies only the camera movement, never its people, places or text.`) : '',
  ].filter(Boolean).join('\n')
}

/**
 * What the reference shows of one asset (docs/design/agent-plaza/34 §5.7): the cast entries it stands
 * for (by the person's cast decisions, else by name) or, when none is tied to it, every entry of its
 * kind, and the world the reference shows. For the image prompt writer, as evidence with its source.
 */
type AssetLike = { refKey: string; name: string; aliases?: readonly string[]; assetType: string; variants: ReadonlyArray<{ refKey: string }> }

/** The reference cast entries an asset stands for: by the person's cast decisions, else by name. */
const tiedCast = (reference: ReferenceRecord, asset: AssetLike) => {
  const refs = new Set([asset.refKey, ...asset.variants.map(variant => variant.refKey)])
  const names = new Set([asset.name, ...(asset.aliases ?? [])].map(name => name.trim().toLowerCase()))
  const uses = new Map(reference.castMapping.map(use => [use.castId, use]))
  return (reference.breakdown?.cast ?? []).filter(cast => {
    const use = uses.get(cast.id)
    return (use?.asset && refs.has(use.asset.replace(/^@/, ''))) || names.has(cast.name.trim().toLowerCase())
  })
}

/** Most reference stills offered for one asset image. */
export const MAX_REFERENCE_FRAMES = 4

/**
 * Reference shots whose picture shows what an asset state looks like in the original
 * (docs/design/agent-plaza/34 §5.3), for the image prompt writer to take as input images or not: the
 * shots of the cast entry the asset stands for, kept as the reference has it (a replaced or dropped
 * subject's picture shows someone else). A state named like one of the entry's looks takes that look's
 * shots. A place gives one shot per camera setup, so each face of the space is on offer.
 */
export const referenceFramesWanted = (reference: ReferenceRecord | undefined, asset: AssetLike, variant: { title: string }, locale: MinaLocale): Array<{ shot: number; label: string }> => {
  const breakdown = reference?.breakdown
  if (!reference || !breakdown) return []
  const zh = locale === 'zh-Hans'
  const uses = new Map(reference.castMapping.map(use => [use.castId, use]))
  const sameKind = breakdown.cast.filter(cast => cast.type === asset.assetType)
  const tied = tiedCast(reference, asset)
  const entries = (tied.length ? tied : sameKind.length === 1 ? sameKind : []).filter(cast => !['replace', 'drop'].includes(uses.get(cast.id)?.use ?? ''))
  const filmed = new Map(breakdown.shots.filter(shot => shot.layer !== 'graphic').map(shot => [shot.index, shot]))
  const title = variant.title.trim().toLowerCase()
  const candidates = [...new Set(entries.flatMap(cast => {
    const look = cast.states.find(state => state.label.trim().toLowerCase() === title || (title && state.label.trim().toLowerCase().includes(title)))
    return look?.shots.length ? look.shots : cast.shots
  }))].filter(index => filmed.has(index)).sort((a, b) => a - b)
  if (!candidates.length) return []
  const setupLabel = referenceSetupLabeller(breakdown)
  const sees = new Map(breakdown.staging.flatMap(space => space.setups.map(setup => [setup.id, setup.sees] as const)))
  const label = (index: number) => {
    const setup = filmed.get(index)?.setup
    return `R${index}${setup ? ` · ${zh ? '机位' : 'setup'} ${setupLabel(setup)}${sees.get(setup) ? `（${zh ? '看到的一面' : 'sees'}：${sees.get(setup)}）` : ''}` : ''}`
  }
  let picked: number[]
  if (asset.assetType === 'scene') {
    const bySetup = new Map<string, number>()
    for (const index of candidates) { const key = filmed.get(index)?.setup ?? `R${index}`; if (!bySetup.has(key)) bySetup.set(key, index) }
    picked = [...bySetup.values()]
  } else picked = candidates
  if (picked.length > MAX_REFERENCE_FRAMES) picked = Array.from({ length: MAX_REFERENCE_FRAMES }, (_, order) => picked[Math.round(order * (picked.length - 1) / (MAX_REFERENCE_FRAMES - 1))]!)
  return [...new Set(picked)].map(shot => ({ shot, label: label(shot) }))
}

export const referenceAppearanceFor = (reference: ReferenceRecord | undefined, asset: AssetLike, locale: MinaLocale): string => {
  const breakdown = reference?.breakdown
  if (!reference || !breakdown) return ''
  const zh = locale === 'zh-Hans'
  const uses = new Map(reference.castMapping.map(use => [use.castId, use]))
  const tied = tiedCast(reference, asset)
  const entries = tied.length ? tied : breakdown.cast.filter(cast => cast.type === asset.assetType)
  const line = (cast: (typeof breakdown.cast)[number]) => {
    const use = uses.get(cast.id)
    const fate = use?.use === 'replace' ? (zh ? `人决定替换为 ${use.asset ?? '（待定）'}` : `the person replaces it with ${use.asset ?? '(to be decided)'}`)
      : use?.use === 'drop' ? (zh ? '人决定删去' : 'the person drops it') : use?.use === 'keep' ? (zh ? '人决定沿用' : 'the person keeps it') : ''
    return [`- ${cast.name} (${cast.type})${fate ? ` — ${fate}${use?.note ? `：${use.note}` : ''}` : ''}: ${cast.description}`,
      ...cast.states.map(state => `  - ${zh ? '状态' : 'state'} ${state.label}: ${state.description}`)].join('\n')
  }
  const world = referenceWorldLine(breakdown.world, zh)
  if (!entries.length && !world) return ''
  return [
    tied.length
      ? zh ? '## 参考片里与这个资产对应的出场（出处：参考片）' : '## The reference cast this asset stands for (source: the reference)'
      : zh ? '## 参考片里同类的出场（出处：参考片；哪一个与这个资产有关由你判断）' : '## Reference cast of the same kind (source: the reference; which one, if any, this asset relates to is yours to judge)',
    ...entries.map(line),
    world,
  ].filter(Boolean).join('\n')
}
