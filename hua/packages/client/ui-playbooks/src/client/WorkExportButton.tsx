/** 作品导出只下载已核对的快照，确认期间不重新取稿。 */
import { IconDownloadOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useCallback, useState } from 'react'
import type { ScriptSummary, WorkExport, WorkExportOptions } from '@hua/playbooks/types'
import { Button, Field, FormDialog, Notice, RadioCards } from '@hua/ui-kit/client'
import type { TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import { mapPlaybookErrorKey } from './domain.ts'

interface Props {
  readonly actions: PlaybooksActions
  readonly script: ScriptSummary
  readonly t: TranslateFn
}

/** @param props - 当前作品与工作台操作。 */
export function WorkExportButton({ actions, script, t }: Props) {
  const [open, setOpen] = useState(false)
  const [format, setFormat] = useState<WorkExportOptions['format']>('txt')
  const [range, setRange] = useState<WorkExportOptions['range']>('final')
  const [preview, setPreview] = useState<WorkExport>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const show = useCallback(() => { setOpen(true) }, [])
  const close = useCallback(() => {
    setOpen(false)
    setError(undefined)
    setPreview(undefined)
  }, [])
  const changeFormat = useCallback((value: WorkExportOptions['format']) => {
    setFormat(value)
    setPreview(undefined)
  }, [])
  const changeRange = useCallback((value: WorkExportOptions['range']) => {
    setRange(value)
    setPreview(undefined)
  }, [])
  const save = useCallback(async () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      const file = preview ?? await actions.exportWork(script.id, { format, range })
      if (!preview && file.warnings.length) {
        setPreview(file)
        return
      }
      const type = format === 'md' ? 'text/markdown' : 'text/plain'
      const url = URL.createObjectURL(new Blob([file.content], { type: type + ';charset=utf-8' }))
      try {
        const anchor = document.createElement('a')
        anchor.download = script.title.replaceAll(/[^\p{L}\p{N}._-]+/gu, '-') + '.' + format
        anchor.href = url
        anchor.click()
        close()
      } finally {
        URL.revokeObjectURL(url)
      }
    } catch (cause) {
      setError(t(mapPlaybookErrorKey(cause)))
    } finally {
      setBusy(false)
    }
  }, [actions, busy, close, format, preview, range, script.id, script.title, t])
  const submit = useCallback(() => { void save() }, [save])
  const reason = { pending: t('exportPending'), missing: t('exportMissing'), stale: t('exportStale') }
  return (
    <>
      <Button variant="ghost" onClick={show}><IconDownloadOutlineRegular aria-hidden="true" size={16} />{t('exportWork')}</Button>
      {open ? (
        <FormDialog busy={busy} error={error} onClose={close} onSubmit={submit} size="sm" t={t}
          testId="export-work" title={t('exportWork')} submitDisabled={preview?.content === ''}
          submitLabel={t(preview?.content ? 'exportContinue' : 'exportWork')}>
          <Field label={t('exportFormat')}>
            <RadioCards aria-label={t('exportFormat')} disabled={busy} layout="row" onChange={changeFormat}
              value={format} options={[{ value: 'txt', label: 'TXT' }, { value: 'md', label: 'Markdown' }]} />
          </Field>
          <Field label={t('exportRange')}>
            <RadioCards aria-label={t('exportRange')} disabled={busy} layout="row" onChange={changeRange}
              value={range} options={[{ value: 'final', label: t('exportFinal') }, { value: 'all', label: t('exportAll') }]} />
          </Field>
          {preview ? (
            <Notice tone="info">
              {t(preview.content ? 'exportWarning' : 'exportEmpty')}
              <ul>{preview.warnings.map((item, i) => <li key={i}>{item.title} · {reason[item.reason]}</li>)}</ul>
            </Notice>
          ) : null}
        </FormDialog>
      ) : null}
    </>
  )
}
