import { describe,expect,it } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ScriptDocumentSummary,ScriptSessionMessage,ScriptStepRunOutput } from '@mina/contracts/modules/screenwriting'

import { I18nProvider } from '../../../app/i18n-provider'
import { composeValidationRevision,groupSessionTurns,proposalArtifacts,SessionPanel,shouldRenderViolationMessage } from './SessionPanel'

const violationMessage = (stepRunId = 'step_final'): ScriptSessionMessage => ({
  accountId: 'account_a',
  body: {
    items: [{
      code: 'M05.ARCHETYPE_PARTS_INCOMPLETE',
      fixes: [
        { label: 'Keep', patch: 'archetype_parts: 残缺 / 契合 / 鸿沟' },
        { label: 'Change', patch: 'Choose another archetype' },
      ],
      message: 'Expected exactly three parts.',
      severity: 'block',
      where: '/sec_audience/archetype_parts',
    }],
    type: 'violations',
  },
  createdAt: '2026-09-04T00:00:00.000Z',
  id: `message_${stepRunId}`,
  kind: 'violation',
  role: 'agent',
  sequence: 1,
  sessionId: 'session_a',
  stepRunId,
})

describe('proposalArtifacts', () => {
  it('uses durable artifact references carried by new proposal messages', () => {
    const artifact = {
      docType: 'synopsis_package' as const,
      documentId: 'document_new',
      proposalId: 'proposal_new',
      sectionIds: ['synopsis_core' as const],
    }
    const body: Extract<ScriptSessionMessage['body'], { type: 'proposal' }> = {
      artifacts: [artifact],
      proposalIds: [artifact.proposalId],
      stepRunId: 'step_new',
      type: 'proposal',
    }

    expect(proposalArtifacts(body, [], [])).toEqual([artifact])
  })

  it('reconstructs artifact references for historical proposal messages', () => {
    const document: ScriptDocumentSummary = {
      accountId: 'account_a',
      actorType: 'ai',
      changeKind: 'ai',
      excerpt: '',
      hasContent: false,
      createdAt: '2026-09-03T00:00:00.000Z',
      docType: 'synopsis_package',
      id: 'document_old',
      scriptId: 'script_a',
      title: 'Synopsis',
      updatedAt: '2026-09-03T00:00:00.000Z',
      version: 1,
    }
    const output: ScriptStepRunOutput = {
      documentId: document.id,
      id: 'output_old',
      mode: 'replace',
      proposalId: 'proposal_old',
      sectionId: 'synopsis_core',
      status: 'pending',
      stepRunId: 'step_old',
    }
    const body: Extract<ScriptSessionMessage['body'], { type: 'proposal' }> = {
      proposalIds: [output.proposalId!],
      stepRunId: output.stepRunId,
      type: 'proposal',
    }

    expect(proposalArtifacts(body, [document], [output])).toEqual([{
      docType: 'synopsis_package',
      documentId: document.id,
      proposalId: output.proposalId,
      sectionIds: ['synopsis_core'],
    }])
  })
})

describe('validation history', () => {
  it('combines one selected repair per violation into one revision message', () => {
    expect(composeValidationRevision([
      { code: 'M12.SEQUENCES_INCOMPLETE', patch: '补齐十序列', where: '/sec_sequences' },
      { code: 'M13.EIGHT_ELEMENTS_INCOMPLETE', patch: '补齐八要素', where: '/sec_eight' },
    ], '保留现有故事设定。', '请同时处理以下校验问题：')).toBe([
      '请同时处理以下校验问题：',
      '- [M12.SEQUENCES_INCOMPLETE @ /sec_sequences] 补齐十序列',
      '- [M13.EIGHT_ELEMENTS_INCOMPLETE @ /sec_eight] 补齐八要素',
      '',
      '保留现有故事设定。',
    ].join('\n'))
  })

  it('keeps delivery errors visible', () => {
    expect(shouldRenderViolationMessage(violationMessage(), [])).toBe(true)
  })

  it('renders a persisted validation choice in the conversation transcript', () => {
    const html = renderToStaticMarkup(
      createElement(I18nProvider, undefined, createElement(SessionPanel, {
        documents: [],
        episodes: [],
        messages: [violationMessage()],
        onOpenArtifact: () => undefined,
        onSend: () => undefined,
        scriptId: 'script_a',
        status: 'blocked',
      })),
    )
    expect(html).toContain('M05.ARCHETYPE_PARTS_INCOMPLETE')
    expect(html).toContain('/sec_audience/archetype_parts')
    expect(html).toContain('archetype_parts: 残缺 / 契合 / 鸿沟')
  })
})


describe('conversation turns', () => {
  const message = (id: string, role: ScriptSessionMessage['role'], stepRunId: string): ScriptSessionMessage => ({
    ...violationMessage(stepRunId), id, kind: 'user_note', body: { type: 'text', text: id }, role,
  })
  it('groups one execution without merging author messages or different executions', () => {
    const entries = [message('draft', 'agent', 's1'), message('reply', 'agent', 's1'), message('request', 'user', 's1'),
      message('second', 'agent', 's2'), message('third', 'agent', 's3')]
    expect(groupSessionTurns(entries).map(turn => turn.map(item => item.id)))
      .toEqual([['draft', 'reply'], ['request'], ['second'], ['third']])
  })
  it('renders actual reply without step metadata or default suggestion controls', () => {
    const reply: ScriptSessionMessage = { ...message('reply', 'agent', 's1'), kind: 'step_report',
      body: { type: 'step_report', title: '隐藏的技术步骤', moduleKeys: ['M99'], status: 'succeeded',
        sections: [{ id: 'assistant_reply', title: '回复', content: '保留了结尾，调整了人物选择。' }] } }
    const html = renderToStaticMarkup(createElement(I18nProvider, undefined, createElement(SessionPanel, {
      documents: [], episodes: [], messages: [reply], onOpenArtifact() {}, onSend() {}, scriptId: 's1', status: 'awaiting_checkpoint',
    })))
    expect(html).toContain('保留了结尾，调整了人物选择。')
    expect(html).not.toContain('隐藏的技术步骤')
    expect(html).not.toContain('M99')
    expect(html).not.toContain('Writing suggestions')
    expect(html).not.toContain('Reply actions')
  })
})
