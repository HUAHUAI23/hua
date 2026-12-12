import { describe, expect, test } from 'bun:test'

import { ScriptSessionMessageBodySchema } from '../src/modules/screenwriting/session.schemas'

describe('screenwriting session messages', () => {
  test('keeps historical proposal messages valid without artifact references', () => {
    expect(ScriptSessionMessageBodySchema.parse({
      proposalIds: ['proposal-a'],
      stepRunId: 'step-a',
      type: 'proposal',
    })).toMatchObject({ proposalIds: ['proposal-a'], type: 'proposal' })
  })

  test('parses document artifacts attached to a proposal message', () => {
    expect(ScriptSessionMessageBodySchema.parse({
      artifacts: [{
        documentId: 'document-a',
        docType: 'episode_screenplay',
        episodeNumber: 3,
        proposalId: 'proposal-a',
        sectionIds: ['sec_screenplay'],
      }],
      proposalIds: ['proposal-a'],
      stepRunId: 'step-a',
      type: 'proposal',
    })).toMatchObject({ artifacts: [{ documentId: 'document-a', episodeNumber: 3 }] })
  })
})
