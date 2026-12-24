// @vitest-environment jsdom
import type { ChatModelPriceEntry, LlmModelPriceView } from '@hua/connections/types'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  ModelPricesSection,
  createPriceDraft,
  createPriceFocus,
  en,
  filterPriceEntries,
  splitModelKey,
  validatePriceDraft,
  zh,
  type ModelPriceActions,
  type ModelsSettingsLocaleKey,
} from '../src/client/index.ts'

beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })
afterEach(() => { cleanup() })

const t = (key: ModelsSettingsLocaleKey): string => en[key]
const builtin = { currency: 'USD' as const, input: 2.5, output: 10, cacheRead: 1.25, cacheWrite: 2.5 }
const known: ChatModelPriceEntry = {
  provider: 'openai', model: 'gpt-4o', modelKey: 'openai/gpt-4o', providerName: 'OpenAI',
  builtin, effective: { ...builtin, source: 'builtin' },
}
const unknown: ChatModelPriceEntry = {
  provider: 'hua-1', model: 'vendor/relay-model', modelKey: 'hua-1/vendor/relay-model', providerName: 'My relay',
}

function userView(entry: ChatModelPriceEntry, input: number, output: number): LlmModelPriceView {
  const rates = { currency: 'CNY' as const, input, output, cacheRead: input, cacheWrite: input }
  return {
    provider: entry.provider, model: entry.model, modelKey: entry.modelKey,
    effective: { ...rates, source: 'user' },
    user: { ...rates, provider: entry.provider, model: entry.model, modelKey: entry.modelKey, updatedAt: 1 },
    ...(entry.builtin ? { builtin: entry.builtin } : {}),
  }
}

function actions(overrides: Partial<ModelPriceActions> = {}): ModelPriceActions {
  return {
    listChatModelPrices: vi.fn(async () => [known, unknown]),
    getModelPrice: vi.fn<ModelPriceActions['getModelPrice']>(async (provider, model) =>
      ({ provider, model, modelKey: `${provider}/${model}` })),
    saveModelPrice: vi.fn<ModelPriceActions['saveModelPrice']>(async input =>
      userView(input.model === known.model ? known : unknown, input.input, input.output)),
    removeModelPrice: vi.fn<ModelPriceActions['removeModelPrice']>(async () => known),
    ...overrides,
  }
}

