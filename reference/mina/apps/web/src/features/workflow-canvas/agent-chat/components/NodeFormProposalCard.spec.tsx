/** 验证节点表单提案卡的批量忽略与陈旧重生成入口。 */
import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ChatNodeFormProposalPart } from '@mina/contracts/modules/chat'

import { I18nProvider } from '../../../../app/i18n-provider'
import { NodeFormProposalProvider } from './node-form-proposal-context'
import { NodeFormProposalCard } from './NodeFormProposalCard'

if (!globalThis.navigator?.languages) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { language: 'en', languages: ['en'] },
  })
}

const part: ChatNodeFormProposalPart = {
  baseHash: 'nfs_00000001',
  changes: [{
    after: 'new prompt',
    before: 'old prompt',
    field: 'prompt',
    id: 'prompt',
    reason: 'Make the action clearer.',
  }],
  summary: 'Clarify motion',
  type: 'node_form_proposal',
}

describe('NodeFormProposalCard', () => {
  test('shows dismiss-all for pending changes', () => {
    const html = renderToStaticMarkup(
      <I18nProvider>
        <NodeFormProposalProvider value={{
          applyChanges: () => true,
          regenerate: () => undefined,
          regenerating: false,
          snapshot: {
            baseHash: 'nfs_00000001',
            kind: 'image_generation',
            mediaSlots: [],
            model: 'dev-image',
            params: {},
            prompt: 'old prompt',
            provider: 'dev',
            workflowId: 'workflow_1',
          },
        }}>
          <NodeFormProposalCard part={part} />
        </NodeFormProposalProvider>
      </I18nProvider>,
    )

    expect(html).toContain('Dismiss all')
    expect(html).toContain('Accept all')
  })

  test('offers one-click regeneration when the proposal is stale', () => {
    const html = renderToStaticMarkup(
      <I18nProvider>
        <NodeFormProposalProvider value={{
          applyChanges: () => true,
          regenerate: () => undefined,
          regenerating: false,
          snapshot: {
            baseHash: 'nfs_00000002',
            kind: 'image_generation',
            mediaSlots: [],
            model: 'dev-image',
            params: {},
            prompt: 'manually changed prompt',
            provider: 'dev',
            workflowId: 'workflow_1',
          },
        }}>
          <NodeFormProposalCard part={part} />
        </NodeFormProposalProvider>
      </I18nProvider>,
    )

    expect(html).toContain('Regenerate from latest values')
    expect(html).toContain('Form changed')
  })
})
