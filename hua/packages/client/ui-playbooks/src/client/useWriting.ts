/** 当前作品的写作运行：发起、停止、核对、采用与重写。链订阅只读，不派发生成。 */
import { useEffect, useState } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ChainOutcome, ChainSnapshot } from '@hua/chains/types'
import { uuidv7 } from '@hua/ids'
import type { Position, Quote, RequestId, RunView, ScriptView } from '@hua/playbooks/types'
import { extractUnpricedModel, mapPlaybookErrorKey } from './domain.ts'
import type { PlaybooksLocaleKey } from './locales.ts'
import { samePosition } from './progress.ts'
import type { PlaybooksActions } from './queries.ts'

/** 一次失败的操作，只在发生的位置显示。 */
export interface WritingFailure {
  readonly position: Position
  readonly key: PlaybooksLocaleKey
  /** 缺少价格的模型，存在时提供设置入口。 */
  readonly unpriced?: string | undefined
}

/** 焦点位置最近一次没有产出稿件的运行。 */
export interface StoppedRun {
  readonly state: 'failed' | 'interrupted' | 'cancelled'
  readonly code?: string | undefined
}

/** 写作状态与操作。 */
export interface Writing {
  readonly busy: boolean
  readonly failure: WritingFailure | undefined
  readonly stopped: StoppedRun | undefined
  readonly progress: { readonly completed: number, readonly total: number } | undefined
  /** 焦点位置待确认的完整候选稿。 */
  readonly candidate: string | undefined
  readonly usage: Quote['ceiling'] | undefined
  readonly disconnected: boolean
  readonly reconnect: () => void
  readonly dismiss: () => void
  readonly write: (request?: string) => Promise<boolean>
  readonly stop: () => void
  readonly check: () => void
  /** 采用候选稿，提供 next 时接着写该位置。 */
  readonly adopt: (next?: Position) => void
}

/** 链的完成状态在应用回执出现后不再是候选稿。 */
function candidateOf(snapshot: ChainSnapshot | undefined): string | undefined {
  const outcome = snapshot?.outcome
  if (snapshot?.run.status !== 'succeeded' || snapshot.run.application !== 'playbook') return undefined
  if (outcome?.status !== 'succeeded' || outcome.receipts.length > 0) return undefined
  return outcome.candidate.chain === 'screenplay' ? outcome.candidate.content : undefined
}

function isStopped(state: RunView['state'] | ChainOutcome['status'] | undefined): state is StoppedRun['state'] {
  return state === 'failed' || state === 'interrupted' || state === 'cancelled'
}

/**
 * @param options - 作品视图、画布主会话、Host 操作，以及写入后刷新和切换位置的回调。
 * @returns 焦点位置的写作状态与操作。
 */
export function useWriting({ actions, sessionId, view, reload, navigate }: {
  readonly actions: PlaybooksActions
  readonly sessionId: SessionId | undefined
  readonly view: ScriptView | undefined
  readonly reload: () => void
  readonly navigate: (position: Position) => void
}): Writing {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<WritingFailure>()
  const [last, setLast] = useState<RunView>()
  const [snapshot, setSnapshot] = useState<ChainSnapshot>()
  const [disconnected, setDisconnected] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const run = view?.activeRun ?? undefined
  // 作品可能先移除活动运行，保留它直到链送达终态。
  useEffect(() => { if (run) setLast(run) }, [run])
  const recent = last && last.scriptId === view?.id ? last : undefined
  const tracked = run ?? recent
  const chainId = tracked?.chainRunId
  const reviewing = run?.state === 'awaiting_checkpoint'

  useEffect(() => {
    setSnapshot(undefined)
    setDisconnected(false)
    if (!chainId || !sessionId) return
    const controller = new AbortController()
    const { signal } = controller
    const watch = async () => {
      for await (const item of actions.watchChain(sessionId, chainId, signal)) {
        if (signal.aborted) return
        setSnapshot(item)
        if (item.outcome) return
      }
      if (!signal.aborted) setDisconnected(true)
    }
    void watch().catch(() => { if (!signal.aborted) setDisconnected(true) })
    return () => { controller.abort() }
  }, [actions, chainId, sessionId, attempt, reviewing])

  const here = view !== undefined && tracked !== undefined && samePosition(tracked.position, view.focus)
  const chain = here && snapshot?.run.id === chainId ? snapshot : undefined
  const outcome = chain?.outcome ?? undefined
  // 链失败可能早于作品状态送达，以先到的终态为准。
  const state = isStopped(outcome?.status) ? outcome.status : run ? undefined : recent?.state
  const code = outcome && 'errorCode' in outcome ? outcome.errorCode : recent?.chainErrorCode

  async function submit(position: Position, operation: () => Promise<void>): Promise<boolean> {
    setBusy(true)
    setFailure(undefined)
    try {
      await operation()
      return true
    } catch (cause) {
      const unpriced = extractUnpricedModel(cause)
      setFailure({ position, unpriced, key: unpriced === undefined ? mapPlaybookErrorKey(cause) : 'writingPriceMissing' })
      return false
    } finally {
      setBusy(false)
      reload()
    }
  }

  async function start(target: ScriptView, position: Position, request?: string): Promise<void> {
    const quote = await actions.estimate({
      scriptId: target.id, expectedRevision: target.revision, ...position, ...(request && { authorRequest: request }),
    })
    setLast(await actions.run(quote.step, quote.id, brandString<RequestId>(uuidv7())))
  }

  return {
    busy,
    failure: failure && samePosition(failure.position, view?.focus) ? failure : undefined,
    stopped: here && isStopped(state) ? { state, code } : undefined,
    progress: run && chain ? chain.run.progress : undefined,
    candidate: reviewing ? candidateOf(chain) : undefined,
    usage: here ? outcome?.usage ?? tracked.usage : undefined,
    disconnected: here && disconnected,
    reconnect: () => { setAttempt(count => count + 1) },
    dismiss: () => { setFailure(undefined) },
    write: async request => {
      if (!view) return false
      return submit(view.focus, async () => {
        setLast(undefined)
        // 候选稿占用活动名额，重写前先放弃它。
        const target = run?.state === 'awaiting_checkpoint'
          ? await actions.decide({ scriptId: view.id, expectedRevision: view.revision }, run.id, 'reject') : view
        await start(target, view.focus, request)
      })
    },
    stop: () => { if (view && run) void submit(view.focus, async () => { setLast(await actions.cancel(run.id)) }) },
    check: () => { if (view && run) void submit(view.focus, async () => { setLast(await actions.reconcile(run.id)) }) },
    adopt: next => {
      if (!view || !run) return
      void submit(next ?? view.focus, async () => {
        const adopted = await actions.decide({ scriptId: view.id, expectedRevision: view.revision }, run.id, 'adopt')
        setLast(undefined)
        if (!next) return
        navigate(next)
        await start(adopted, next)
      })
    },
  }
}
