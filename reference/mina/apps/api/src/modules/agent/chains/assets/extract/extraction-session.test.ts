import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import { supportsNativeShape, portableOutputSchema } from '../../../../../lib/ai/structured-output'
import { AssetFactsSchema } from './asset-facts'
import { createExtractionSession } from './extraction-session'
import { extractionParserForAssets, parseAssetImagePlan } from './schema'

const state = (key = 'base', extra = {}) => ({ key, title: key, description: `${key} appearance`, ...extra })
const character = (ref = 'hero', extra = {}) => ({ ref, assetType: 'character', name: ref, description: 'Stable identity', states: [state()], ...extra })
const raw = (...assets: unknown[]) => JSON.stringify({ assets })

describe('compact extraction and local repair', () => {
  test('portable output uses native structured schema without open maps or task recipes', () => {
    const wire = portableOutputSchema(AssetFactsSchema)
    expect(supportsNativeShape(wire.jsonSchema)).toBe(true)
    expect(JSON.stringify(wire.jsonSchema)).not.toContain('renderRecipes')
    expect(JSON.stringify(wire.jsonSchema)).not.toContain('newEntities')
    const prompt = z.toJSONSchema(parseAssetImagePlan.outputSchema)
    expect(Object.keys(prompt.properties ?? {}).sort()).toEqual(['description', 'imageInputs', 'negativePrompt', 'prompt', 'referenceShots', 'tags'])
    expect(supportsNativeShape(portableOutputSchema(parseAssetImagePlan.outputSchema).jsonSchema)).toBe(true)
    const imageInputs = [{ ref: 'upload_1', role: 'reference', note: '只参考服装' }]
    expect(parseAssetImagePlan(JSON.stringify({ prompt: '角色', imageInputs }))).toMatchObject({ ok: true, value: { imageInputs } })
    expect(parseAssetImagePlan('{"prompt":"One image"}')).toMatchObject({ ok: true, value: { prompt: 'One image' } })
  })

  test('a reply whose shape differs but whose meaning is plain is read as written, not sent back for repair', () => {
    const session = createExtractionSession([])
    const parsed = session.parse(raw(
      // The default state named itself, or nothing, as its parent.
      character('hero', { states: [state('base', { inheritsFrom: 'base' }), state('wet', { inheritsFrom: '' })] }),
      character('rose', { states: [state('base', { inheritsFrom: 'null' })] }),
      // Subjects written as bare refs.
      { ref: 'planet', assetType: 'scene', name: 'planet', description: 'A small planet',
        states: [state('base', { population: { mode: 'subjects', subjects: ['hero', { assetRef: 'rose', placement: 'left' }] } })] },
    ))
    expect(parsed).toMatchObject({ ok: true })
    if (!parsed.ok) return
    expect(parsed.value.stateChanges.map(change => [change.stateKey, change.inheritsFrom])).toEqual([
      ['base', undefined], ['wet', undefined], ['base', undefined], ['base', undefined]])
    const [hero, rose] = parsed.value.newEntities.map(entity => entity.tempRef)
    expect(parsed.value.stateChanges.at(-1)?.productionContext?.population?.subjects).toEqual([
      { assetRef: hero! }, { assetRef: rose!, placement: 'left' }])
    // The wire schema still describes a subject as an object.
    expect(supportsNativeShape(portableOutputSchema(AssetFactsSchema).jsonSchema)).toBe(true)
  })

  test('what a look supplies beyond its source is kept with the state, and cleared when a later extraction no longer assumes it', () => {
    const first = createExtractionSession([]).parse(raw(character('hero', { states: [state('base', { assumed: '年龄与服装为推断' })] })))
    expect(first.ok && first.value.stateChanges[0]?.productionContext).toEqual({ assumed: '年龄与服装为推断' })
    const stored = [{ refKey: 'hero', assetType: 'character', name: 'hero', description: 'Stable identity', aliases: [], variantStateKeys: ['base'],
      variantSummaries: [{ id: 'v1', isDefault: true, stateKey: 'base', title: 'base', refKey: 'var_hero-base', description: 'base appearance',
        productionContext: { assumed: '年龄与服装为推断' } }] }]
    const same = createExtractionSession(stored).parse(raw(character('hero', { states: [state('base', { assumed: '年龄与服装为推断' })] })))
    expect(same.ok && same.value.stateChanges[0]).toMatchObject({ action: 'reuse' })
    const stated = createExtractionSession(stored).parse(raw(character('hero', { states: [state('base')] })))
    expect(stated.ok && stated.value.stateChanges[0]).toMatchObject({ action: 'update', productionContext: { assumed: '' } })
  })

  test('the server installs the first actual look as base and orders parents before children', () => {
    const session = createExtractionSession([])
    const parsed = session.parse(raw(character('hero', { states: [state('adult'), state('mud', { inheritsFrom: 'student' }), state('student', { inheritsFrom: 'adult' })] })))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.stateChanges.map(change => [change.stateKey, change.inheritsFrom])).toEqual([
      ['base', undefined], ['student', 'base'], ['mud', 'student'],
    ])
    expect(parsed.value.referenceRequests).toHaveLength(3)
  })

  test('a missing subject state is rejected before writes; valid siblings survive and cannot be rewritten', () => {
    const session = createExtractionSession([])
    const scene = { ref: 'classroom', name: 'Classroom', assetType: 'scene', description: 'Room', states: [state('base', {
      population: { mode: 'subjects', subjects: [{ assetRef: 'hero', stateKey: 'missing' }] },
    })] }
    expect(session.parse(raw(character(), scene)).ok).toBe(false)
    expect(session.salvage()?.newEntities.map(entity => entity.name)).toEqual(['hero'])
    const context = JSON.parse(session.repairContext()!)
    expect(context.repairOnly.map((item: { ref: string }) => item.ref)).toEqual(['classroom'])
    expect(session.parse(raw()).ok).toBe(false)
    const repaired = session.parse(raw(character('hero', { description: 'Unwanted rewrite' }), {
      ...scene, states: [state('base', { population: { mode: 'subjects', subjects: [{ assetRef: 'hero' }] } })],
    }))
    expect(repaired.ok).toBe(true)
    if (!repaired.ok) return
    expect(repaired.value.newEntities.find(entity => entity.name === 'hero')?.description).toBe('Stable identity')
    const anchor = repaired.value.referenceRequests?.find(reference => reference.renderKey === 'space_anchor')
    expect(anchor?.kind).toBeUndefined()
    expect(anchor?.population).toBeUndefined()
    expect(repaired.value.stateChanges.find(change => change.title === 'base' && change.productionContext)?.productionContext?.population?.subjects).toHaveLength(1)
  })

  test('cycle failure retains an unrelated prop and the repaired asset is merged back', () => {
    const session = createExtractionSession([])
    const broken = character('hero', { states: [state(), state('student', { inheritsFrom: 'mud' }), state('mud', { inheritsFrom: 'student' })] })
    const prop = { ref: 'pen', assetType: 'prop', name: 'Pen', description: 'Metal pen', states: [state()] }
    expect(session.parse(raw(broken, prop)).ok).toBe(false)
    expect(session.salvage()?.newEntities.map(entity => entity.name)).toEqual(['Pen'])
    const repaired = session.parse(raw(character('hero', { states: [state(), state('student'), state('mud', { inheritsFrom: 'student' })] })))
    expect(repaired.ok).toBe(true)
    if (repaired.ok) expect(repaired.value.newEntities).toHaveLength(2)
  })

  test('extra shot details cannot create an implicit image backlog', () => {
    const parsed = createExtractionSession([]).parse(raw(character(), { ref: 'room', assetType: 'scene', name: 'Room', description: 'Classroom', states: [state('base', {
      views: [
        { title: 'Together', description: 'Desk row by the window', purpose: 'Window side of the room', excerpt: 'Hero sits at desk.',
          population: { mode: 'subjects', subjects: [{ assetRef: 'hero' }] } },
        { title: 'Back rows', description: 'Rear desks', purpose: 'Reverse angle', excerpt: 'Students fill the back rows.',
          population: { mode: 'extras', description: 'Students seated' } },
      ],
    })] }))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.referenceRequests!.map(ref => ref.renderKey)).toEqual(['identity_anchor', 'space_anchor'])
    expect(JSON.stringify(portableOutputSchema(AssetFactsSchema).jsonSchema)).not.toContain('"views"')
  })

  test('exact aliases reuse inventory and preserve an existing hand-edited main reference', () => {
    const session = createExtractionSession([{ refKey: 'char_existing', assetType: 'character', name: 'Existing', aliases: ['Hero'], description: 'Stable identity',
      variantSummaries: [{ stateKey: 'base', refKey: 'var_existing-base', title: 'base', description: 'base appearance',
        productionContext: { references: [{ renderKey: 'identity_anchor', title: 'My reference', description: 'My manual framing' }] } }],
    }])
    const parsed = session.parse(raw(character('local', { name: 'Hero' })))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.newEntities).toHaveLength(0)
    expect(parsed.value.stateChanges[0]).toMatchObject({ refKey: 'char_existing', action: 'reuse' })
    expect(parsed.value.referenceRequests).toEqual([])
  })

  test('legacy deltas remain readable but missing states and cycles no longer pass integrity checks', () => {
    const parse = extractionParserForAssets([])
    const legacy = { newEntities: [{ tempRef: 'hero', assetType: 'character', name: 'Hero', description: 'Identity' }],
      stateChanges: [{ refKey: 'hero', stateKey: 'mud', title: 'Mud', description: 'Muddy', inheritsFrom: 'missing' }] }
    expect(parse(JSON.stringify(legacy)).ok).toBe(false)
    expect(parse(JSON.stringify({ ...legacy, stateChanges: [] })).ok).toBe(true)
  })
})


