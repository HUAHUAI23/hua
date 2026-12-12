import { describe,expect,test } from 'bun:test'

import { FakeScreenwritingRepository } from '../../../test/doubles/screenwriting/fake-screenwriting.repository'
import type {
ScriptModelGateway,
ScriptStreamingModelInput,
ScriptStructuredModelInput,
} from '../capability/model-gateway'
import { ScriptDocumentsService } from './script-documents.service'

class SelectionGateway implements ScriptModelGateway {
  lastUser?: string
  lastLocale?: ScriptStreamingModelInput['outputLocale']
  constructor(private readonly replacement = 'quiet') {}

  async generateCreativeText(input: ScriptStreamingModelInput) {
    this.lastUser = input.user
    this.lastLocale = input.outputLocale
    return { usage: { cachedTokens: 0, completionTokens: 1, promptTokens: 1 }, value: this.replacement }
  }
  async extractStructuredData<T>(_input: ScriptStructuredModelInput<T>): Promise<never> { throw new Error('Creative selection must be plain text') }

}

const setup = async () => {
  const repository = new FakeScreenwritingRepository()
  await repository.createScript({
    accountId: 'account-a', id: 'script-a', locale: 'zh-Hans', timestamp: new Date().toISOString(), title: 'A',
  })
  const document = await repository.createDocument({
    accountId: 'account-a',
    content: '## A [sec_one]\nold\n## B [sec_two]\nkeep',
    docType: 'outline_package',
    id: 'doc-a',
    scriptId: 'script-a',
    timestamp: new Date().toISOString(),
    title: 'Outline',
    versionId: 'version-1',
  })
  return { document, repository, service: new ScriptDocumentsService(repository) }
}