function row(modelKey: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-model-key="${modelKey}"]`)
  if (!element) throw new Error(`missing price row ${modelKey}`)
  return element
}

function fill(scope: HTMLElement, label: string, value: string): void {
  fireEvent.change(within(scope).getByRole('textbox', { name: label }), { target: { value } })
}

describe('price drafts', () => {
  it('prefills the effective rates and requires input and output', () => {
    expect(createPriceDraft(known)).toEqual({ currency: 'USD', input: '2.5', output: '10', cacheRead: '1.25', cacheWrite: '2.5' })
    const blank = createPriceDraft(unknown)
    expect(blank.currency).toBe('CNY')
    expect(validatePriceDraft(unknown, blank)).toEqual({ ok: false, invalid: ['input', 'output'] })
    expect(validatePriceDraft(unknown, { ...blank, input: '-1', output: 'abc', cacheRead: 'NaN' }))
      .toEqual({ ok: false, invalid: ['input', 'output', 'cacheRead'] })
  })

  it('keeps an explicit zero and omits blank cache rates', () => {
    expect(validatePriceDraft(unknown, { ...createPriceDraft(unknown), input: '0', output: ' 0 ' })).toEqual({
      ok: true,
      value: { provider: 'hua-1', model: 'vendor/relay-model', currency: 'CNY', input: 0, output: 0 },
    })
  })

  it('filters by provider or model and splits keys whose model IDs contain slashes', () => {
    expect(filterPriceEntries([known, unknown], 'relay')).toEqual([unknown])
    expect(filterPriceEntries([known, unknown], 'OPENAI')).toEqual([known])
    expect(filterPriceEntries([known, unknown], ' ')).toHaveLength(2)
    expect(splitModelKey('hua-1/vendor/model', [])).toEqual({ provider: 'hua-1', model: 'vendor/model' })
    expect(splitModelKey('a/b/model', ['a', 'a/b'])).toEqual({ provider: 'a/b', model: 'model' })
    expect(splitModelKey('model-only', [])).toBeUndefined()
    expect(splitModelKey('provider/', [])).toBeUndefined()
  })
})

describe('ModelPricesSection', () => {
  it('shows each model with its source and the per-million unit', async () => {
    render(<ModelPricesSection actions={actions()} focus={createPriceFocus()} revision="" t={t} />)
    await screen.findByText('gpt-4o')
    expect(screen.getByText(en.priceSectionSubtitle)).toBeTruthy()
    expect(within(row('openai/gpt-4o')).getByText(en.priceSourceBuiltin)).toBeTruthy()
    expect(within(row('hua-1/vendor/relay-model')).getByText(en.priceSourceUnknown)).toBeTruthy()
    expect(within(row('openai/gpt-4o')).queryByRole('button', { name: en.priceRestore })).toBeNull()
  })

  it('saves a user price, then restores the built-in one', async () => {
    const calls = actions()
    render(<ModelPricesSection actions={calls} focus={createPriceFocus()} revision="" t={t} />)
    await screen.findByText('gpt-4o')
    fireEvent.click(within(row('openai/gpt-4o')).getByRole('button', { name: en.priceEdit }))
    fill(row('openai/gpt-4o'), en.priceInput, '3')
    fireEvent.change(within(row('openai/gpt-4o')).getByRole('combobox'), { target: { value: 'CNY' } })
    fireEvent.click(within(row('openai/gpt-4o')).getByRole('button', { name: en.priceSave }))
    await screen.findByText(en.priceSaved)
    expect(calls.saveModelPrice).toHaveBeenCalledWith({
      provider: 'openai', model: 'gpt-4o', currency: 'CNY', input: 3, output: 10, cacheRead: 1.25, cacheWrite: 2.5,
    })
    expect(within(row('openai/gpt-4o')).getByText(en.priceSourceUser)).toBeTruthy()

    fireEvent.click(within(row('openai/gpt-4o')).getByRole('button', { name: en.priceRestore }))
    await waitFor(() => { expect(within(row('openai/gpt-4o')).getByText(en.priceSourceBuiltin)).toBeTruthy() })
    expect(calls.removeModelPrice).toHaveBeenCalledWith('openai', 'gpt-4o')
  })

  it('rejects invalid rates and keeps the editor open when saving fails', async () => {
    const saveModelPrice = vi.fn(async () => { throw new Error('write failed') })
    render(<ModelPricesSection actions={actions({ saveModelPrice })} focus={createPriceFocus()} revision="" t={t} />)
    await screen.findByText('gpt-4o')
    const target = 'hua-1/vendor/relay-model'
    fireEvent.click(within(row(target)).getByRole('button', { name: en.priceAdd }))
    fireEvent.click(within(row(target)).getByRole('button', { name: en.priceSave }))
    expect(within(row(target)).getByText(en.priceInvalid)).toBeTruthy()
    expect(saveModelPrice).not.toHaveBeenCalled()
    fill(row(target), en.priceInput, '1')
    fill(row(target), en.priceOutput, '2')
    fireEvent.click(within(row(target)).getByRole('button', { name: en.priceSave }))
    await within(row(target)).findByText(en.priceSaveError)
    fireEvent.click(within(row(target)).getByRole('button', { name: en.priceCancel }))
    expect(within(row(target)).queryByRole('form')).toBeNull()
  })

  it('opens the editor of a linked model and consumes the request', async () => {
    const focus = createPriceFocus()
    focus.request('hua-1/vendor/relay-model')
    render(<ModelPricesSection actions={actions()} focus={focus} revision="" t={t} />)
    await screen.findByRole('form', { name: `${en.priceFormLabel} vendor/relay-model` })
    expect(focus.getSnapshot()).toBeUndefined()

    act(() => { focus.request('openai/gpt-4o') })
    await screen.findByRole('form', { name: `${en.priceFormLabel} gpt-4o` })
  })

  it('adds a row for a linked model no catalog lists', async () => {
    const calls = actions()
    const focus = createPriceFocus()
    focus.request('openai/unlisted')
    render(<ModelPricesSection actions={calls} focus={focus} revision="" t={t} />)
    await screen.findByRole('form', { name: `${en.priceFormLabel} unlisted` })
    expect(calls.getModelPrice).toHaveBeenCalledWith('openai', 'unlisted')
  })

  it('reports a list failure, retries, and renders Chinese copy', async () => {
    const listChatModelPrices = vi.fn<ModelPriceActions['listChatModelPrices']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue([])
    render(<ModelPricesSection actions={actions({ listChatModelPrices })} focus={createPriceFocus()} revision=""
      t={key => zh[key]} />)
    await screen.findByText(zh.priceLoadError)
    fireEvent.click(screen.getByRole('button', { name: zh.retry }))
    await screen.findByText(zh.priceEmpty)
  })
})
