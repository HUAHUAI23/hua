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

  it('还原外层可选字段时区分键缺失与必填可空，不误删联合分支中合法的 null', () => {
    // 1. 复现场景：必填可空分支与可选非空分支并存，无法唯一判定时保留原对象，解析结果与仅省略 note 一致
    const mixed = z.strictObject({
      note: z.string().optional(),
      choice: z.union([
        z.strictObject({ value: z.string().nullable() }),
        z.strictObject({ value: z.string().optional() }),
      ]),
    })
    expect(jsonOutputParser(mixed)('{"note":null,"choice":{"value":null}}')).toEqual({
      ok: true,
      value: { choice: { value: null } },
    })

    // 2. 分支顺序对调后同样保留合法 null
    const reversed = z.strictObject({
      note: z.string().optional(),
      choice: z.union([
        z.strictObject({ value: z.string().optional() }),
        z.strictObject({ value: z.string().nullable() }),
      ]),
    })
    expect(jsonOutputParser(reversed)('{"note":null,"choice":{"value":null}}')).toEqual({
      ok: true,
      value: { choice: { value: null } },
    })

    // 3. 必填非空分支明确拒绝 null 时，仍可唯一归属到可选分支并还原 null
    const requiredNonNull = z.strictObject({
      note: z.string().optional(),
      choice: z.union([
        z.strictObject({ value: z.string() }),
        z.strictObject({ value: z.string().optional() }),
      ]),
    })
    expect(jsonOutputParser(requiredNonNull)('{"note":null,"choice":{"value":null}}')).toEqual({
      ok: true,
      value: { choice: {} },
    })

    // 4. 必填键真正缺失时排除第一分支，必填可空键存在时归属第一分支并只还原同分支的可选字段
    const missingVsNullable = z.strictObject({
      note: z.string().optional(),
      choice: z.union([
        z.strictObject({ a: z.string().nullable(), b: z.string().optional() }),
        z.strictObject({ b: z.string().optional() }),
      ]),
    })
    expect(jsonOutputParser(missingVsNullable)('{"note":null,"choice":{"b":null}}')).toEqual({
      ok: true,
      value: { choice: {} },
    })
    expect(jsonOutputParser(missingVsNullable)('{"note":null,"choice":{"a":null,"b":null}}')).toEqual({
      ok: true,
      value: { choice: { a: null } },
    })

    // 5. 含宽松分支（z.unknown）或更宽泛匹配分支时，不误把对象强行归入某个严格分支
    const withUnknown = z.strictObject({
      note: z.string().optional(),
      choice: z.union([
        z.unknown(),
        z.strictObject({ value: z.string().optional() }),
      ]),
    })
    expect(jsonOutputParser(withUnknown)('{"note":null,"choice":{"value":null}}')).toEqual({
      ok: true,
      value: { choice: { value: null } },
    })

    const overlappingConst = z.strictObject({
      note: z.string().optional(),
      choice: z.union([
        z.strictObject({ op: z.literal('a'), value: z.string().optional() }),
        z.strictObject({ op: z.string(), value: z.string().nullable() }),
      ]),
    })
    expect(jsonOutputParser(overlappingConst)('{"note":null,"choice":{"op":"a","value":null}}')).toEqual({
      ok: true,
      value: { choice: { op: 'a', value: null } },
    })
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

  it('结构与语法报错将修复所需原文与可持久化诊断分开，不回显动态键名或敏感内容', () => {
    const signedUrl = 'https://signed.example.com/media/clip.mp4?X-Amz-Signature=deadbeef&token=secret-tok-123'

    // 1. 严格对象未允许键：修复消息保留 Zod 原文，持久化诊断只输出受控文案
    const strictParse = jsonOutputParser(z.strictObject({ content: z.string() }))
    const extraKey = strictParse(JSON.stringify({ content: 'ok', [signedUrl]: 'extra' }))
    expect(extraKey.ok).toBe(false)
    if (!extraKey.ok) {
      expect(extraKey.issues[0]).toMatchObject({
        code: 'SCHEMA_INVALID',
        path: '$',
        message: '输出包含未允许的字段。',
      })
      expect(extraKey.issues[0].repairMessage).toContain(signedUrl)
      const persisted = formatChainOutputDiagnostic(extraKey.issues[0])
      expect(persisted).toEqual({ code: 'SCHEMA_INVALID', message: '$: 输出包含未允许的字段。' })
      expect(JSON.stringify(persisted)).not.toContain('signed.example.com')
      expect(JSON.stringify(persisted)).not.toContain('X-Amz-Signature')
    }

    // 2. 动态 record 键名：安全路径保留静态段并用 <key> 脱敏动态键，repairPath 保留原路径
    const recordParse = jsonOutputParser(z.strictObject({
      meta: z.record(z.string(), z.strictObject({ count: z.number() })),
    }))
    const badRecord = recordParse(JSON.stringify({ meta: { [signedUrl]: { count: 'bad' } } }))
    expect(badRecord.ok).toBe(false)
    if (!badRecord.ok) {
      expect(badRecord.issues[0]).toMatchObject({
        code: 'SCHEMA_INVALID',
        path: 'meta.<key>.count',
        message: '输出字段类型不符合协议要求。',
        repairPath: `meta.${signedUrl}.count`,
      })
      const persisted = formatChainOutputDiagnostic(badRecord.issues[0])
      expect(persisted).toEqual({ code: 'SCHEMA_INVALID', message: 'meta.<key>.count: 输出字段类型不符合协议要求。' })
      expect(JSON.stringify(persisted)).not.toContain('signed.example.com')
    }

    // 3. custom superRefine 报错回显敏感值时，持久化诊断仍保持受控文案
    const customParse = jsonOutputParser(z.strictObject({ url: z.string() }).superRefine((val, ctx) => {
      ctx.addIssue({ code: 'custom', path: ['url'], message: `bad value: ${val.url}` })
    }))
    const badCustom = customParse(JSON.stringify({ url: signedUrl }))
    expect(badCustom.ok).toBe(false)
    if (!badCustom.ok) {
      expect(badCustom.issues[0].repairMessage).toContain(signedUrl)
      const persisted = formatChainOutputDiagnostic(badCustom.issues[0])
      expect(persisted).toEqual({ code: 'SCHEMA_INVALID', message: 'url: 输出未通过结构校验规则。' })
      expect(JSON.stringify(persisted)).not.toContain('signed.example.com')
    }

    // 4. JSON 语法报错不回显原始输入片段，修复原文仍保留 V8 语法详情
    const badJson = parseJsonValue(signedUrl)
    expect(badJson.ok).toBe(false)
    if (!badJson.ok) {
      expect(badJson.issues[0]).toMatchObject({
        code: 'JSON_SYNTAX',
        path: '$',
        message: '输出不是合法的单段 JSON。',
      })
      expect(badJson.issues[0].repairMessage).toBeTruthy()
      const persisted = formatChainOutputDiagnostic(badJson.issues[0])
      expect(persisted).toEqual({ code: 'JSON_SYNTAX', message: '$: 输出不是合法的单段 JSON。' })
      expect(JSON.stringify(persisted)).not.toContain('https://')
      expect(JSON.stringify(persisted)).not.toContain('signed.example.com')
    }
  })
})
