/** 写作工作区按链运行关联通知与稿件。原始会话仍供模型和其他视图读取。 */
import { createContext, useCallback, useContext, useSyncExternalStore, type ReactNode } from 'react'
import type { ChatNode, ChatNodeKind, ChatNodeStore } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { Position, RunView, ScriptView } from '@hua/playbooks/types'
import { Button } from '@hua/ui-kit/client'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { PlaceStore } from './place.ts'
import { samePosition } from './progress.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

interface Results {
  readonly view: ScriptView
  readonly place: PlaceStore
  readonly t: TranslateFn
  readonly open: (position: Position) => void
}

/** 仅作品的嵌入会话提供稿件导航。 */
export const WritingResults = createContext<Results | undefined>(undefined)

/**
 * @param place - 只保存位置，不保存通知正文或稿件。
 * @param run - 运行帧或重启后读到的活动运行。
 * @param view - 用于将显示集号转换为永久集键。
 */
export function rememberWriting(place: PlaceStore, run: Pick<RunView, 'scriptId' | 'chainRunId' | 'position'>, view?: ScriptView) {
  const { chainRunId, scriptId, position } = run
  const steps = place.read().writingSteps
  if (!chainRunId || steps?.[chainRunId] || view?.id !== scriptId) return
  const episode = position.episode === null ? null : view.episodeKeys[position.episode - 1]
  if (episode !== undefined) place.write({ writingSteps: { ...steps, [chainRunId]: { ...position, episode, scriptId } } })
}

function notice(source: unknown) {
  if (!source || typeof source !== 'object' || !('kind' in source) || source.kind !== 'tool-jobs'
    || !('form' in source) || source.form !== 'notice' || !('summary' in source) || typeof source.summary !== 'string') return
  // tool-jobs 将摘要限在 120 字符。两个 UUID 会让详情末尾和右括号被省略。
  const match = /^hua-chain screenplay (\S+) \[status: (completed|failed|killed)(?:, ([^\]]+))?(?:\]|…)$/.exec(source.summary)
  if (!match) return
  const [, id, status, detail] = match
  if (!id) return
  const key = status === 'completed' ? 'resultDone' : status === 'killed' ? 'resultCancelled'
    : detail === `${id} interrupted` || detail === `${id} interru` ? 'resultInterrupted'
    : detail === `${id} unknown` || detail === 'HUA_CHAIN_OUTCOME_UNKNOWN' ? 'resultUnknown' : 'resultFailed'
  return { id, key } as const
}

function ResultCard({ results: { view, place, t, open }, result }: {
  readonly results: Results
  readonly result: NonNullable<ReturnType<typeof notice>>
}) {
  const stored = place.read().writingSteps?.[result.id]
  const saved = stored?.scriptId === view.id ? stored : undefined
  const episode = saved?.episode == null ? null : view.episodeKeys.indexOf(saved.episode) + 1
  const position = view.activeRun?.chainRunId === result.id ? view.activeRun.position
    : saved && episode !== 0 ? { stageId: saved.stageId, stepId: saved.stepId, episode } : undefined
  const stage = view.method.stages.find(item => item.id === position?.stageId)
  const step = stage?.steps.find(item => item.id === position?.stepId)
  const openDraft = useHandler(() => { if (position) open(position) })
  const available = position && step && (view.activeRun?.chainRunId === result.id && view.activeRun.state === 'awaiting_checkpoint'
    || view.checkpoints.some(item => samePosition(item.position, position)))
  return (
    <section className={styles.card} aria-label={t('writingResult')}>
      <div className={styles.cardRow}>
        <strong className={styles.cardTitle}>
          {position?.episode ? formatMessage(t('episodeNumberLabel'), { episode: position.episode }) + ' · ' : ''}
          {step?.title ?? t('writingResult')}
        </strong>
        <span>{t(result.key)}</span>
        {available && <Button variant="ghost" onClick={openDraft}>{t('openManuscript')}</Button>}
      </div>
    </section>
  )
}

function useRows<K extends ChatNodeKind>(nodes: ChatNodeStore, turn: number, kind: K) {
  const source = nodes.turnDataSource(turn, kind)
  const subscribe = useCallback((listener: () => void) => source.subscribe(listener), [source])
  return useSyncExternalStore(subscribe, () => source.getSnapshot())
}

function Reply({ nodes, turn, children }: { nodes: ChatNodeStore, turn: number, children: ReactNode }) {
  const triggers = useRows(nodes, turn, 'turn-trigger')
  const users = useRows(nodes, turn, 'user')
  const steering = useRows(nodes, turn, 'steering')
  const context = useRows(nodes, turn, 'context')
  const tools = useRows(nodes, turn, 'tool-call')
  if (users.length || steering.length || tools.length || !triggers.length) return children
  return triggers.every(item => notice(item.source))
    && !context.some(item => item.form === 'notice' && !notice(item.source)) ? null : children
}

/**
 * @param props - 聊天节点及默认渲染内容。
 * @returns 写作通知卡。只在写作通知单独唤起的轮次收起重复回复。
 */
export function WritingPresentation({ node, nodes, children }: { node: ChatNode, nodes: ChatNodeStore, children: ReactNode }) {
  const results = useContext(WritingResults)
  if (!results) return children
  if (node.kind === 'turn-trigger' || node.kind === 'context') {
    const result = notice(node.data.source)
    return result ? <ResultCard results={results} result={result} /> : children
  }
  const { location } = node
  if (location.kind !== 'turn' && location.kind !== 'step') return children
  return <Reply nodes={nodes} turn={location.turn.turn}>{children}</Reply>
}
