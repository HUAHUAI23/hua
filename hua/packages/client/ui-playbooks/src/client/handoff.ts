/** 交接要求随会话草稿保存，复制或发送时只输出可读文字。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { InputState, SessionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { DocumentIdSchema, ScriptIdSchema } from '@hua/contracts'
import { z } from 'zod'
import type { WritingHandoff } from '../types.ts'
import type { TranslateFn } from './locales.ts'

type HandoffInput = Pick<SessionInput, 'canInsertReferences' | 'addReferences' | 'notify' | 'focus'> & {
  readonly state: { getSnapshot(): Pick<InputState, 'occurrences'> }
}

const source = 'hua-writing-handoff'
const draft = z.strictObject({
  episode: z.int().positive().nullable(), documentId: DocumentIdSchema, version: z.int().positive(),
})
const part = z.strictObject({
  sessionId: z.string().min(1).transform(SessionId),
  scriptId: ScriptIdSchema,
  text: z.string().min(1),
  draft: draft.optional(),
})

function parse(ref: string) {
  try {
    return part.parse(JSON.parse(ref))
  } catch (error) {
    // 损坏的会话草稿不能作为普通制作要求发送。
    void error
    return undefined
  }
}

/**
 * @param ctx - 写作会话所在的客户端。
 * @param t - 输入框的本地化提示。
 * @param inputFor - 按会话读取输入框，防止切换作品后沿用旧输入。
 * @returns 向当前会话插入一组可撤销的定稿引用。
 */
export function registerHandoff(ctx: Context, t: TranslateFn, inputFor: (id: SessionId) => HandoffInput | undefined) {
  // 每次提交有独立的 signal。引用和附件全部就绪后，才按请求 ID 向 Host 确认。
  const selections = new WeakMap<AbortSignal, { sessionId: SessionId; handoff: WritingHandoff }>()
  ctx.on('conversation/submit-prompt', async ({ sessionId, requestId, signal }, next) => {
    const selection = selections.get(signal)
    if (!selection) return next()
    selections.delete(signal)
    if (selection.sessionId !== sessionId) throw new Error(t('handoffConfirm'))
    const confirmation = ctx.remote.writingContext.confirmHandoff(sessionId, requestId, selection.handoff, signal)
    try {
      const ready = await confirmation[Symbol.asyncIterator]().next().catch((cause: unknown) => {
        throw new Error(t('handoffConfirm'), { cause })
      })
      if (ready.done || !ready.value) throw new Error(t('handoffConfirm'))
      return await next()
    } finally {
      confirmation.dispose()
    }
  })
  ctx.inject(['inputTriggers'], scope => scope.effect(() => scope.inputTriggers.registerSource({
    trigger: '@', name: source, showGroupTitle: false,
    candidates: () => Promise.resolve([]),
    onPick: () => undefined,
    codec: {
      clipboardText: ref => parse(ref)?.text ?? '',
      serialize(ref, signal) {
        const piece = parse(ref)
        if (!piece) return Promise.reject(new Error(t('handoffConfirm')))
        const { sessionId, scriptId } = piece
        const refs = inputFor(sessionId)?.state.getSnapshot().occurrences.filter(item => item.source === source) ?? []
        if (!refs.some(item => item.ref === ref)) return Promise.reject(new Error(t('handoffConfirm')))
        if (piece.draft && refs[0]?.ref !== ref) return Promise.resolve(piece.text)
        const parts = refs.map(item => parse(item.ref))
        const header = parts[0]
        if (!header || (header.draft && header.draft.episode !== null)
          || parts.some((item, index) => item?.sessionId !== sessionId || item.scriptId !== scriptId || (index > 0 && !item.draft))) {
          return Promise.reject(new Error(t('handoffConfirm')))
        }
        // 输入框并行解析各引用。只由标题核对整组；任一失败都会保留原输入。
        const finalDrafts = parts.flatMap(item => item?.draft ? [item.draft] : [])
        selections.set(signal, { sessionId, handoff: { scriptId, finalDrafts, text: header.text } })
        return Promise.resolve(piece.text)
      },
    },
  }), 'hua-ui-playbooks: handoff'))

  return (sessionId: SessionId, handoff: WritingHandoff, labels: readonly string[]) => {
    const input = inputFor(sessionId)
    if (!input || !input.canInsertReferences()) return false
    if (input.state.getSnapshot().occurrences.some(item => item.source === source)) {
      input.notify('error', t('handoffConfirm'))
      return false
    }
    const single = handoff.finalDrafts[0]?.episode === null
    const inserted = input.addReferences(labels.map((label, index) => {
      const text = index === 0 ? handoff.text : label
      const ref = JSON.stringify({ sessionId, scriptId: handoff.scriptId, text, draft: handoff.finalDrafts[single ? 0 : index - 1] })
      return { source, label, ref, clipboardText: text }
    }))
    if (inserted) input.focus()
    return inserted
  }
}