test('durable compact replay uses the same base normalization and existing default states', () => {
  const parsed = extractionParserForAssets([])(raw(character('hero', { states: [state('adult'), state('mud', { inheritsFrom: 'adult' })] })))
  expect(parsed.ok).toBe(true)
  if (parsed.ok) expect(parsed.value.stateChanges.map(change => [change.stateKey, change.inheritsFrom])).toEqual([['base', undefined], ['mud', 'base']])
  const session = createExtractionSession([{ refKey: 'char_existing', assetType: 'character', name: 'Existing',
    variants: [{ id: 'default-look', stateKey: 'adult', isDefault: true, title: 'Adult', description: 'Existing default' }] }])
  const result = session.parse(raw({ ref: 'room', assetType: 'scene', name: 'Room', description: 'Room', states: [state('base', {
    population: { mode: 'subjects', subjects: [{ assetRef: 'char_existing' }] },
  })] }))
  expect(result.ok).toBe(true)
})


test('stored named subjects on a reference never become an image dependency', () => {
  const inventory = ['char_a', 'char_b'].map(refKey => ({ refKey, assetType: 'character', name: refKey,
    variants: [{ id: `${refKey}-base`, stateKey: 'base', isDefault: true, title: 'base', description: 'base appearance',
      ...(refKey === 'char_a' ? { productionContext: { references: [{ renderKey: 'identity_anchor', title: 'a', description: 'a with b',
        population: { mode: 'subjects' as const, subjects: [{ assetRef: 'char_b', stateKey: 'base' }] } }] } } : {}),
    }],
  }))
  const parsed = createExtractionSession(inventory).parse(raw(character('char_b', { states: [state('base', {
    excerpt: 'B carries A.', population: { mode: 'subjects', subjects: [{ assetRef: 'char_a', stateKey: 'base' }] },
  })] })))
  expect(parsed.ok).toBe(true)
})

