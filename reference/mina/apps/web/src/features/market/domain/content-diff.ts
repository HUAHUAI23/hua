import type { MarketContent } from '@mina/contracts/modules/market'

export interface ContentSection { key: string; title: string; text: string }
export type SectionChange = 'added' | 'changed' | 'same'

/** A package's prompts as titled sections in reading order, so two versions can be compared. */
export const contentSections = (content: MarketContent, labels: { chain(key: string): string; stage(stage: number, title: string): string }): ContentSection[] => {
  if (content.kind === 'studio') {
    return Object.entries(content.studio.chains).flatMap(([chainKey, modules]) => modules.map((module, index) => ({
      key: `chain:${chainKey}:${module.name}:${index}`, title: `${labels.chain(chainKey)} · ${module.name}`, text: module.content,
    })))
  }
  return [
    ...content.script.stages.map(stage => ({
      key: `stage:${stage.stage}`, title: labels.stage(stage.stage, stage.title ?? ''),
      text: [stage.instruction, ...stage.steps.map(step => step.instruction ?? '')].filter(Boolean).join('\n\n'),
    })),
    ...content.script.modules.map(module => ({ key: `module:${module.key}`, title: module.name, text: module.body })),
  ]
}

/** What changed since the previous version, section by section; removed sections are listed apart. */
export const compareSections = (current: ContentSection[], previous: ContentSection[] | undefined) => {
  const before = new Map((previous ?? []).map(section => [section.key, section.text]))
  const changes = current.map(section => {
    const change: SectionChange = !previous ? 'same' : !before.has(section.key) ? 'added' : before.get(section.key) === section.text ? 'same' : 'changed'
    // A changed section carries its earlier text, so a reviewer can read the two side by side.
    return change === 'changed' ? { ...section, change, previousText: before.get(section.key)! } : { ...section, change, previousText: undefined }
  })
  const kept = new Set(current.map(section => section.key))
  const removed = (previous ?? []).filter(section => !kept.has(section.key))
  return { changes, removed }
}
