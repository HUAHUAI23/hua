// 仅检查平台拥有的文档目标与内容完整性，不读取创作文本的结构或标记。
import type { ScriptCheckResult,ScriptDocumentType } from '@mina/contracts/modules/screenwriting'
import { checkHash,type ValidationContext,type ValidationDocument } from './core'

export const runScriptSystemContracts = (input: {
  context: ValidationContext
  targets: Array<{ documentId: string; docType: ScriptDocumentType; sectionId: string }>
  baseDocuments?: ValidationDocument[]
}): ScriptCheckResult[] => [...new Set(input.targets.map(target => target.documentId))].flatMap(id => {
  const targets = input.targets.filter(target => target.documentId === id)
  const document = input.context.documents.find(item => item.id === id)
  const identityValid = Boolean(document && targets.every(target => target.docType === document.docType))
  const nonempty = Boolean(document?.content.trim())
  const contractKey = !identityValid ? 'document.identity' : 'document.content'
  const failed = !identityValid || !nonempty
  return [{
    checkId: `integrity.${contractKey}.${checkHash(id).slice(0, 20)}`,
    contractKey, category: 'structural', origin: 'system', effect: 'required', repair: 'none',
    status: !identityValid ? 'error' : failed ? 'fail' : 'pass',
    ...(!identityValid ? { errorKind: 'dependency' as const } : {}),
    location: { documentId: id, docType: targets[0]!.docType,
      ...(document?.episodeNumber ? { episodeNumber: document.episodeNumber } : {}) },
    messageKey: failed ? 'script.integrity.incomplete' : 'script.integrity.ready',
    params: {}, actual: !identityValid ? 'missing_or_mismatched_target' : nonempty, expected: true,
    evidence: [], fixes: [], inputHash: checkHash({ accountId: input.context.accountId, targets, document }),
  } satisfies ScriptCheckResult]
})
