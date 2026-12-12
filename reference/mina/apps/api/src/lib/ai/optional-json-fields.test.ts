import { expect, test } from 'bun:test'
import { AssetCurationPlanSchema } from '@mina/contracts/modules/story-assets'
import { z } from 'zod'

import { jsonOutputParser } from './json-output'
import { restoreOptionalJsonFields } from './optional-json-fields'

test('a curation operation with null optional fields inside the op union parses as omitted', () => {
  const parse = jsonOutputParser(AssetCurationPlanSchema)
  const result = parse(JSON.stringify({
    operations: [{
      op: 'create_asset',
      assetType: 'character',
      name: '保卫科人员',
      description: '身穿制服的保卫科工作人员。',
      aliases: null,
      attributes: null,
      baseProductionContext: { population: null, references: null },
    }, {
      op: 'update_description',
      assetRef: 'char_wang-yan',
      description: '新的描述',
    }],
  }))
  expect(result.ok).toBe(true)
  if (!result.ok) return
  const [created] = result.value.operations
  expect(created).toMatchObject({ op: 'create_asset', name: '保卫科人员' })
  expect(created && 'baseProductionContext' in created ? created.baseProductionContext : undefined).toEqual({})
})

test('the discriminator picks the branch even when branches share field names', () => {
  const schema = z.object({
    items: z.array(z.discriminatedUnion('op', [
      z.object({ op: z.literal('a'), note: z.string().optional(), size: z.number() }).strict(),
      z.object({ op: z.literal('b'), note: z.string().nullable(), size: z.number().optional() }).strict(),
    ])),
  }).strict()
  const parse = jsonOutputParser(schema)
  // `note` is optional in a and nullable in b: null goes away in a and stays in b.
  expect(parse('{"items":[{"op":"a","note":null,"size":1},{"op":"b","note":null,"size":null}]}'))
    .toEqual({ ok: true, value: { items: [{ op: 'a', size: 1 }, { op: 'b', note: null }] } })
})

test('required and nullable values survive; a value fitting no branch is left for validation', () => {
  const shape = {
    type: 'object',
    properties: {
      title: { type: 'string' },
      subtitle: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      note: { type: 'string' },
      choice: { oneOf: [
        { type: 'object', properties: { kind: { const: 'x' }, extra: { type: 'string' } }, required: ['kind'], additionalProperties: false },
        { type: 'object', properties: { kind: { const: 'y' }, extra: { type: 'string' } }, required: ['kind'], additionalProperties: false },
      ] },
    },
    required: ['title'],
    additionalProperties: false,
  }
  expect(restoreOptionalJsonFields({ title: null, subtitle: null, note: null, unknown: null, choice: { kind: 'z', extra: null } }, shape))
    .toEqual({ title: null, subtitle: null, choice: { kind: 'z', extra: null } })
  expect(restoreOptionalJsonFields({ title: 't', choice: { kind: 'y', extra: null } }, shape))
    .toEqual({ title: 't', choice: { kind: 'y' } })
})

test('a nullable object wrapper is followed into its object branch', () => {
  const schema = z.object({ inner: z.object({ a: z.string().optional(), b: z.string() }).strict().nullable() }).strict()
  expect(jsonOutputParser(schema)('{"inner":{"a":null,"b":"x"}}')).toEqual({ ok: true, value: { inner: { b: 'x' } } })
  expect(jsonOutputParser(schema)('{"inner":null}')).toEqual({ ok: true, value: { inner: null } })
})
