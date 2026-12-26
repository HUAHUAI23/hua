/** One human decision for one input on the selected application. No consent is stored on the handle. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import { z } from 'zod'
import { NativeError, type NativeClient } from './native-client.ts'
import type { CuaOperation } from './types.ts'
import { actionDisplay } from './locales.ts'

const target = z.object({ name: z.string(), secure: z.boolean() })
const manual = [
  /密码|口令|验证码|动态码|安全码|支付|付款|付费/u,
  /\b(?:password|passcode|passphrase|otp|pin|verification code|security code|one[- ]time code|pay|payment|checkout)\b/iu,
]
const sensitive = [
  /购买|订阅|下单|结算|充值|转账|汇款|发送|群发|发出|发布|发表|分享|提交|删除|移除|清空|清除|覆盖|替换|丢弃|废纸篓|回收站/u,
  /登[录陆]|账号|帐号|账户|授权|权限|允许|安装|卸载|上传|导出|外发/u,
  /buy|purchas|subscri|place.?order|top.?up|recharge|transfer|send|publish|share|post\b|submit/iu,
  /delete|remove|erase|empty|clear|overwrite|replace|discard|trash|recycle/iu,
  /log.?in|sign.?in|account|permission|authoriz|allow|install|upload|export/iu,
]
const sensitiveKey = /^(?:enter|return|numpadenter|delete|del|backspace|forwarddelete|space| |\r|\n)$/iu

function label(value: string): string {
  return value.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu, '').trim()
}

function targetParameters(method: string, params: Record<string, JsonValue>) {
  const fields: Record<string, JsonValue> = {}
  for (const key of ['appHandle', 'windowId', 'elementId', 'snapshotId', 'x', 'y', 'useSystemInput']) {
    const value = params[key]
    if (value !== undefined) fields[key] = value
  }
  if (method === 'toggleMouse') fields.pointer = true
  if (method === 'drag') Object.assign(fields, { x: params.toX, y: params.toY })
  return fields
}

/**
 * @param ctx Host with the human question service.
 * @param agent Calling Agent, including delegated calls.
 * @param application Name from native selection.
 * @param request Validated operation including optional user-facing purpose.
 * @param params Converted native coordinates and element references for this dispatch.
 * @param client Connection owning the selected application.
 * @param signal Application grant and caller lifetime.
 * @returns A final target check after approval, or no additional work for ordinary input.
 */
export async function prepareAction(ctx: Context, agent: Agent, application: string, request: CuaOperation,
  params: Record<string, JsonValue>, client: NativeClient, signal: AbortSignal) {
  const fields = targetParameters(request.method, params)
  const inspect = async (signal: AbortSignal) => {
    const result = target.safeParse(await client.request('inspectTarget', fields, signal))
    if (!result.success) throw new NativeError('NATIVE_PROTOCOL', 'Cannot verify the input target. No input was sent.')
    return result.data
  }
  const control = await inspect(signal)
  signal.throwIfAborted()
  const name = label(control.name)
  const purpose = 'confirmation' in request.params ? request.params.confirmation : undefined
  const action = label(purpose?.action ?? '')
  const object = label(purpose?.object ?? '')
  const key = 'key' in request.params ? request.params.key : ''
  const modifiers = 'modifiers' in request.params ? request.params.modifiers ?? [] : []
  if (control.secure || manual.some(pattern => [name, action, object].some(value => pattern.test(value)))) {
    throw new NativeError('MANUAL_INPUT_REQUIRED', 'Ask the user to enter passwords and verification codes or complete payment personally. Do not retry this input.')
  }
  const namedAction = request.method === 'performAction' ? request.params.action : ''
  const sendsReturn = request.method === 'typeText' && /[\r\n]/u.test(request.params.text)
  if (!purpose && name && !sensitive.some(pattern => pattern.test(name) || pattern.test(namedAction))
    && !sensitiveKey.test(key) && !(key && modifiers.length) && !sendsReturn) return

  const questions = ctx.get('userQuestions')
  if (!questions || agent.session.header.origin === 'subagent') {
    throw new NativeError('ACTION_APPROVAL_UNAVAILABLE', 'This action needs a human decision in the main conversation. No input was sent.')
  }
  const keys = [...modifiers, key].filter(Boolean).join('+')
  const input = label([request.method, namedAction, keys].filter(Boolean).join(' '))
  const point = typeof fields.x === 'number' && typeof fields.y === 'number' ? ` (${fields.x}, ${fields.y})` : ''
  const reference = typeof fields.elementId === 'string' ? ' #' + label(fields.elementId) : point
  const display = actionDisplay(label(application), input + reference, name, action, object)
  const approve = display.approve.en
  const id = 'cua-action'
  try {
    const result = await questions.ask({ agent, signal, questions: [{
      id, question: display.question.en, detail: display.detail.en,
      options: [{ label: approve }, { label: 'Deny' }],
      intent: { kind: 'approval', approve, reject: 'Deny', display, subject: { name: application } },
    }] })
    signal.throwIfAborted()
    const [answer] = result.answers
    if (result.answers.length !== 1 || answer?.id !== id || answer.custom?.trim()
      || answer.selected.length !== 1 || answer.selected[0] !== approve) {
      throw new NativeError('ACTION_DENIED', 'The user did not approve this action. No input was sent. Do not retry.')
    }
  } catch (error) {
    if (!(error instanceof UserQuestionError)) throw error
    throw new NativeError('ACTION_NOT_CONFIRMED', 'No human confirmation was received. No input was sent.', { cause: error })
  }
  return async (signal: AbortSignal) => {
    const current = await inspect(signal)
    if (current.secure || current.name !== control.name) {
      throw new NativeError('ACTION_TARGET_CHANGED', 'The control changed during approval. Read the current interface before requesting a new decision.')
    }
  }
}
