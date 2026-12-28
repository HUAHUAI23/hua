import { describe, expect, it } from 'vitest'
import type { ConnectionSettingsView } from '@hua/connections/types'
import {
  AUTO_FORMAT, CUSTOM_FORMAT, addressHost, createDraft, draftOffer, editDraft, hasAdvancedError, isCustomized, isDraftDirty,
  modelChoices, uniqueName, validateDraft, vendorsFor, type ConnectionDraft,
} from '../src/client/connection-dialog-domain.ts'
import { seedream, seedreamPro, vendors } from './fixtures.client.ts'

const context = { vendors, defaultName: '默认名称' }
const saved: ConnectionSettingsView = {
  id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00001', kind: 'image', source: 'byok', vendor: 'volcengine', channel: 'relay',
  upstream: '中转 · relay.example.test · 图片', format: 'volcengine-ark', baseUrl: 'https://••••', models: [],
  weight: 1, enabled: false, health: 'healthy', healthScore: 1, credentialConfigured: true, maskedSecret: '••••abcd',
}

function draft(patch: Partial<ConnectionDraft> = {}, kind: ConnectionDraft['kind'] = 'image', vendor = 'volcengine'): ConnectionDraft {
  return { ...createDraft(vendors, kind, vendor), secret: 'sk-1', ...patch }
}

