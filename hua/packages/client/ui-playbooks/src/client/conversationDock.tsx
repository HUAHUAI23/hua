/** 把写作卡放进会话输入框上方，并向会话输入框写入文字。 */
import type { QuoteSummary } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { createContext, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'

/** 文字创作的会话容器带此属性，同一会话在画布中显示时不放写作卡。 */
export const WRITING_CONVERSATION = 'data-writing-conversation'

/** 当前显示的会话提供的位置与输入能力。 */
export interface ConversationTarget {
  readonly element: HTMLElement
  /** 空会话中用于显示阶段说明的容器。 */
  readonly introHost?: HTMLElement | null
  /** 仅在写作启动成功、输入未再变化时清空原稿。 */
  readonly takeDraft?: () => { text: string; clear: () => void; textOnly?: boolean }
  /** 斜杠行先由会话判定，未被命令接手时再交还选段。 */
  readonly submit?: PropsRuntime<'conversation.input.dock'>['inputActions']['submit']
  /** 追加到输入框，不覆盖已有内容。返回是否写入。 */
  readonly append: (text: string, summary: QuoteSummary) => boolean
}

/** 稿件选区只连接本作品的输入框。 */
export const PassageDock = createContext<{
  target: ConversationTarget | undefined
  fallback: HTMLElement | null
  setHint: (text: string | undefined) => void
} | undefined>(undefined)

/** 会话插槽与工作区之间的连接。 */
export interface ConversationDock {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => ConversationTarget | undefined
  readonly set: (target: ConversationTarget | undefined) => void
}

/** @returns 尚未连接会话的实例。 */
export function createConversationDock(): ConversationDock {
  let current: ConversationTarget | undefined
  const listeners = new Set<() => void>()
  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => current,
    set: target => {
      current = target
      for (const listener of listeners) listener()
    },
  }
}

/**
 * @param dock - 由插件创建的连接，测试中可省略。
 * @returns 当前可用的会话位置。
 */
export function useConversationTarget(dock: ConversationDock | undefined): ConversationTarget | undefined {
  return useSyncExternalStore(dock?.subscribe ?? noSubscription, dock?.getSnapshot ?? noTarget)
}

function noSubscription() {
  return () => {}
}

function noTarget() {
  return undefined
}

/**
 * `conversation.input.dock` 的条目，只登记位置，内容由工作区通过 portal 渲染。
 * @param props - 连接与当前会话的输入操作。
 * @returns 空容器。
 */
export function ConversationDockHost({ dock, inputActions, useInput, session }: {
  readonly dock: ConversationDock
} & Pick<PropsRuntime<'conversation.input.dock'>, 'inputActions' | 'useInput' | 'session'>) {
  const blank = session.blank && !session.running && !session.promptAttempted
  const host = useRef<HTMLDivElement>(null)
  const input = useInput(state => state)
  const latest = useRef({ input, inputActions })
  latest.current = { input, inputActions }
  useLayoutEffect(() => {
    const element = host.current
    const conversation = element?.closest<HTMLElement>(`[${WRITING_CONVERSATION}]`)
    if (!element || !conversation) return
    const target: ConversationTarget = {
      element,
      submit: onUnclaimed => { inputActions.submit(onUnclaimed) },
      introHost: blank ? element.closest<HTMLElement>('[data-conversation-scroll]') : null,
      takeDraft: () => {
        const { draft, draftRev } = latest.current.input
        return {
          text: draft.trim(),
          textOnly: !latest.current.input.attachmentIds.length && !latest.current.input.occurrences.length,
          clear: () => {
            const current = latest.current
            if (draft.trim() && current.input.draftRev === draftRev && current.input.phase === 'plain') {
              current.inputActions.setDraft('')
            }
          },
        }
      },
      append: (text, summary) => latest.current.inputActions.insertQuote(text, summary),
    }
    dock.set(target)
    return () => { if (dock.getSnapshot() === target) dock.set(undefined) }
  }, [dock, blank, inputActions])
  return <div ref={host} />
}
