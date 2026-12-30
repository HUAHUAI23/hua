import type { AgentArtifactRef } from '@mina/contracts/modules/agent-kernel'
import type { MinaLocale } from '@mina/i18n'

import { digest } from '../../agent-kernel/public/execution-identity'
import type { WorkspaceOverview } from './ports'

/** Diff only source material. A new prompt, a candidate or a different primary image
 * does not by itself turn an accepted catalogue into a different draft. */
export const catalogueParts = (view: WorkspaceOverview) => view.assets.map(asset => ({
  ref: asset.ref, label: asset.name.slice(0, 200),
  hash: digest([asset.name, asset.type, asset.sourceDigest, asset.states.map(s => [s.ref, s.title]).sort()]),
  ...(asset.sourceFields ? { fields: asset.sourceFields } : {}),
  ...(asset.mediaDigest ? { mediaHash: asset.mediaDigest } : {}),
  parts: asset.states.map(s => ({ ref: s.ref, label: s.title.slice(0, 200), hash: s.sourceDigest ?? digest([s.ref, s.title]) })),
  refs: asset.states.map(s => s.ref), hasMedia: asset.states.some(s => s.images > 0),
}))

/** The catalogue, its images, the compiled instructions and the resulting
 * videos have different lifetimes, even when they share a workspace panel. */
type Subject = AgentArtifactRef & { legacyHash?: string }
export function reviewSubjects(view: WorkspaceOverview, locale: MinaLocale): Record<string, Subject | undefined> {
  const { script, style, storyboard, assets, shots } = view
  const zh = locale === 'zh-Hans'
  const pack = 'production'
  // An absent value means there is no longer an artifact to approve. Other
  // review keys may have a different source of truth (e.g. an imported file).
  const result: Record<string, Subject | undefined> = {
    script: undefined, style: undefined, assets: undefined, images: undefined,
    storyboard: undefined, compilation: undefined, shots: undefined, edit: undefined,
  }
  if (view.edit?.documentId) result.edit = { pack, kind: 'edit', id: view.edit.documentId, version: view.edit.version,
    hash: view.edit.hash, label: zh ? '剪辑方案' : 'Edit' }
  if (script) result.script = { pack, kind: 'script', id: script.id, version: script.version, label: zh ? '文案' : 'Script' }
  if (style) result.style = { pack, kind: 'style', version: style.version, label: zh ? '风格' : 'Style' }
  if (storyboard) result.storyboard = { pack, kind: 'storyboard', id: storyboard.id, version: storyboard.version, label: zh ? '分镜表' : 'Storyboard' }
  if (assets.length) {
    const catalogue = assets.map(a => [a.ref, a.name, a.type, a.sourceDigest, a.states.map(s => [s.ref, s.title]).sort()]).sort()
    const hash = digest([script?.id, script?.version, style?.version, catalogue])
    result.assets = { pack, kind: 'assets', hash, label: zh ? '资产清单' : 'Asset list' }
    const images = assets.flatMap(a => a.states.filter(s => s.images || s.candidates).map(s =>
      [s.ref, s.images, s.bound, s.candidates, s.chosen, s.supplied, a.mediaDigest])).sort()
    // An accepted picture remains the same picture when a description is corrected.
    // A previous deployment included the entire catalogue. Recognize that exact
    // fingerprint only while both the catalogue and those pictures still match.
    if (images.length) result.images = { pack, kind: 'assets', hash: digest(images),
      legacyHash: digest([hash, images]), label: zh ? '资产参考图' : 'Reference images' }
  }
  const compiled = shots.filter(shot => shot.target && shot.status !== 'not_compiled')
  if (storyboard && compiled.length) {
    result.compilation = { pack, kind: 'shots', label: zh ? '分镜转视频 · 编译结果' : 'Compiled shots',
      hash: digest([storyboard.id, storyboard.version, style?.version, compiled.map(s =>
        [s.id, s.target, s.node, s.inputDigest, s.bound, s.staleReasons])]) }
  }
  const videos = shots.filter(s => s.videoMediaObjectId).map(s => [s.id, s.videoMediaObjectId])
  if (videos.length) result.shots = { pack, kind: 'shots', label: zh ? '镜头视频' : 'Generated videos', hash: digest(videos) }
  return result
}
