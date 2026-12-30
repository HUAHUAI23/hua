import { expect, test } from 'bun:test'
import type { AgentPlanRecord } from '../../../repositories/agent-plans.repository'
import { imagePromptFingerprint, reusableImagePrompts } from './prompt-reuse'

test('only a parsed image prompt from the exact same work, inputs, caller and model can be reused', () => {
  const scope = { accountId: 'a', userId: 'u', threadId: 't', workflowId: 'w', variant: 'actor', view: 'portrait',
    source: 'description-v1', style: 'style-v1', system: 'system', context: 'person words', media: ['media-1'],
    model: 'model-v1', profile: 'image-v1', credential: 'key-v1' }
  const fingerprint = imagePromptFingerprint(scope)
  const plan = (status = 'planned', text = '{"prompt":"one face"}') => ({
    accountId: 'a', workflowId: 'w', chainKey: 'assets.extract',
    planGraph: { items: [{ status, identity: { kind: 'asset_variant' }, compilationFingerprint: fingerprint }] },
    items: [{ itemIndex: 0, generatedText: text }],
  }) as unknown as AgentPlanRecord
  const read = reusableImagePrompts(plan(), 'a', 'w')
  expect(read(fingerprint)?.value.prompt).toBe('one face')
  for (const key of Object.keys(scope)) expect(read(imagePromptFingerprint({ ...scope, [key]: 'changed' }))).toBeUndefined()
  expect(reusableImagePrompts(plan(), 'wrong', 'w')(fingerprint)).toBeUndefined()
  expect(reusableImagePrompts(plan(), 'a', 'another')(fingerprint)).toBeUndefined()
  expect(reusableImagePrompts(plan('failed'), 'a', 'w')(fingerprint)).toBeUndefined()
  expect(reusableImagePrompts(plan('planned', 'invalid'), 'a', 'w')(fingerprint)).toBeUndefined()
})
