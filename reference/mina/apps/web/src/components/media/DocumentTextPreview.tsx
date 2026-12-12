import * as uiMessages from '@mina/i18n/messages'
import type { ExtractedDocument } from '@mina/contracts/modules/media/document-text'
import { useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Button } from '@mina/ui/components/button'
import { useI18n } from '../../app/i18n-provider'

export function DocumentTextPreview({ name, document, loadDocument, open, onOpenChange }: {
  name: string
  document?: ExtractedDocument | undefined
  loadDocument?: ((signal: AbortSignal) => Promise<ExtractedDocument>) | undefined
  open: boolean
  onOpenChange(open: boolean): void
}) {
  const zh = useI18n().locale === 'zh-Hans'
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent aria-describedby={undefined} className="flex h-[80dvh] flex-col overflow-hidden sm:max-w-3xl">
      <DialogHeader><DialogTitle className="break-words pr-5">{name}</DialogTitle></DialogHeader>
      {document ? <DocumentContents document={document} zh={zh} />
        : open && loadDocument ? <FetchedDocumentContents loadDocument={loadDocument} zh={zh} /> : null}
    </DialogContent>
  </Dialog>
}

function DocumentContents({ document, zh }: { document: ExtractedDocument; zh: boolean }) {
  return <>
    <p className="text-xs text-muted-foreground">{uiMessages.ui_extracted_text({}, { locale: zh ? "zh-Hans" : "en" })} · {document.text.length}</p>
    <div className="min-h-0 flex-1 select-text overflow-y-auto whitespace-pre-wrap break-words text-caption leading-6">{document.text}</div>
  </>
}

function FetchedDocumentContents({ loadDocument, zh }: { loadDocument: (signal: AbortSignal) => Promise<ExtractedDocument>; zh: boolean }) {
  const [result, setResult] = useState<{ loader: typeof loadDocument; document?: ExtractedDocument; failed?: boolean }>()
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setResult(undefined)
    const timeout = setTimeout(() => {
      controller.abort()
      if (active) setResult({ loader: loadDocument, failed: true })
    }, 15_000)
    void Promise.resolve().then(() => loadDocument(controller.signal)).then(document => {
      if (active && !controller.signal.aborted) setResult({ loader: loadDocument, document })
    }, () => { if (active) setResult({ loader: loadDocument, failed: true }) }).finally(() => clearTimeout(timeout))
    return () => { active = false; clearTimeout(timeout); controller.abort() }
  }, [loadDocument, retry])
  const current = result?.loader === loadDocument ? result : undefined
  if (current?.document) return <DocumentContents document={current.document} zh={zh} />
  if (current?.failed) return <div role="alert" className="text-sm">
    <p>{uiMessages.ui_could_not_load_attachment_text_please_try_again({}, { locale: zh ? "zh-Hans" : "en" })}</p>
    <Button variant="outline" onClick={() => setRetry(value => value + 1)}>{uiMessages.canvas_assets_retry({}, { locale: zh ? "zh-Hans" : "en" })}</Button>
  </div>
  return <p role="status" className="text-sm">{uiMessages.ui_loading({}, { locale: zh ? "zh-Hans" : "en" })}</p>
}