describe('ScriptDocumentsService', () => {
  test('reversal previews without writing and appends undo/redo while preserving unrelated edits', async () => {
    const { document, repository, service } = await setup()
    const before = 'Alpha\nkeep\nOmega\n', after = 'Changed\nkeep\nOmega\n'
    await service.save({ accountId: 'account-a', documentId: document.id, expectedVersion: 1, content: before })
    await service.save({ accountId: 'account-a', documentId: document.id, expectedVersion: 2, content: after })
    await service.save({ accountId: 'account-a', documentId: document.id, expectedVersion: 3, content: 'Changed\nkeep\nManual ending\n' })
    const input = { source: { kind: 'versions' as const, fromVersion: 2, toVersion: 3 }, target: { kind: 'document' as const, expectedVersion: 4 }, direction: 'undo' as const, resolutions: {} }
    const preview = await service.reverseChange('account-a', 'user-a', document.id, input, false)
    expect(preview).toMatchObject({ content: 'Alpha\nkeep\nManual ending\n', unresolved: false })
    expect(repository.versions.get(document.id)).toHaveLength(4)
    const saved = await service.reverseChange('account-a', 'user-a', document.id, input, true)
    expect(saved.document).toMatchObject({ content: preview.content, changeKind: 'undo', version: 5 })
    await expect(service.reverseChange('account-a', 'user-a', document.id, input, true)).rejects.toMatchObject({ code: 'SCRIPT_DOCUMENT_VERSION_CONFLICT' })
    await expect(service.reverseChange('account-b', 'other', document.id, { ...input, target: { kind: 'document', expectedVersion: 5 } }, true)).rejects.toMatchObject({ status: 404 })
    const redone = await service.reverseChange('account-a', 'user-a', document.id, { ...input, direction: 'redo', target: { kind: 'document', expectedVersion: 5 } }, true)
    expect(redone.document).toMatchObject({ content: 'Changed\nkeep\nManual ending\n', changeKind: 'redo', version: 6 })
  })

  test('reversal cannot silently overwrite later edits in the same passage', async () => {
    const { document, repository, service } = await setup()
    await service.save({ accountId: 'account-a', documentId: document.id, expectedVersion: 1, content: 'original' })
    await service.save({ accountId: 'account-a', documentId: document.id, expectedVersion: 2, content: 'AI draft' })
    await service.save({ accountId: 'account-a', documentId: document.id, expectedVersion: 3, content: 'manual draft' })
    const input = { source: { kind: 'versions' as const, fromVersion: 2, toVersion: 3 }, target: { kind: 'document' as const, expectedVersion: 4 }, direction: 'undo' as const, resolutions: {} }
    const unresolved = await service.reverseChange('account-a', 'user-a', document.id, input, true)
    expect(unresolved.unresolved).toBe(true)
    expect(repository.versions.get(document.id)).toHaveLength(4)
    const resolutions = Object.fromEntries(unresolved.conflicts.map(conflict => [conflict.id, 'reversal' as const]))
    expect((await service.reverseChange('account-a', 'user-a', document.id, { ...input, resolutions }, true)).document?.content).toBe('original')
  })
  test('checkpoint preparation always uses the saved manuscript, ignoring legacy hunk exclusions', async () => {
    const { document, service } = await setup()
    const [proposal] = await service.proposeSections({ accountId: 'account-a', stepRunId: 'step-a',
      patches: [{ documentId: document.id, sectionId: 'sec_one', replacement: 'new draft' }] })
    const diff = computeProposalDiff(document.content, proposal!.proposedContent)
    const choices = Object.fromEntries(diff.hunks.map((hunk) => [hunk.id, 'pending' as const]))
    await service.updateProposalDecisions({ accountId: 'account-a', documentId: document.id, proposalId: proposal!.id, decisions: choices })
    expect((await service.prepareStepProposals('account-a', [proposal!.id])).pending[0]?.content).toBe(proposal!.proposedContent)
    await service.updateProposalDecisions({ accountId: 'account-a', documentId: document.id, proposalId: proposal!.id,
      decisions: Object.fromEntries(diff.hunks.map((hunk) => [hunk.id, 'rejected' as const])) })
    expect((await service.prepareStepProposals('account-a', [proposal!.id])).pending[0]?.content).toBe(proposal!.proposedContent)
  })
  for (const heading of [true, false]) test(`document selection supports ${heading ? 'heading renames' : 'cross-section revisions'} with freely editable formatting`, async () => {
    const { document, repository } = await setup()
    const start = heading ? document.content.indexOf('A') : document.content.indexOf('old')
    const end = heading ? start + 1 : document.content.length
    const replacement = heading ? 'Renamed' : 'new prose\n## Renamed B [sec_two]\nnew ending'
    const gateway = new SelectionGateway(replacement), service = new ScriptDocumentsService(repository, gateway)
    const payload = { mode: 'edit' as const, scope: 'document' as const, conversationId: 'selection-a', expectedDocumentVersion: 1, history: [], instruction: '修改',
      sectionContent: document.content, selection: { start, end }, target: { kind: 'document' as const } }
    expect((await service.assistSelection({ accountId: 'account-a', documentId: document.id, payload })).replacement).toBe(replacement)
    expect(JSON.parse(gateway.lastUser!).selectedText).toBe(document.content.slice(start, end))
    const unsafe = new ScriptDocumentsService(repository, new SelectionGateway(heading ? 'New [sec_bad]\n## Missing' : 'dropped the second section'))
    expect((await unsafe.assistSelection({ accountId: 'account-a', documentId: document.id, payload })).replacement).toBe(heading ? 'New [sec_bad]\n## Missing' : 'dropped the second section')
    expect((await service.get('account-a', document.id)).content).toBe(document.content)
    await expect(service.assistSelection({ accountId: 'account-a', documentId: document.id, payload: { ...payload, sectionContent: 'outdated document' } }))
      .rejects.toMatchObject({ code: 'SCRIPT_SELECTION_SOURCE_CONFLICT' })
  })
  test('applies a reviewed proposal merged onto the current document version', async () => {
    const { document, service } = await setup()
    const [proposal] = await service.proposeSections({ accountId: 'account-a', stepRunId: 'step-a',
      patches: [{ documentId: document.id, sectionId: 'sec_one', replacement: document.content.replace('old', 'AI revision') }] })
    const diff = computeProposalDiff(document.content, proposal!.proposedContent)
    await service.updateProposalDecisions({ accountId: 'account-a', documentId: document.id, proposalId: proposal!.id,
      decisions: Object.fromEntries(diff.hunks.map((hunk) => [hunk.id, 'accepted' as const])) })
    await service.save({ accountId: 'account-a', documentId: document.id, expectedVersion: 1, content: document.content.replace('keep', 'manual B') })
    const result = await service.applyProposal({ accountId: 'account-a', documentId: document.id, proposalId: proposal!.id, expectedCurrentVersion: 2 })
    expect(result.outcome).toBe('applied')
    const current = await service.get('account-a', document.id)
    expect(current.version).toBe(3); expect(current.content).toContain('AI revision'); expect(current.content).toContain('manual B')
  })
  test('manual edits and restore append versions without deleting history', async () => {
    const { document, repository, service } = await setup()
    await repository.updateScript({
      accountId: 'account-a', scriptId: 'script-a', status: 'completed', timestamp: new Date().toISOString(),
    })
    const edited = await service.save({
      accountId: 'account-a', content: document.content.replace('old', 'manual'), documentId: document.id,
      expectedVersion: 1, userId: 'user-a',
    })
    expect(edited.version).toBe(2)
    const restored = await service.restore({
      accountId: 'account-a', documentId: document.id, expectedCurrentVersion: 2, sourceVersion: 1,
    })
    expect(restored).toMatchObject({ changeKind: 'restore', content: document.content, version: 3 })
    expect(repository.versions.get(document.id)).toHaveLength(3)
    expect(await repository.findScript('account-a', 'script-a')).toMatchObject({ status: 'drafting' })
  })

  test('records an applied AI passage rewrite as a selection version', async () => {
    const { document, service } = await setup()
    const edited = await service.save({
      accountId: 'account-a',
      changeKind: 'selection',
      content: document.content.replace('old', 'AI rewrite'),
      documentId: document.id,
      expectedVersion: 1,
      userId: 'user-a',
    })
    expect(edited).toMatchObject({ actorType: 'ai', changeKind: 'selection', version: 2 })
  })

  test('runs a selection conversation against the exact current section snapshot', async () => {
    const { document, repository } = await setup()
    const gateway = new SelectionGateway()
    const service = new ScriptDocumentsService(repository, gateway)
    const result = await service.assistSelection({
      accountId: 'account-a',
      documentId: document.id,
      payload: {
        conversationId: 'selection-a',
        expectedDocumentVersion: 1,
        history: [{ role: 'assistant', text: '可以。' }],
        instruction: '改得更克制', mode: 'edit',
        scope: 'document', sectionContent: document.content,
        sectionId: 'sec_one',
        selection: { start: document.content.indexOf('old'), end: document.content.indexOf('old') + 3 },
        target: { kind: 'document' },
      },
    })
    expect(result).toEqual({ reply: '', replacement: 'quiet' })
    expect(gateway.lastUser).toContain('"selectedText":"old"')
    // The selected prose is English, but the script's saved locale is Chinese.
    expect(gateway.lastLocale).toBe('zh-Hans')
    expect(gateway.lastUser).toContain('## B')
  })

  test('read-only selection questions cannot return an applicable replacement or write a version', async () => {
    const { document, repository } = await setup()
    const gateway = new SelectionGateway()
    const service = new ScriptDocumentsService(repository, gateway)
    const result = await service.assistSelection({
      accountId: 'account-a', documentId: document.id,
      payload: { mode: 'ask', conversationId: 'selection-a', expectedDocumentVersion: 1,
        history: [], instruction: '分析这段', scope: 'document', sectionContent: document.content, sectionId: 'sec_one',
        selection: { start: document.content.indexOf('old'), end: document.content.indexOf('old') + 3 }, target: { kind: 'document' } },
    })
    expect(result).toEqual({ reply: 'quiet' })
    expect((await service.get('account-a', document.id)).content).toBe(document.content)
    expect(repository.versions.get(document.id)).toHaveLength(1)
  })

  test('rejects a stale selection before invoking the model', async () => {
    const { document, repository } = await setup()
    const gateway = new SelectionGateway()
    const service = new ScriptDocumentsService(repository, gateway)
    await expect(service.assistSelection({
      accountId: 'account-a',
      documentId: document.id,
      payload: {
        conversationId: 'selection-a',
        expectedDocumentVersion: 1,
        history: [],
        instruction: '改写',
        sectionContent: 'stale',
        sectionId: 'sec_one',
        selection: { start: document.content.indexOf('old'), end: document.content.indexOf('old') + 3 },
        target: { kind: 'document' },
      },
    })).rejects.toMatchObject({ code: 'SCRIPT_SELECTION_SOURCE_CONFLICT' })
    expect(gateway.lastUser).toBeUndefined()
  })

  test('proposes the complete free document with multiple edited passages', async () => {
    const { document, service } = await setup()
    const proposals = await service.proposeSections({
      accountId: 'account-a',
      patches: [
        { documentId: document.id, replacement: document.content.replace('old', 'new A').replace('keep', 'new B'), sectionId: 'sec_body' },
      ],
      stepRunId: 'step-a',
    })
    expect(proposals).toHaveLength(1)
    expect(proposals[0]?.proposedContent).toContain('new A')
    expect(proposals[0]?.proposedContent).toContain('new B')
  })

  test('autosaves checkpoint edits inside the proposal without creating a document version', async () => {
    const { document, repository, service } = await setup()
    const [proposal] = await service.proposeSections({
      accountId: 'account-a',
      patches: [{ documentId: document.id, replacement: 'AI draft', sectionId: 'sec_one' }],
      stepRunId: 'step-a',
    })
    if (!proposal) throw new Error('proposal missing')
    await Bun.sleep(2)
    const saved = await service.saveProposalDraft({
      accountId: 'account-a',
      content: proposal.proposedContent.replace('AI draft', 'Writer draft'),
      documentId: document.id,
      expectedUpdatedAt: proposal.updatedAt,
      proposalId: proposal.id,
    })
    expect(saved.proposedContent).toContain('Writer draft')
    expect((await repository.findDocument('account-a', document.id))?.version).toBe(1)
    await expect(service.saveProposalDraft({
      accountId: 'account-a', content: `${saved.proposedContent}\nstale`, documentId: document.id,
      expectedUpdatedAt: proposal.updatedAt, proposalId: proposal.id,
    })).rejects.toMatchObject({ code: 'SCRIPT_DOCUMENT_PROPOSAL_EDIT_CONFLICT' })
  })

  test('applies all step proposals atomically and refuses the whole set on one stale base', async () => {
    const { document, repository, service } = await setup()
    const second = await repository.createDocument({
      accountId: 'account-a', content: '## C [sec_three]\nold C', docType: 'story_bible', id: 'doc-b',
      scriptId: 'script-a', timestamp: new Date().toISOString(), title: 'Bible', versionId: 'version-b1',
    })
    const proposals = await service.proposeSections({
      accountId: 'account-a',
      patches: [
        { documentId: document.id, replacement: 'new A', sectionId: 'sec_one' },
        { documentId: second.id, replacement: 'new C', sectionId: 'sec_three' },
      ],
      stepRunId: 'step-a',
    })
    await service.save({
      accountId: 'account-a', content: `${second.content}\nmanual`, documentId: second.id, expectedVersion: 1,
    })
    await expect(service.applyStepProposals('account-a', proposals.map((item) => item.id))).rejects.toMatchObject({
      code: 'SCRIPT_DOCUMENT_VERSION_CONFLICT',
    })
    expect((await service.get('account-a', document.id)).version).toBe(1)
    expect((await service.get('account-a', second.id)).version).toBe(2)
  })

  test('a saved AI manuscript can be adopted without any diff decisions', async () => {
    const { document, service } = await setup()
    const [proposal] = await service.proposeSections({ accountId: 'account-a', stepRunId: 'step-a',
      patches: [{ documentId: document.id, replacement: 'new A', sectionId: 'sec_one' }] })
    const applied = await service.applyProposal({ accountId: 'account-a', documentId: document.id,
      expectedCurrentVersion: 1, proposalId: proposal!.id })
    expect(applied.outcome).toBe('applied')
    expect((await service.get('account-a', document.id)).content).toBe(proposal!.proposedContent)
  })

  test('checkpoint adoption ignores legacy hunk decisions and saves the entire current draft', async () => {
    const { document, service } = await setup()
    const [proposal] = await service.proposeSections({
      accountId: 'account-a',
      patches: [
        { documentId: document.id, replacement: document.content.replace('old', 'new A').replace('keep', 'new B'), sectionId: 'sec_body' },
      ],
      stepRunId: 'step-a',
    })
    if (!proposal) throw new Error('proposal missing')
    const diff = computeProposalDiff(document.content, proposal.proposedContent)
    expect(diff.hunks.length).toBeGreaterThanOrEqual(2)
    await service.updateProposalDecisions({
      accountId: 'account-a',
      decisions: Object.fromEntries(diff.hunks.map((hunk, index) => [hunk.id, index === 0 ? 'accepted' : 'rejected'])),
      documentId: document.id,
      proposalId: proposal.id,
    })
    const [applied] = await service.applyStepProposals('account-a', [proposal.id])
    expect(applied?.content).toContain('new A')
    expect(applied?.content).toContain('new B')
    expect(applied?.content).toBe(proposal.proposedContent)
  })

  test('checkpoint confirmation accepts a proposal that was already applied during review', async () => {
    const { document, service } = await setup()
    const [proposal] = await service.proposeSections({
      accountId: 'account-a',
      patches: [{ documentId: document.id, replacement: 'new A', sectionId: 'sec_one' }],
      stepRunId: 'step-a',
    })
    if (!proposal) throw new Error('proposal missing')
    const diff = computeProposalDiff(document.content, proposal.proposedContent)
    await service.updateProposalDecisions({
      accountId: 'account-a',
      decisions: Object.fromEntries(diff.hunks.map((hunk) => [hunk.id, 'accepted' as const])),
      documentId: document.id,
      proposalId: proposal.id,
    })
    const first = await service.applyProposal({
      accountId: 'account-a', documentId: document.id, expectedCurrentVersion: 1, proposalId: proposal.id,
    })
    expect(first.outcome).toBe('applied')
    const [confirmed] = await service.applyStepProposals('account-a', [proposal.id])
    expect(confirmed?.version).toBe(2)
    expect(confirmed?.content).toContain('new A')
  })
})

