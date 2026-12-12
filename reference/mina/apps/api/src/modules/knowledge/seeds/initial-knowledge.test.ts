import { describe, expect, test } from 'bun:test'
import { KnowledgeSourceSpanSchema } from '@mina/contracts/modules/knowledge'
import { evaluateApplicability } from '../domain/applicability'
import { validateGraph } from '../domain/graph-rules'
import { textHash } from '../domain/content-fingerprint'
import { FakeObjectStorage } from '../../../test/doubles/storage/fake-object-storage'
import { PlatformKnowledgeDocumentStore } from '../providers/platform-knowledge-document-store'
import { initialBases, initialEntities, initialRelations, initialSources, initialKnowledgeSummary } from './initial-knowledge'

const entry = (key: string) => initialEntities.find(item => item.key === key)!
describe('curated initial knowledge', () => {
  test('records the actual supplied scope, missing parts and unverified provenance', () => {
    expect(initialKnowledgeSummary()).toMatchObject({ bases: 5, documents: 4, expressions: 53, concepts: 11, entities: 98, projections: 233, relations: 87, validation: 'unverified' })
    expect(initialSources.filter(source => source.key === 'combat')).toHaveLength(1)
    expect(initialSources.find(source => source.key === 'combat')!.metadata.missingSections).toHaveLength(4)
    for (const entity of initialEntities) {
      expect(entity.content.validation.level).toBe('unverified')
      expect(entity.content.validation.artifactRefs).toHaveLength(0)
      expect(initialBases.some(base => base.id === entity.baseId)).toBe(true)
      expect(entity.content.sources.length).toBeGreaterThan(0)
    }
  })
  test('all evidence quotes resolve exactly in the immutable Unicode excerpt documents', () => {
    const spanIds = new Set<string>()
    for (const source of initialSources) {
      expect(textHash(source.text)).toBe(source.hash)
      for (const span of source.spans) {
        expect(KnowledgeSourceSpanSchema.safeParse(span).success).toBe(true)
        expect(Array.from(source.text).slice(span.charStart, span.charEnd).join('')).toBe(span.quote)
        expect(textHash(span.quote)).toBe(span.quoteHash)
        expect(spanIds.has(span.id)).toBe(false); spanIds.add(span.id)
      }
    }
    for (const entity of initialEntities) for (const source of entity.content.sources) expect(spanIds.has(source.spanId)).toBe(true)
    expect(validateGraph(initialEntities, initialRelations.map(relation => ({ ...relation, type: 'classified_as', condition: null, origin: 'curator_assertion', rationale: 'Scenario category', evidenceSpanIds: [relation.evidenceSpanId] })))).toEqual([])
  })
  test('static expression projections omit temporal and acoustic performance; gender and external paths stay out', () => {
    for (const entity of initialEntities.filter(item => item.key.startsWith('expression-'))) {
      const still = entity.content.projections.find(projection => projection.stage === 'image_prompt')!
      expect(still.slot).toBe('performance')
      expect(still.text).not.toMatch(/视频中|喉咙深处冲出笑声|咯咯作响|沿脸颊滑落|双唇不住地|女孩|\/Users\//)
      for (const projection of entity.content.projections) expect(projection.text).not.toMatch(/女孩|目光如利刃|眼中燃着火苗|瞳孔异常扩张/)
    }
    expect(entry('expression-cover-face').content.aliases).toContain('掍脸')
    expect(entry('expression-fidget').content.aliases).toContain('扭捰')
  })
  test('duel/crowd, speech, style and exact-model conditions cannot bleed into unrelated or unknown tasks', () => {
    const facts = { stage: 'video_prompt', 'scene.concepts': ['duel'], 'style.keys': ['realistic'] }
    expect(evaluateApplicability(entry('duel-chain').content.applicability, facts)).toBe(true)
    expect(evaluateApplicability(entry('crowd-counter').content.applicability, facts)).toBe(false)
    expect(evaluateApplicability(entry('duel-chain').content.applicability, { stage: 'video_prompt' })).toBe('unknown')
    expect(evaluateApplicability(entry('duel-impact').content.applicability, facts)).toBe(false)
    expect(evaluateApplicability(entry('duel-impact').content.applicability, { ...facts, 'style.keys': ['国风CG'] })).toBe(true)
    expect(evaluateApplicability(entry('crowd-counter').content.applicability, { ...facts, 'scene.concepts': ['割草'] })).toBe(true)
    expect(evaluateApplicability(entry('voice-formula').content.applicability, { stage: 'video_prompt', 'speech.hasDialogue': false })).toBe(false)
    expect(evaluateApplicability(entry('voice-formula').content.applicability, { stage: 'image_prompt', 'speech.hasDialogue': true })).toBe(false)
    expect(evaluateApplicability(entry('voice-formula').content.applicability, { stage: 'video_prompt', 'speech.hasDialogue': true })).toBe(true)
    expect(evaluateApplicability(entry('six-layers').content.applicability, { stage: 'video_prompt', 'model.id': 'doubao-seedance-2-0-260128' })).toBe(true)
    expect(evaluateApplicability(entry('six-layers').content.applicability, { stage: 'video_prompt', 'model.id': 'doubao-seedance-2-5-260628' })).toBe(false)
  })
  test('bundled evidence can be downloaded without S3 and cannot be discarded', async () => {
    const storage = new FakeObjectStorage('test', 'platform')
    storage.getObject = async () => { throw new Error('Unexpected S3 read') }
    storage.deleteObject = async () => { throw new Error('Unexpected S3 deletion') }
    const store = new PlatformKnowledgeDocumentStore(storage)
    for (const source of initialSources) {
      expect(new TextDecoder().decode((await store.read(source.objectKey)).body)).toBe(source.text)
      await store.discard(source.objectKey)
    }
    await expect(store.read('platform/knowledge/builtin/forged.txt')).rejects.toThrow('Unexpected S3 read')
  })
})