test('two characters present in each other\'s story are not an image cycle', () => {
  const inventory = [{ refKey: 'char_a', assetType: 'character', name: 'char_a', variants: [{ id: 'char_a-base', stateKey: 'base', isDefault: true,
    title: 'base', description: 'base appearance', productionContext: { population: { mode: 'subjects' as const, subjects: [{ assetRef: 'char_b' }] } } }] }]
  const parsed = createExtractionSession(inventory).parse(raw(character('char_b', { states: [state('base', {
    population: { mode: 'subjects', subjects: [{ assetRef: 'char_a', stateKey: 'base' }] },
  })] })))
  expect(parsed.ok).toBe(true)
})


test('repairing a malformed local alias can reconcile to the existing inventory ref', () => {
  const session = createExtractionSession([{ refKey: 'char_existing', assetType: 'character', name: 'Hero',
    variants: [{ id: 'base', stateKey: 'base', isDefault: true, title: 'base', description: 'base appearance' }] }])
  expect(session.parse(raw({ ...character('local', { name: 'Hero' }), description: null })).ok).toBe(false)
  const repaired = session.parse(raw(character('local', { name: 'Hero' })))
  expect(repaired.ok).toBe(true)
  if (repaired.ok) {
    expect(repaired.value.newEntities).toEqual([])
    expect(repaired.value.mentions).toEqual(['char_existing'])
  }
})