const computeProposalDiff = (before: string, after: string) => {
  // The public history diff is version-to-version; review uses the same neutral algorithm.
  return requireNeutralDiff({ before, after, fromVersion: 1, toVersion: 2 })
}

import { computeDocumentDiff as requireNeutralDiff } from '@mina/contracts/modules/diff/document'

test('conversation revisions compare with the preceding draft and retain immutable edits before checkpoint adoption', async () => {
  const { document, service } = await setup()
  const firstText = document.content.replace('old', 'first AI draft')
  const [first] = await service.proposeSections({ accountId: 'account-a', stepRunId: 'step-a', patches: [{ documentId: document.id, sectionId: 'body', replacement: firstText }] })
  const edited = await service.saveProposalDraft({ accountId: 'account-a', documentId: document.id, proposalId: first!.id,
    expectedUpdatedAt: first!.updatedAt, content: firstText.replace('keep', 'selection edit'), changeKind: 'selection' })
  expect(edited.revisions).toHaveLength(2)
  expect(edited.revisions![0]).toMatchObject({ before: document.content, after: firstText, changeKind: 'ai' })
  expect(edited.revisions![1]).toMatchObject({ before: firstText, after: edited.proposedContent, changeKind: 'selection' })
  const next = await service.proposeCandidate({ accountId: 'account-a', documentId: document.id, stepRunId: 'step-b', baseVersion: 1,
    comparisonBaseContent: edited.proposedContent, content: edited.proposedContent.replace('first', 'second'), timestamp: new Date().toISOString() })
  expect(next.baseVersion).toBe(1)
  expect(next.revisions![0]!.before).toBe(edited.proposedContent)
  await service.rejectProposal('account-a', document.id, first!.id)
  const page = await service.proposalHistory('account-a', document.id, { limit: 1 })
  expect(page.items).toHaveLength(1)
  expect(page.nextCursor).toBeDefined()
  expect(page.items[0]).not.toHaveProperty('proposedContent')
  expect(page.items[0]!.revisions[0]).not.toHaveProperty('before')
  const other = await service.proposalHistory('account-a', document.id, { limit: 1, cursor: page.nextCursor! })
  expect(new Set([page.items[0]!.id, other.items[0]!.id]).size).toBe(2)
  await expect(service.proposalHistory('account-other', document.id, { limit: 10 })).rejects.toMatchObject({ code: 'SCRIPT_DOCUMENT_NOT_FOUND' })
  expect((await service.history('account-a', document.id, { limit: 10 })).items).toHaveLength(1)
  // A later draft must not mutate the card announcing the first generated draft.
  expect((await service.getProposal('account-a', document.id, first!.id)).revisions![0]!.after).toBe(firstText)
})
