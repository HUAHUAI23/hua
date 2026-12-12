import * as uiMessages from '@mina/i18n/messages'
import { useState } from 'react'
import { Check, Copy, Download, Loader2 } from 'lucide-react'
import { Streamdown } from 'streamdown'
import { Button } from '@mina/ui/components/button'
import { useI18n } from '../../../app/i18n-provider'
import { copyTextToClipboard } from '../../../lib/clipboard'
import { agentMarkdownSecurityProps } from '../../chat-core/domain/agent-markdown-security'

export function ScriptHistoryReader({ content, title, loading, error, onRetry }: {
  content: string | undefined
  title: string
  loading: boolean
  error: boolean
  onRetry(): void
}) {
  const { locale } = useI18n()
  const [copied, setCopied] = useState<string>()
  const [copyError, setCopyError] = useState(false)
  const copy = async () => {
    if (content === undefined) return
    try { await copyTextToClipboard(content); setCopied(content); setCopyError(false) }
    catch { setCopyError(true) }
  }
  const download = () => {
    if (content === undefined) return
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url; link.download = `${title.replace(/[\\/:*?"<>|]/g, '-')}.txt`; link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <section className="flex h-full min-h-0 min-w-0 flex-col" aria-label={uiMessages.ui_historical_manuscript({}, { locale })}>
    <header className="flex min-h-11 flex-none items-center gap-2 border-b border-border px-4 py-1">
      <h3 className="m-0 min-w-0 flex-1 break-words text-sm font-medium" title={title}>{title}</h3>
      <Button aria-label={uiMessages.studio_style_copy({}, { locale })} title={uiMessages.studio_style_copy({}, { locale })} size="icon" variant="ghost" disabled={content === undefined || loading || error} onClick={() => void copy()}>
        {copied !== undefined && copied === content ? <Check /> : <Copy />}
      </Button>
      <Button aria-label={uiMessages.ui_download_manuscript({}, { locale })} title={uiMessages.ui_download_manuscript({}, { locale })} size="icon" variant="ghost" disabled={content === undefined || loading || error} onClick={download}><Download /></Button>
    </header>
    {copyError ? <p role="alert" className="px-4 text-xs text-destructive">{uiMessages.ui_copy_failed_select_the_text_and_copy_it({}, { locale })}</p> : null}
    {error ? <div role="alert" className="grid justify-items-start gap-2 p-4 text-sm"><p>{uiMessages.ui_could_not_load_this_manuscript({}, { locale })}</p><Button variant="outline" onClick={onRetry}>{uiMessages.canvas_assets_retry({}, { locale })}</Button></div>
      : loading ? <div className="grid flex-1 place-items-center" role="status"><Loader2 className="size-4 motion-safe:animate-spin" aria-label={uiMessages.ui_loading_manuscript({}, { locale })} /></div>
        : content !== undefined ? <div key={title} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 sm:p-8"><div data-history-manuscript className="mx-auto max-w-[720px] select-text break-words text-caption leading-6 [overflow-wrap:anywhere] [&_h1]:text-[15px] [&_h2]:text-sm [&_h3]:text-caption [&_h4]:text-caption [&_h5]:text-caption [&_h6]:text-caption [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_p]:whitespace-pre-wrap [&_a]:text-foreground [&_a]:underline [&_hr]:border-border">
          <Streamdown {...agentMarkdownSecurityProps} mode="static" controls={false}>{content || uiMessages.ui_this_version_is_empty({}, { locale })}</Streamdown>
        </div></div>
          : <p className="p-4 text-sm text-muted-foreground">{uiMessages.ui_choose_a_confirmed_manuscript_2({}, { locale })}</p>}
  </section>
}
