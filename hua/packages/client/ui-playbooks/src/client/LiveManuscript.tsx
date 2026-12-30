/** 正在写的稿件：正文逐段出现，读者向上翻看时停在原处。移植 mina DocumentPanel 的只读展示与字数。 */
import { useMemo } from 'react'
import { IconChevronDownOutlineRegular, MarkdownText, useClipboardCopy, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from '@hua/ui-kit/client'
import type { RunId, UnfinishedWriting } from '@hua/playbooks/types'
import { SelectionEditor } from './SelectionEditor.tsx'
import type { PlaceStore } from './place.ts'
import type { SelectionConversation } from './selection.ts'
import { useLiveWriting, type LiveWritingSource } from './liveWriting.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import { useFollowScroll } from './useFollowScroll.ts'
import styles from './workspace.module.css'

interface PassageProps {
  readonly place: PlaceStore
  readonly conversation: SelectionConversation | undefined
  readonly title: string
  readonly fontSize: number
  readonly t: TranslateFn
}

function useMarkdownLabels(t: TranslateFn): MarkdownLabels {
  return useMemo(() => ({
    code: { copyLabel: t('copyText'), copiedLabel: t('copiedText') }, footnotes: t('footnotes'),
  }), [t])
}

/**
 * @param props - 写作过程、运行和字号。
 * @returns 只读正文和字数，尚无正文时说明稍后会出现在这里。
 */
export function LiveManuscript({ source, runId, title, fontSize, t, place, conversation }: PassageProps & {
  readonly source: LiveWritingSource
  readonly runId: RunId
}) {
  const text = useLiveWriting(source, runId)?.text ?? ''
  const labels = useMarkdownLabels(t)
  const { container, following, onScroll, latest } = useFollowScroll<HTMLDivElement>(text)
  return (
    <>
      <div className={styles.live}>
        <div aria-label={title} className={styles.liveBody} data-testid="live-manuscript" onScroll={onScroll} ref={container} role="tabpanel"
          style={{ fontSize }} tabIndex={0}>
          {text ? <SelectionEditor identity={'live:' + runId} title={title} source={text} free={false} live disabled
            place={place} conversation={conversation} t={t}>
            <div className={styles.liveText} tabIndex={-1} data-manuscript-markdown="" data-writing="">
              <MarkdownText labels={labels} streaming text={text} />
            </div>
          </SelectionEditor>
            : <p className={styles.empty}>{t('liveEmpty')}</p>}
        </div>
        {following ? null : (
          <Button className={styles.latest ?? ''} onClick={latest}>
            <IconChevronDownOutlineRegular aria-hidden="true" size={14} />{t('liveLatest')}
          </Button>
        )}
      </div>
      <footer className={styles.manuscriptFooter}>
        {text ? <span className={styles.muted} data-testid="live-characters">{formatMessage(t('characters'), { count: text.length })}</span> : null}
      </footer>
    </>
  )
}

/**
 * @param props - 停下时保留的正文，以及回到正式稿的操作。
 * @returns 可复制、提问和逐处接受建议的未完成正文。
 */
export function UnfinishedManuscript({ unfinished, title, fontSize, onLeave, t, place, conversation, disabled, apply }: PassageProps & {
  readonly unfinished: UnfinishedWriting
  readonly disabled: boolean
  readonly apply: (text: string) => Promise<boolean>
  /** 没有其他稿件可看时省略。 */
  readonly onLeave?: (() => void) | undefined
}) {
  const { copied, onCopy } = useClipboardCopy(unfinished.text)
  const labels = useMarkdownLabels(t)
  return (
    <>
      <p className={styles.unfinishedHint} role="note">{t('unfinishedHint')}</p>
      <div aria-label={title} className={styles.liveBody} data-testid="unfinished-manuscript" role="tabpanel" style={{ fontSize }} tabIndex={0}>
        <SelectionEditor identity={'unfinished:' + unfinished.runId} title={title} source={unfinished.text} free={false}
          place={place} conversation={conversation} t={t} disabled={disabled} apply={apply}>
          <div className={styles.liveText} tabIndex={-1} data-manuscript-markdown="">
            <MarkdownText labels={labels} sourcePositions text={unfinished.text} />
          </div>
        </SelectionEditor>
      </div>
      <footer className={styles.manuscriptFooter}>
        <span className={styles.muted}>{formatMessage(t('characters'), { count: unfinished.text.length })}</span>
        <span className={styles.footerActions}>
          {onLeave ? <Button onClick={onLeave} variant="ghost">{t('unfinishedLeave')}</Button> : null}
          <Button onClick={onCopy} variant="ghost">{t(copied ? 'copiedText' : 'copyText')}</Button>
        </span>
      </footer>
    </>
  )
}
