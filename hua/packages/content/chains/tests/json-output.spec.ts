/** 共享 JSON 输出解析、可选字段空值还原与语义校验分类测试。 */
import { ShotIdSchema } from '@hua/contracts'
import {
  formatChainOutputDiagnostic, jsonOutputParser, parseJsonValue, restoreOptionalJsonFields, unwrapJsonFence,
} from '@hua/chains'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

describe('json-output', () => {
  it('单个代码块围栏和首尾不可见字符被剥离，字符串值保持原样', () => {
    const value = { text: '甲：不要改这里。\r\n```js\n{}\n```', number: 3 }
    for (const wrap of [
      (text: string) => text,
      (text: string) => `\uFEFF \n\`\`\`json\n${text}\n\`\`\` \n`,
      (text: string) => `\`\`\`JSON\r\n${text}\r\n\`\`\``,
      (text: string) => `\`\`\`\n${text}\n\`\`\``,
    ]) {
      expect(parseJsonValue(wrap(JSON.stringify(value)))).toEqual({ ok: true, value })
    }
    expect(unwrapJsonFence('\u200b {"a":1}\ufeff')).toBe('{"a":1}')
  })

  it('截断、尾逗号、夹杂说明文字和多段围栏保持格式错误', () => {
    for (const raw of [
      '{"text":', '{"text":"x",}', '{} {}', 'Here is JSON: {}', '```json\n{}\n```\n```json\n{}\n```',
    ]) {
      expect(parseJsonValue(raw)).toMatchObject({ ok: false, kind: 'format', issues: [{ code: 'JSON_SYNTAX', path: '$' }] })
    }
    const parse = jsonOutputParser(z.object({
      episodes: z.array(z.object({ startLine: z.number().int().positive() }).strict()),
    }).strict())
    const bad = parse('{"episodes":[{"startLine":0}]}')
    expect(bad).toMatchObject({
      ok: false, kind: 'format', issues: [{ code: 'SCHEMA_INVALID', path: 'episodes.0.startLine' }],
    })
    expect(parse('{"episodes":[],"script":"rewrite"}')).toMatchObject({ ok: false, kind: 'format' })
  })

  it('判别联合中的非空可选 null 字段还原为省略，可空和必填字段原样保留', () => {
    const schema = z.object({
      items: z.array(z.discriminatedUnion('op', [
        z.object({ op: z.literal('a'), note: z.string().optional(), size: z.number() }).strict(),
        z.object({ op: z.literal('b'), note: z.string().nullable(), size: z.number().optional() }).strict(),
      ])),
      inner: z.object({ a: z.string().optional(), b: z.string() }).strict().nullable(),
    }).strict()
    const parse = jsonOutputParser(schema)
    expect(parse(JSON.stringify({
      items: [{ op: 'a', note: null, size: 1 }, { op: 'b', note: null, size: null }],
      inner: { a: null, b: 'ok' },
    }))).toEqual({
      ok: true,
      value: { items: [{ op: 'a', size: 1 }, { op: 'b', note: null }], inner: { b: 'ok' } },
    })
    expect(parse('{"items":[],"inner":null}')).toEqual({ ok: true, value: { items: [], inner: null } })
  })

  it('无法唯一归属分支或必填字段为 null 时原样留给结构校验报错', () => {
    const shape = {
      type: 'object',
      properties: {
        title: { type: 'string' },
        subtitle: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        note: { type: 'string' },
        choice: {
          oneOf: [
            { type: 'object', properties: { kind: { const: 'x' }, extra: { type: 'string' } }, required: ['kind'], additionalProperties: false },
            { type: 'object', properties: { kind: { const: 'y' }, extra: { type: 'string' } }, required: ['kind'], additionalProperties: false },
          ],
        },
      },
      required: ['title'],
      additionalProperties: false,
    }
    expect(restoreOptionalJsonFields(
      { title: null, subtitle: null, note: null, unknown: null, choice: { kind: 'z', extra: null } }, shape,
    )).toEqual({ title: null, subtitle: null, choice: { kind: 'z', extra: null } })
    expect(restoreOptionalJsonFields({ title: 't', choice: { kind: 'y', extra: null } }, shape))
      .toEqual({ title: 't', choice: { kind: 'y' } })
  })

  it('仅在 schema 明确拒绝 null 时才移除可选字段，保留同一对象中宽松或带默认值的合法 null', () => {
    const schema = z.strictObject({
      note: z.string().optional(),
      value: z.unknown().default('default'),
      extra: z.any().optional(),
      either: z.union([z.string(), z.unknown()]).optional(),
      strictUnion: z.union([z.string(), z.number()]).optional(),
      nullableNote: z.string().nullable().optional(),
    })
    const parse = jsonOutputParser(schema)
    expect(parse(JSON.stringify({
      note: null,
      value: null,
      extra: null,
      either: null,
      strictUnion: null,
      nullableNote: null,
    }))).toEqual({
      ok: true,
      value: {
        value: null,
        extra: null,
        either: null,
        nullableNote: null,
      },
    })

    // 未声明 type 的对象属性、open additionalProperties 与 $ref 均不得误删 null；显式 enum/const/allOf 非空约束可安全还原。
    const mixedShape = {
      type: 'object',
      properties: {
        untypedDefault: { default: 'default' },
        empty: {},
        refField: { $ref: '#/$defs/anyValue' },
        nullableEnum: { enum: ['a', null] },
        nonNullEnum: { enum: ['a', 'b'] },
        nonNullConst: { const: 'fixed' },
        allOfString: { allOf: [{ description: 'label' }, { type: 'string' }] },
      },
      additionalProperties: {},
    }
    expect(restoreOptionalJsonFields({
      untypedDefault: null,
      empty: null,
      refField: null,
      nullableEnum: null,
      nonNullEnum: null,
      nonNullConst: null,
      allOfString: null,
      dynamicKey: null,
    }, mixedShape)).toEqual({
      untypedDefault: null,
      empty: null,
      refField: null,
      nullableEnum: null,
      dynamicKey: null,
    })
  })

  it('领域语义校验区分可纠正语义与不可修复错误，并归一化持久化诊断', () => {
    const shotId = ShotIdSchema.parse('sh_1001')
    const schema = z.object({ shotId: ShotIdSchema, text: z.string(), refused: z.boolean().optional() }).strict()
    const parse = jsonOutputParser(schema, value => {
      if (value.refused) {
        return {
          ok: false, kind: 'unrepairable', errorCode: 'HUA_CHAIN_MEDIA_UNAVAILABLE',
          issues: [{ code: 'MODALITY_MISSING', message: '无法查看视频画面' }],
        }
      }
      if (value.text.includes('@ghost')) {
        return {
          ok: false, kind: 'semantic',
          issues: [{ code: 'UNKNOWN_REF', path: 'text', shotId, message: '未授权引用 @ghost' }],
        }
      }
      return { ok: true, value }
    })
    const semantic = parse(`{"shotId":"sh_1001","text":"使用 @ghost"}`)
    expect(semantic).toEqual({
      ok: false, kind: 'semantic',
      issues: [{ code: 'UNKNOWN_REF', path: 'text', shotId, message: '未授权引用 @ghost' }],
    })
    if (!semantic.ok) {
      expect(formatChainOutputDiagnostic(semantic.issues[0])).toEqual({
        code: 'UNKNOWN_REF', shotId, message: 'text: 未授权引用 @ghost',
      })
    }
    expect(parse(`{"shotId":"sh_1001","text":"正常文本","refused":null}`)).toEqual({
      ok: true, value: { shotId, text: '正常文本' },
    })
    expect(parse(`{"shotId":"sh_1001","text":"无法看到","refused":true}`)).toEqual({
      ok: false, kind: 'unrepairable', errorCode: 'HUA_CHAIN_MEDIA_UNAVAILABLE',
      issues: [{ code: 'MODALITY_MISSING', message: '无法查看视频画面' }],
    })
  })
})