const classroom = (extra = {}) => ({ ref: 'room', assetType: 'scene', name: 'Classroom', description: 'Windows and desks', states: [state('base', extra)] })
const heroInFrame = { mode: 'subjects', description: 'Students fill the classroom; hero sits at the window', subjects: [{ assetRef: 'hero', stateKey: 'school', placement: 'window seat' }] }

test('a scene main image is the pure space: an old imagePopulation is ignored and story presence stays on the state', () => {
  const parsed = createExtractionSession([]).parse(raw(character('hero', { states: [state('school')] }), classroom({
    population: heroInFrame, imagePopulation: heroInFrame, excerpt: 'The classroom is full; Hero sits at the window in uniform.',
  })))
  expect(parsed.ok).toBe(true)
  if (!parsed.ok) return
  const reference = parsed.value.referenceRequests!.find(ref => ref.renderKey === 'space_anchor')!
  expect(reference.kind).toBeUndefined()
  expect(reference.population).toBeUndefined()
  expect(parsed.value.referenceRequests).toHaveLength(2)
  const room = parsed.value.stateChanges.find(change => change.refKey === reference.refKey)!
  expect(room.productionContext?.population?.subjects?.[0]).toMatchObject({ stateKey: 'base', placement: 'window seat' })
  expect(parsed.value.usages).toContainEqual(expect.objectContaining({ refKey: reference.refKey, stateKey: 'base', renderKeys: ['space_anchor'] }))
})

test('empty and populated classroom states keep their population on the state, one main image each', () => {
  const room = { ...classroom(), states: [state('base', { population: { mode: 'empty' }, excerpt: 'The classroom is empty.' }),
    state('class', { population: { mode: 'extras', description: 'Students seated' }, excerpt: 'Students are seated.', inheritsFrom: 'base' })] }
  const parsed = createExtractionSession([]).parse(raw(character('hero', { states: [state('school'), state('adult')] }), room))
  expect(parsed.ok).toBe(true)
  if (!parsed.ok) return
  expect(parsed.value.referenceRequests!.filter(ref => ref.renderKey === 'space_anchor').map(ref => [ref.stateKey, ref.kind, ref.population]))
    .toEqual([['base', undefined, undefined], ['class', undefined, undefined]])
  expect(parsed.value.stateChanges.filter(change => change.title === 'base' || change.title === 'class').flatMap(change => change.productionContext?.population?.mode ?? []))
    .toEqual(expect.arrayContaining(['empty', 'extras']))
  expect(parsed.value.referenceRequests).toHaveLength(4)
})

test('story-presence subjects participate in rejected-asset propagation and local repair', () => {
  const session = createExtractionSession([])
  const badHero = character('hero', { states: [state('school'), state('adult', { inheritsFrom: 'missing' })] })
  const room = classroom({ population: heroInFrame, excerpt: 'Hero sits at the window.' })
  expect(session.parse(raw(badHero, room, { ...character('pen'), assetType: 'prop' })).ok).toBe(false)
  expect(session.salvage()?.newEntities.map(entity => entity.name)).toEqual(['pen'])
  expect(JSON.parse(session.repairContext()!).repairOnly.map((fact: { ref: string }) => fact.ref).sort()).toEqual(['hero', 'room'])
  expect(session.parse(raw(character('hero', { states: [state('school')] }), room)).ok).toBe(true)
})

test('updating a hand-edited stored main reference keeps its stored fields', () => {
  const parsed = createExtractionSession([{ refKey: 'scene_room', assetType: 'scene', name: 'Classroom', variants: [{ id: 'room-base', stateKey: 'base', isDefault: true, title: 'base',
    productionContext: { references: [{ renderKey: 'space_anchor', kind: 'composition', title: 'Together', description: 'Manual framing', population: { mode: 'extras', description: 'Students in their seats' } }] } }] }])
    .parse(raw({ ...classroom({ imageDescription: 'Updated lighting' }), ref: 'scene_room' }))
  expect(parsed.ok).toBe(true)
  if (parsed.ok) expect(parsed.value.referenceRequests![0]).toMatchObject({ kind: 'composition', description: 'Updated lighting', population: { mode: 'extras' } })
})
