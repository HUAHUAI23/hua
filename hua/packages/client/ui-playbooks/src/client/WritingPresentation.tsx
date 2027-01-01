/** 写作工作区按链运行关联通知与稿件。原始会话仍供模型和其他视图读取。 */
import { createContext, useCallback, useContext, useSyncExternalStore, type ReactNode } from 'react'
import type { ChatNode, ChatNodeKind, ChatNodeStore } from '@deepseek-ai/dsh-client-ui-chat/client'
import { writingReasons, type WritingReason, type ChainRunId } from '@hua/chains/types'
import type { Position, RunView, ScriptView } from '@hua/playbooks/types'
import { Button } from '@hua/ui-kit/client'
import { useQuery } from '@tanstack/react-query'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TranslateFn as DocumentCopy } from '@hua/ui-documents/client'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import { ChangeCard } from './ChangeCard.tsx'
import { selectionRule, selectionSuggestion } from './selectionMessage.tsx'
import type { PlaceStore } from './place.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

interface Results {
  readonly view: ScriptView
  readonly place: PlaceStore
  readonly actions: PlaybooksActions
  readonly sessionId: SessionId | undefined
  readonly documentCopy: DocumentCopy
  readonly t: TranslateFn
  readonly open: (position: Position) => void
}

/** 仅作品的嵌入会话提供稿件导航。 */
export const WritingResults = createContext<Results | undefined>(undefined)

/**
 * @param place - 只保存定位信息。
 * @param run - 运行帧或重启后读到的活动运行。
 * @param view - 用于将显示集号转换为永久集键。
 * @param turn - 写完时的最后一轮，首条消息前的稿件显示在引导页。
 */
export function rememberWriting(place: PlaceStore, run: Pick<RunView, 'scriptId' | 'chainRunId' | 'position' | 'state'>,
  view?: ScriptView, turn?: number) {
  const { chainRunId, scriptId, position } = run
  if (!chainRunId || view?.id !== scriptId) return
  const steps = place.read().writingSteps
  const known = steps?.[chainRunId]
  const ready = run.state === 'awaiting_checkpoint' || run.state === 'adopted' || run.state === 'rejected'
  if (known && (!ready || known.turn !== undefined)) return
  const episode = position.episode === null ? null : view.episodeKeys[position.episode - 1]
  if (episode === undefined) return
  const step = { ...position, episode, scriptId, ...(ready && { turn: turn ?? -1 }) }
  place.write({ writingSteps: { ...steps, [chainRunId]: step } })
}

/** @param place - 本机会话中的稿件位置。
 * @param view - 打开、重连或收到更新后读取的作品。
 * @param turn - 未收到完成帧时，将稿件放在当前最后一轮。
 */
export function recoverWriting(place: PlaceStore, view: ScriptView, turn?: number) {
  const steps = place.read().writingSteps
  const missing = view.writingHistory?.filter(item => steps?.[item.chainRunId]?.turn === undefined)
  if (!missing?.length) return
  const writingSteps = { ...steps }
  for (const { chainRunId, stageId, stepId, episodeKey } of missing) {
    writingSteps[chainRunId] = { scriptId: view.id, stageId, stepId, episode: episodeKey, turn: turn ?? -1 }
  }
  place.write({ writingSteps })
}

type Draft = NonNullable<ScriptView['writingHistory']>[number]

function draftSource(base: Draft['base'], t: TranslateFn) {
  if (!base) return t('blankDraft')
  if ('version' in base) return base.version
  return t(base.text === undefined ? 'previousCandidate' : 'editedCandidate')
}

