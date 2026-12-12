import { expect, test } from 'bun:test'
import { KnowledgeTaskFactsSchema } from '@mina/contracts/modules/knowledge'
import { knowledgeSourceScenes } from './source-scenes'
const unknown = { value: null, source: 'persisted_source' }
const facts = (sourceText: string) => KnowledgeTaskFactsSchema.parse({ targetKey: 'scene:original', chainKey: 'writing.storyboard', stage: 'storyboard', instruction: 'Preserve the original.', sourceText, modelId: unknown, styleKeys: unknown, sceneConcepts: unknown, actorIds: unknown, durationSeconds: unknown, shotMode: unknown, dialogue: unknown, speechMode: unknown, referenceAvailable: unknown, allowedFields: unknown, assetBindings: [], beats: [] })
test('explicit source scenes preserve every original Unicode point and stable target keys without inventing shot IDs', () => {
  const source = 'Title 🐈\n\nINT. ROOM - DAY\n甲：“保持原文。”\n\nEXT. STREET - NIGHT\n乙离开。', input = facts(source), scenes = knowledgeSourceScenes(input)
  expect(scenes).toHaveLength(2); expect(scenes.map(scene => scene.facts.sourceText).join('')).toBe(source)
  for (const scene of scenes) { expect(Array.from(source).slice(scene.range.start, scene.range.end).join('')).toBe(scene.facts.sourceText); expect(scene.facts.dialogue.value).toBeNull(); expect(scene.facts.targetKey).toStartWith('scene:') }
  expect(knowledgeSourceScenes(input)).toEqual(scenes); expect(JSON.stringify(scenes)).not.toContain('sh_')
})
test('plain prose stays one source target; many explicit scenes retain the whole source under bounded fanout', () => {
  const plain = facts('She discusses scene 2 without any heading.'); expect(knowledgeSourceScenes(plain)[0]!.facts).toBe(plain)
  const source = Array.from({ length: 12 }, (_,i) => `第${i + 1}场\n场景 ${i+1} 原文。\n`).join(''), scenes = knowledgeSourceScenes(facts(source))
  expect(scenes).toHaveLength(8); expect(scenes.map(scene => scene.facts.sourceText).join('')).toBe(source)
})