describe('new connections', () => {
  it('needs only the key on the official channel and takes the rest from the vendor list', () => {
    expect(validateDraft(draft(), context)).toEqual({
      ok: true,
      payload: {
        kind: 'image', source: 'byok', upstream: '默认名称', format: 'volcengine-ark', vendor: 'volcengine',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: [], weight: 1, enabled: true, secret: 'sk-1',
      },
    })
    expect(validateDraft(draft({ secret: ' ' }), context)).toEqual({ ok: false, errors: { secret: 'errorSecretRequired' } })
    expect(validateDraft(draft({ secret: '密钥 1' }), context)).toEqual({ ok: false, errors: { secret: 'errorSecretInvalid' } })
  })

  it('needs an address on the relay channel and switches to the format relays speak', () => {
    const relay = draft({ channel: 'relay' }, 'llm', 'openai')
    expect(validateDraft(relay, context)).toEqual({ ok: false, errors: { baseUrl: 'errorBaseUrlRequired' } })
    expect(validateDraft({ ...relay, baseUrl: ' https://relay.example.test/v1 ' }, context)).toMatchObject({
      payload: { format: 'openai-compatible', baseUrl: 'https://relay.example.test/v1' },
    })
    expect(validateDraft({ ...relay, channel: 'official', baseUrl: 'https://relay.example.test/v1' }, context)).toMatchObject({
      payload: { format: 'openai-responses', baseUrl: 'https://api.openai.com/v1' },
    })
  })

  it.each([
    ['image', 'ftp://relay.example.test', 'errorBaseUrlInvalid'],
    ['image', 'relay.example.test', 'errorBaseUrlInvalid'],
    ['image', 'https://user:pass@relay.example.test', 'errorBaseUrlInvalid'],
    ['image', 'https://relay.example.test/v1?key=1', 'errorBaseUrlInvalid'],
    ['image', 'http://127.0.0.1:8080/v1', undefined],
    ['image', 'http://[::1]:8080/v1', undefined],
    ['image', 'http://localhost:8080/v1', undefined],
    ['image', 'http://relay.example.test', 'errorBaseUrlHttpsOrLocal'],
    ['llm', 'http://relay.example.test/v1', 'errorBaseUrlHttpsOrLocal'],
    ['llm', 'http://127.0.0.1:11434/v1', undefined],
    ['llm', 'http://[::1]:11434/v1', undefined],
  ] as const)('checks the %s address %s', (kind, baseUrl, error) => {
    const result = validateDraft(draft({ channel: 'relay', baseUrl }, kind, 'openai'), context)
    expect(result.ok ? undefined : result.errors.baseUrl).toBe(error)
  })

  it('starts a service without an official address on the relay channel and asks for its models', () => {
    const compatible = draft({ baseUrl: 'https://relay.example.test/v1' }, 'llm', 'compatible')
    expect(compatible.channel).toBe('relay')
    const result = validateDraft(compatible, context)
    expect(result).toEqual({ ok: false, errors: { models: 'errorModelsRequired' } })
    expect(!result.ok && hasAdvancedError(result.errors, draftOffer(vendors, compatible))).toBe(false)
    expect(validateDraft({ ...compatible, models: ['qwen3-max'] }, context)).toMatchObject({ payload: { models: ['qwen3-max'] } })
  })

  it('offers only vendors that serve the use', () => {
    expect(vendorsFor(vendors, 'llm').map(vendor => vendor.id)).toEqual(['openai', 'compatible'])
    expect(vendorsFor(vendors, 'video').map(vendor => vendor.id)).toEqual(['volcengine'])
  })

  it('reuses the id of the first save', () => {
    expect(validateDraft(draft(), { ...context, savedId: 'saved' })).toMatchObject({
      payload: { id: 'saved', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
    })
  })
})

describe('saved connections', () => {
  const editing = { ...context, connection: saved, defaultName: saved.upstream }

  it('renames without a key or address and keeps a disabled connection disabled', () => {
    expect(validateDraft({ ...editDraft(vendors, saved), name: '我的方舟' }, editing)).toEqual({
      ok: true,
      payload: {
        id: saved.id, kind: 'image', source: 'byok', upstream: '我的方舟', format: 'volcengine-ark', vendor: 'volcengine',
        models: [], weight: 1, enabled: false,
      },
    })
    expect(validateDraft({ ...editDraft(vendors, saved), name: '' }, editing)).toMatchObject({ payload: { upstream: saved.upstream } })
  })

  it('asks for the key again when the address changes', () => {
    const moved = { ...editDraft(vendors, saved), baseUrl: 'https://other.example.test/v3' }
    expect(validateDraft(moved, editing)).toEqual({ ok: false, errors: { secret: 'errorSecretForNewAddress' } })
    expect(validateDraft({ ...moved, secret: 'sk-2' }, editing)).toMatchObject({ payload: { baseUrl: moved.baseUrl, secret: 'sk-2' } })
  })

  it('keeps an unlisted format and unknown vendor editable', () => {
    const custom = { ...saved, vendor: undefined, format: 'my-format', models: ['image/other/model'] }
    const { vendor: _vendor, ...connection } = custom
    const opened = editDraft(vendors, connection)
    expect(opened).toMatchObject({ vendor: '', format: CUSTOM_FORMAT, customFormat: 'my-format' })
    expect(validateDraft(opened, { ...editing, connection })).toMatchObject({ payload: { format: 'my-format', models: ['image/other/model'] } })
    expect(modelChoices(undefined, opened.models)).toEqual([{ id: 'image/other/model', name: 'image/other/model' }])
  })
})

describe('advanced settings', () => {
  const offer = draftOffer(vendors, draft())

  it('marks the section only when a value differs from its default', () => {
    expect(isCustomized(draft(), offer)).toBe(false)
    expect(isCustomized(draft({ aliases: { [seedream]: ' ' } }), offer)).toBe(false)
    for (const patch of [{ name: '我的方舟' }, { models: [seedream] }, { aliases: { [seedream]: 'x' } }, { weight: '2' }, { format: 'openai-images' }]) {
      expect(isCustomized(draft(patch), offer)).toBe(true)
    }
    expect(draft().format).toBe(AUTO_FORMAT)
  })

  it('saves the names of allowed models only and reports problems inside the section', () => {
    const aliases = { [seedream]: ' relay-seedream ', [seedreamPro]: 'relay-pro' }
    expect(validateDraft(draft({ aliases, models: [seedream] }), context)).toMatchObject({
      payload: { models: [seedream], modelAliases: { [seedream]: 'relay-seedream' } },
    })
    const broken = validateDraft(draft({ aliases: { [seedream]: 'a b' }, weight: '1.5', format: CUSTOM_FORMAT }), context)
    expect(broken).toEqual({
      ok: false,
      errors: { aliases: { [seedream]: 'errorAliasInvalid' }, weight: 'errorWeightInvalid', format: 'errorFormatRequired' },
    })
    expect(!broken.ok && hasAdvancedError(broken.errors, offer)).toBe(true)
    for (const weight of ['', '0', '-2', '1001', 'x']) {
      expect(validateDraft(draft({ weight }), context)).toEqual({ ok: false, errors: { weight: 'errorWeightInvalid' } })
    }
  })
})

it('asks before closing only when something was entered', () => {
  const opened = createDraft(vendors, 'image')
  expect(isDraftDirty(createDraft(vendors, 'llm', 'compatible'), opened)).toBe(false)
  expect(isDraftDirty({ ...opened, secret: 's' }, opened)).toBe(true)
})

it('numbers a generated name that is taken and reads the host of a typed address', () => {
  expect(uniqueName('a', [])).toBe('a')
  expect(uniqueName('a', ['a', 'a 2'])).toBe('a 3')
  expect(addressHost('https://relay.example.test/v1')).toBe('relay.example.test')
  expect(addressHost('relay')).toBe('')
})