function DraftResult({ results, draft }: { results: Results, draft: Draft }) {
  const { chainRunId: id, base } = draft
  const { view, actions, sessionId, t, documentCopy } = results
  const active = view.activeRun?.chainRunId === id
  const query = useQuery({
    queryKey: ['hua', 'playbooks', 'change', sessionId, id, active, base !== undefined],
    enabled: !!sessionId,
    queryFn: async () => {
      const read = async (key: ChainRunId) => {
        const outcome = sessionId && await actions.readChainOutcome(sessionId, key)
        if (outcome?.status !== 'succeeded' || outcome.candidate.chain !== 'screenplay') throw new Error('HUA_PLY_NOT_FOUND')
        return { content: outcome.candidate.content, receipt: outcome.receipts.find(item => item.kind === 'document') }
      }
      const { content, receipt } = await read(id)
      const before = !base ? '' : 'chainRunId' in base ? base.text ?? (await read(base.chainRunId)).content
        : (await actions.readDraft(base.documentId, base.version)).content
      const after = receipt ? (await actions.readDraft(receipt.documentId, receipt.version)).content : content
      return { before, after, applied: receipt?.version }
    },
  })
  const retry = useHandler(() => { void query.refetch() })
  const stage = view.method.stages.find(item => item.id === draft.stageId)
  const name = stage?.steps.find(item => item.id === draft.stepId)?.title ?? view.title
  const episode = draft.episodeKey === null ? 0 : view.episodeKeys.indexOf(draft.episodeKey) + 1
  const title = episode ? formatMessage(t('episodeNumberLabel'), { episode }) + ' · ' + name : name
  if (query.isError) return <div role="alert">{title} · {t('draftError')} <Button onClick={retry}>{t('retry')}</Button></div>
  if (!query.data) return null
  const { before, after, applied } = query.data
  return <ChangeCard from={draftSource(base, t)} to={applied ?? t('writingCandidate')} title={title} t={t} documentCopy={documentCopy} before={before} after={after}
    status={applied ? 'applied' : active ? undefined : 'discarded'} />
}

/** @param props - 空会话显示全部记录，有对话后按写完时的轮次显示。
 * @returns 按写作顺序排列的变更卡。
 */
export function WritingChanges({ turn }: { turn?: number }) {
  const results = useContext(WritingResults)
  if (!results?.sessionId) return null
  return <DraftResults results={results} turn={turn} />
}

function DraftResults({ results, turn }: { results: Results, turn: number | undefined }) {
  const { place, sessionId, actions, view } = results
  const steps = useSyncExternalStore(place.subscribe, () => place.read().writingSteps)
  const first = sessionId && actions.selectionConversation?.(sessionId)?.chat.getSnapshot()?.navigation.items()[0]?.turn
  return view.writingHistory?.map(draft => {
    const { chainRunId } = draft
    const saved = steps?.[chainRunId]?.turn ?? -1
    if (turn !== undefined && turn !== (saved < 0 ? first : saved)) return null
    return <DraftResult key={chainRunId} results={results} draft={draft} />
  })
}

function isWritingReason(key: string): key is WritingReason {
  return Object.hasOwn(writingReasons, key)
}

function notice(source: unknown) {
  if (!source || typeof source !== 'object' || !('kind' in source) || source.kind !== 'tool-jobs'
    || !('form' in source) || source.form !== 'notice' || !('summary' in source) || typeof source.summary !== 'string') return
  const auto = /^hua-playbook-auto-write playbook_auto_write (\S+) \[status: failed, (\w+) /.exec(source.summary)
  if (auto?.[1] && auto[2] && isWritingReason(auto[2])) return { id: auto[1], key: auto[2], auto: true }
  const match = /^hua-chain screenplay (\S+) \[status: (completed|failed|killed)(?:, ([^\]]+))?(?:\]|…)$/.exec(source.summary)
  if (!match) return
  const [, id, status, detail] = match
  if (!id) return
  const reason = detail?.split(' ', 1)[0]
  const key = status !== 'failed' ? undefined
    : reason && isWritingReason(reason) ? reason
    : detail?.includes('interru') ? 'writeInterrupted'
    : detail?.includes('unknown') || detail === 'HUA_CHAIN_OUTCOME_UNKNOWN' ? 'writeUnknown' : 'writeFailed'
  return { id, key, auto: false } as const
}

function ResultCard({ results: { view, place, t, open }, result }: {
  readonly results: Results
  readonly result: { readonly id: string, readonly auto: boolean, readonly key: NonNullable<ReturnType<typeof notice>>['key'] & string }
}) {
  const stored = result.auto ? undefined : place.read().writingSteps?.[result.id]
  const saved = stored?.scriptId === view.id ? stored : undefined
  const episode = saved?.episode == null ? null : view.episodeKeys.indexOf(saved.episode) + 1
  const position = view.activeRun?.chainRunId === result.id ? view.activeRun.position
    : saved && episode !== 0 ? { stageId: saved.stageId, stepId: saved.stepId, episode } : undefined
  const stage = view.method.stages.find(item => item.id === position?.stageId)
  const step = stage?.steps.find(item => item.id === position?.stepId)
  const openDraft = useHandler(() => { if (position) open(position) })
  return (
    <section className={styles.card} aria-label={t('writingResult')}>
      <div className={styles.cardRow}>
        <strong className={styles.resultStep}>
          {position?.episode ? formatMessage(t('episodeNumberLabel'), { episode: position.episode }) + ' · ' : ''}
          {step?.title ?? t(result.auto ? 'autoWriteLabel' : 'writingResult')}
        </strong>
        <span className={styles.resultReason}>{t(result.key)}</span>
        {step && <Button variant="ghost" onClick={openDraft}>{t('cardSee')}</Button>}
      </div>
    </section>
  )
}

