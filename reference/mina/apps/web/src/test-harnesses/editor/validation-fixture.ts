import type { ScriptSessionMessage } from '@mina/contracts/modules/screenwriting'
import { ScriptCheckResultSchema } from '@mina/contracts/modules/screenwriting'

export const identityFinding = ScriptCheckResultSchema.parse({
  checkId: 'delivery.document.content.fixture', contractKey: 'document.content', category: 'structural', origin: 'system', effect: 'required', repair: 'none',
  status: 'fail', location: { documentId: 'doc-editor', docType: 'outline_package' }, messageKey: 'script.check.contract_failed', params: {},
  actual: 'empty', expected: 'nonempty document',
  evidence: [], fixes: [], inputHash: 'identity-fixture',
})
const patch = JSON.stringify({ docType: 'outline_package', documentId: `script_document_${'long_identifier_'.repeat(70)}` })
export const validationMessages: ScriptSessionMessage[] = [
  { id: 'user-long', accountId: 'account', sessionId: 'session-editor', createdAt: '2026-09-06T00:00:00.000Z', sequence: 2,
    kind: 'user_note', role: 'user', body: { type: 'text', text: `请同时处理以下校验问题：\n${patch}` } },
  { id: 'finding-long', accountId: 'account', sessionId: 'session-editor', createdAt: '2026-09-06T00:00:00.000Z', sequence: 1,
    kind: 'violation', role: 'agent', body: { type: 'violations', items: [{ code: 'document.content', severity: 'block', where: '/configuration',
      message: JSON.stringify(identityFinding), fixes: [{ label: 'Inspect', patch }, { label: 'Expected', patch: '[]' }] }] } },
]
