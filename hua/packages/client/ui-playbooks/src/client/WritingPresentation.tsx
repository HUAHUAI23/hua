/** 写作工作区按链运行关联通知与稿件。原始会话仍供模型和其他视图读取。 */
import { createContext, useCallback, useContext, useSyncExternalStore, type ReactNode } from 'react'
import type { ChatNode, ChatNodeKind, ChatNodeStore } from '@deepseek-ai/dsh-client-ui-chat/client'
import { writingReasons, type WritingReason } from '@hua/chains/types'
import type { Position, RunView, ScriptView } from '@hua/playbooks/types'
import { Button } from '@hua/ui-kit/client'
import { formatMessage, type TranslateFn } from './locales.ts'
import { selectionRule } from './selectionMessage.tsx'
import type { PlaceStore } from './place.ts'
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

function Reply({ nodes, turn, children, suggestion }: {
  nodes: ChatNodeStore, turn: number, children: ReactNode, suggestion: string | undefined
}) {
  const triggers = useRows(nodes, turn, 'turn-trigger')
  const users = useRows(nodes, turn, 'user')
  const steering = useRows(nodes, turn, 'steering')
  const context = useRows(nodes, turn, 'context')
  const tools = useRows(nodes, turn, 'tool-call')
  if (steering.length || tools.some(tool => tool.root.name !== 'check_task')) return children
  if (!tools.length && suggestion && users.length === 1 && users[0]?.content.length === 1) {
    const block = users[0].content[0]
    if (block?.type === 'text' && selectionRule.match(block.text, 0)?.data.intent === 'rewrite') {
      return <><div className={styles.muted}>{suggestion}</div>{children}</>
    }
  }
  if (users.length || !triggers.length) return children
  // 独立的失败通知已经给出原因。核对任务后生成的说明不再重复展示。
  if (tools.length && !triggers.every(item => notice(item.source)?.key)) return children
  return triggers.every(item => notice(item.source))
    && !context.some(item => item.form === 'notice' && !notice(item.source)) ? null : children
}

/**
 * @param props - 聊天节点及默认渲染内容。
 * @returns 没有写成的记录。写好的稿件由进度卡列出，写作通知单独唤起的轮次收起重复回复。
 */
export function WritingPresentation({ node, nodes, children }: { node: ChatNode, nodes: ChatNodeStore, children: ReactNode }) {
  const results = useContext(WritingResults)
  if (!results) return children
  if (node.kind === 'turn-trigger' || node.kind === 'context') {
    const result = notice(node.data.source)
    if (!result) return children
    const { id, key } = result
    return key ? <ResultCard results={results} result={{ id, key, auto: result.auto }} /> : null
  }
  const { location } = node
  if (location.kind !== 'turn' && location.kind !== 'step') return children
  const suggestion = node.kind === 'assistant-step' && node.data.status === 'settled'
    && node.data.blocks.some(block => block.kind === 'text' && block.text.trim())
    ? results.t('suggestionLabel') : undefined
  return <Reply nodes={nodes} turn={location.turn.turn} suggestion={suggestion}>{children}</Reply>
}
