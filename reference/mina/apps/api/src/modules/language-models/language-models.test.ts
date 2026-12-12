/** The language-model catalogue: built-in models, administrators' edits, one default per relay. */
import { describe, expect, test } from 'bun:test'
import { relayDefaultModel, upstreamModelName } from '@mina/contracts/modules/language-models'

import type { AuthActor } from '../accounts/auth-context'
import { FakeLanguageModelsRepository } from '../../test/doubles/language-models/fake-language-models.repository'
import { LanguageModelsService } from './language-models.service'

const admin = { userId: 'admin', accountId: 'account', role: 'admin' } as unknown as AuthActor

const subject = (options: { now?: () => number } = {}) => {
  const repository = new FakeLanguageModelsRepository()
  return { repository, service: new LanguageModelsService(repository, options) }
}

describe('language-model catalogue', () => {
  test('new GPT models are available by official id and explicitly unsupported by 蘑菇云', async () => {
    const { service } = subject()
    const models = await service.listEnabled()
    for (const id of ['gpt-6.1-sol', 'gpt-6.1-luna', 'gpt-5.6-sol', 'gpt-5.6-luna']) {
      expect(models.find(model => model.id === id)).toMatchObject({ origin: 'builtin', vendor: 'OpenAI', relayNames: { mogu: null } })
      expect(upstreamModelName(models, 'mogu', id)).toBeNull()
      expect(upstreamModelName(models, 'custom', id)).toBe(id)
    }
  })
  test('starts from the built-in models, by official id, recommended ones first, and keeps an administrator’s edits', async () => {
    const { repository, service } = subject()
    const models = await service.list()
    expect(models.slice(0, 4).map(model => [model.id, model.pick ?? (model.defaultFor.includes('mogu') ? 'default' : undefined)]))
      .toEqual([['deepseek-flash', 'default'], ['qwen3.8-flash', 'value'], ['gpt-6-luna', 'allround'], ['kimi-k3', 'strongest']])
    expect(models.find(model => model.id === 'glm-5.3')).toMatchObject({ vision: false, origin: 'builtin' })
    // 蘑菇云 renames a few; the rest go out by their official id.
    expect(upstreamModelName(models, 'mogu', 'deepseek-flash')).toBe('deepseek-v4.1-flash')
    expect(upstreamModelName(models, 'mogu', 'claude-opus-5-5')).toBe('claude-opus-5-5-premium')
    expect(upstreamModelName(models, 'mogu', 'kimi-k3')).toBe('kimi-k3')
    expect(upstreamModelName(models, undefined, 'deepseek-flash')).toBe('deepseek-flash')
    expect(upstreamModelName(models, 'mogu', 'not-in-catalogue')).toBe('not-in-catalogue')
    expect(relayDefaultModel(models, 'mogu')).toBe('deepseek-flash')

    await service.update(admin, 'kimi-k3', { ...models.find(model => model.id === 'kimi-k3')!, note: '我们的说明' })
    // A restart writes the built-in models again, without touching what was edited.
    const again = new LanguageModelsService(repository)
    expect((await again.list()).find(model => model.id === 'kimi-k3')?.note).toBe('我们的说明')
  })

  test('a relay has one default, a model it does not offer is never sent to it, and a non-relay has no names', async () => {
    const { service } = subject()
    await service.create(admin, { id: 'my-model', displayName: 'My Model', relayNames: { mogu: 'my-model-relay' }, defaultFor: ['mogu'] })
    const models = await service.list()
    expect(relayDefaultModel(models, 'mogu')).toBe('my-model')
    expect(models.find(model => model.id === 'deepseek-flash')?.defaultFor).toEqual([])

    await service.update(admin, 'gpt-6-sol', { relayNames: { mogu: null } })
    expect(upstreamModelName(await service.catalog(), 'mogu', 'gpt-6-sol')).toBeNull()
    await expect(service.update(admin, 'gpt-6-sol', { relayNames: { mogu: null }, defaultFor: ['mogu'] })).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_INVALID' })
    await expect(service.update(admin, 'kimi-k3', { enabled: false, defaultFor: ['mogu'] })).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_INVALID' })
    await expect(service.update(admin, 'kimi-k3', { relayNames: { volcengine: 'x' } })).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_INVALID' })
    await expect(service.create(admin, { id: 'kimi-k3' })).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_EXISTS' })
  })

  test('built-in models are disabled, not deleted; added ones go; people only see enabled models, in order', async () => {
    const { service } = subject()
    await expect(service.delete(admin, 'glm-5.3')).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_BUILTIN' })
    await service.update(admin, 'glm-5.3', { vision: false, enabled: false })
    expect((await service.listEnabled()).some(model => model.id === 'glm-5.3')).toBe(false)
    await service.create(admin, { id: 'extra' })
    expect((await service.list()).at(-1)?.id).toBe('extra')
    await service.reorder(admin, ['extra', 'kimi-k3'])
    expect((await service.list()).slice(0, 3).map(model => model.id)).toEqual(['extra', 'kimi-k3', 'deepseek-flash'])
    await service.delete(admin, 'extra')
    expect((await service.list()).some(model => model.id === 'extra')).toBe(false)
    await expect(service.update(admin, 'missing', {})).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_NOT_FOUND' })
  })

  test('routing reads a cached catalogue that an edit refreshes at once', async () => {
    let now = 0
    const { repository, service } = subject({ now: () => now })
    const first = await service.catalog()
    expect(await service.catalog()).toBe(first)
    // Written behind its back (another replica): seen once the cache ages out.
    repository.rows.delete('qwen3.8-flash')
    expect((await service.catalog()).some(model => model.id === 'qwen3.8-flash')).toBe(true)
    now = 31_000
    expect((await service.catalog()).some(model => model.id === 'qwen3.8-flash')).toBe(false)
    await service.update(admin, 'kimi-k3', { note: 'fresh' })
    expect((await service.catalog()).find(model => model.id === 'kimi-k3')?.note).toBe('fresh')
  })
})
