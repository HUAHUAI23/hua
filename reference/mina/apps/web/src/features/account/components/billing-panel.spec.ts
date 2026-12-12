import { expect, test } from 'bun:test'
import type { BillingTransaction } from '@mina/contracts/modules/billing'

import { bindMessages } from '../../../lib/i18n-messages'
import {
  billingModelChoices,
  billingProviderChoices,
  billingTokensBrief,
  billingTransactionDetailLabel,
  billingTrendRangeLabel,
} from './billing/billing-domain'

const transaction = (patch: Partial<BillingTransaction> = {}): BillingTransaction => ({
  accountId: 'account_1',
  amount: -1,
  balanceAfter: 99,
  createdAt: '2026-06-18T08:00:00.000Z',
  currency: 'credit',
  description: 'Image generation charge',
  id: 'billing_txn_1',
  idempotencyKey: 'billing_txn_1',
  sourceType: 'task',
  status: 'succeeded',
  type: 'task_capture',
  ...patch,
})

test('billing transaction detail label uses localized structured dimensions instead of ledger description', () => {
  const messages = bindMessages('zh-Hans')
  const label = billingTransactionDetailLabel(
    transaction({
      billingMetric: 'image',
      description: 'Image generation charge',
      taskKind: 'image_generation',
    }),
    messages,
  )

  expect(label).toBe('图片用量，按张数计量')
  expect(label).not.toContain('Image generation charge')
})

test('billing transaction detail label falls back to localized source type when dimensions are absent', () => {
  const messages = bindMessages('zh-Hans')

  expect(billingTransactionDetailLabel(transaction({ sourceType: 'ai_call' }), messages)).toBe('AI 调用')
})

test('billing model filter picks from the models that spent, by name, within the chosen provider', () => {
  const messages = bindMessages('zh-Hans')
  const models = [
    { count: 3, model: 'doubao-seedance-2-0-260128', provider: 'volcengine', spent: 30, taskKind: 'video_generation' },
    { count: 9, inputTokens: 1200, model: 'deepseek-v4.1-flash', outputTokens: 300, provider: 'mina', spent: 2, taskKind: 'ai_chat' },
    { count: 1, model: 'doubao-seedance-2-0-260128', provider: 'volcengine', spent: 1, taskKind: 'image_generation' },
  ]
  const nameOf = (model: string) => (model === 'deepseek-v4.1-flash' ? 'DeepSeek V4.1 Flash' : model)

  expect(billingProviderChoices(models, '')).toEqual(['volcengine', 'mina'])
  expect(billingProviderChoices(models, 'openai')).toEqual(['volcengine', 'mina', 'openai'])
  expect(billingModelChoices(models, '', nameOf, messages).map((choice) => choice.value)).toEqual(['doubao-seedance-2-0-260128', 'deepseek-v4.1-flash'])
  // A spend row without a model name is not a choice: an empty value breaks the select.
  expect(billingModelChoices([...models, { ...models[0]!, model: '' }], '', nameOf, messages).map((choice) => choice.value)).toEqual(['doubao-seedance-2-0-260128', 'deepseek-v4.1-flash'])
  expect(billingModelChoices(models, 'mina', nameOf, messages)).toEqual([{ label: 'DeepSeek V4.1 Flash', note: `${messages.account_billing_task_kind_ai_chat()} · mina`, value: 'deepseek-v4.1-flash' }])
})

test('a language-model charge shows its input and output tokens in brief', () => {
  const messages = bindMessages('zh-Hans')
  const usage = transaction({ metadata: { inputTokens: 1200, outputTokens: 340 }, sourceType: 'ai_call', type: 'ai_usage' })

  expect(billingTokensBrief(usage, 'zh-Hans', messages)).toBe('输入 1,200 · 输出 340 Token')
  expect(billingTokensBrief(transaction(), 'zh-Hans', messages)).toBeUndefined()
})

test('billing trend range labels stay localized and independent from table filters', () => {
  const messages = bindMessages('zh-Hans')

  expect(billingTrendRangeLabel('7d', messages)).toBe('7 天')
  expect(billingTrendRangeLabel('30d', messages)).toBe('30 天')
  expect(billingTrendRangeLabel('3mo', messages)).toBe('3 个月')
})