function useRows<K extends ChatNodeKind>(nodes: ChatNodeStore, turn: number, kind: K) {
  const source = nodes.turnDataSource(turn, kind)
  const subscribe = useCallback((listener: () => void) => source.subscribe(listener), [source])
  return useSyncExternalStore(subscribe, () => source.getSnapshot())
}

function SelectionResult({ results, turn, title, before, after }: {
  results: Results, turn: number, title: string, before: string, after: string
}) {
  const { place, sessionId, t, documentCopy } = results
  const key = sessionId ? sessionId + ':' + String(turn) : ''
  const decision = useSyncExternalStore(place.subscribe, () => place.read().selectionResults?.[key])
  const suggestion = useSyncExternalStore(place.subscribe, () => {
    if (decision) return decision.version - 1
    for (const review of Object.values(place.read().reviews ?? {})) {
      const index = review.resultKeys?.indexOf(key)
      if (index !== undefined && index >= 0) return index + 1
    }
    return undefined
  })
  const label = suggestion === undefined ? t('suggestionLabel') : t('suggestionLabel') + ' ' + String(suggestion)
  return <ChangeCard selection from={t('sourceText')} to={label}
    title={title} before={before} after={after} status={decision?.status} t={t} documentCopy={documentCopy} />
}

function Reply({ nodes, turn, children, results, node }: {
  nodes: ChatNodeStore, turn: number, children: ReactNode, results: Results, node: ChatNode
}) {
  const triggers = useRows(nodes, turn, 'turn-trigger')
  const users = useRows(nodes, turn, 'user')
  const steering = useRows(nodes, turn, 'steering')
  const context = useRows(nodes, turn, 'context')
  const tools = useRows(nodes, turn, 'tool-call')
  const tails = useRows(nodes, turn, 'turn-tail')
  const closing = tails[0]?.closing
  if (node.kind === 'assistant-step' && closing?.status === 'settled' && closing.step === node.data.step) {
    const user = steering.at(-1) ?? users.at(-1)
    const block = user?.content.find(item => item.type === 'text')
    const request = block && selectionRule.match(block.text, 0)?.data
    if (request && request.intent !== 'ask') {
      const reply = closing.blocks.map(item => item.kind === 'text' ? item.text : '').join('').trim()
      const result = selectionSuggestion(request, reply)
      if (result.kind === 'unchanged') return null
      if (result.kind === 'suggestion') return <SelectionResult results={results} turn={turn} title={request.title} before={request.original} after={result.text} />
    }
  }
  if (steering.length || tools.some(tool => tool.root.name !== 'check_task')) return children
  if (users.length || !triggers.length) return children
  // 独立的失败通知已经给出原因。核对任务后生成的说明不再重复展示。
  if (tools.length && !triggers.every(item => notice(item.source)?.key)) return children
  return triggers.every(item => notice(item.source))
    && !context.some(item => item.form === 'notice' && !notice(item.source)) ? null : children
}

/**
 * @param props - 聊天节点及默认渲染内容。
 * @returns 写作结果和选段建议。只由写作通知唤起的轮次收起重复回复。
 */
export function WritingPresentation({ node, nodes, children }: { node: ChatNode, nodes: ChatNodeStore, children: ReactNode }) {
  const results = useContext(WritingResults)
  if (!results) return children
  if (node.kind === 'turn-trigger' || node.kind === 'context') {
    const result = notice(node.data.source)
    if (!result) return children
    const { id, key } = result
    if (key) return <ResultCard results={results} result={{ id, key, auto: result.auto }} />
    // 成功记录按链运行统一显示在轮次末尾，通知与运行帧的到达顺序不影响卡片数。
    return null
  }
  const { location } = node
  if (location.kind !== 'turn' && location.kind !== 'step') return children
  const turn = location.turn.turn
  return <>
    <Reply nodes={nodes} node={node} results={results} turn={turn}>{children}</Reply>
    {node.kind === 'turn-tail' && <WritingChanges turn={turn} />}
  </>
}
