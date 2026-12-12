import { useRef, useState } from 'react'
import { Download, FileUp, Loader2 } from 'lucide-react'
import { StyleLibraryImportSchema, type StyleLibraryImport } from '@mina/contracts/modules/style-library'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../app/i18n-provider'

const MAX_JSON_BYTES = 1024 * 1024
const example = {
  name: '水墨电影',
  summary: '低饱和水墨质感，留白构图，保留自然肤色。',
  imagePrompt: '水墨晕染，柔和侧光，克制的黑白灰层次。',
  videoPrompt: '缓慢运镜，稳定构图，自然的光影变化。',
  imageNegative: '', videoNegative: '', referenceNotes: [], coverUrl: '', previewUrls: [],
}

export function AdminStyleImportDialog({ onClose, onImport }: { onClose(): void; onImport(input: StyleLibraryImport): void }) {
  const m = useMessages()
  const fileInput = useRef<HTMLInputElement>(null)
  const [text, setText] = useState(''), [error, setError] = useState(''), [reading, setReading] = useState(false)
  const readFile = async (file: File) => {
    setError('')
    if (file.size > MAX_JSON_BYTES) { setError(m.admin_style_library_import_too_large()); return }
    setReading(true)
    try { setText(await file.text()) }
    catch { setError(m.admin_style_library_import_read_failed()) }
    finally { setReading(false) }
  }
  const downloadExample = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(example, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url; link.download = 'style-template.json'; link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1_000)
  }
  const submit = () => {
    if (new Blob([text]).size > MAX_JSON_BYTES) { setError(m.admin_style_library_import_too_large()); return }
    let json: unknown
    try { json = JSON.parse(text.replace(/^\uFEFF/, '')) }
    catch { setError(m.admin_style_library_import_invalid_json()); return }
    const result = StyleLibraryImportSchema.safeParse(json)
    if (!result.success) {
      const fields = [...new Set(result.error.issues.flatMap(issue => issue.code === 'unrecognized_keys' ? issue.keys : [issue.path.join('.') || m.admin_style_library_import_root()]))].join(', ')
      setError(m.admin_style_library_import_invalid_fields({ fields })); return
    }
    onImport(result.data)
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="flex max-h-[calc(100dvh-2rem)] w-[min(720px,calc(100vw-2rem))] max-w-none flex-col overflow-hidden sm:max-w-none">
      <DialogHeader><DialogTitle>{m.admin_style_library_import()}</DialogTitle><DialogDescription>{m.admin_style_library_import_description()}</DialogDescription></DialogHeader>
      <div className="grid min-h-0 gap-3 overflow-y-auto py-1">
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={reading} onClick={() => fileInput.current?.click()}><FileUp aria-hidden />{m.admin_style_library_import_file()}</Button>
          <input ref={fileInput} className="sr-only" type="file" accept=".json,application/json" aria-label={m.admin_style_library_import_file()} disabled={reading} onChange={event => { const file = event.target.files?.[0]; if (file) void readFile(file); event.currentTarget.value = '' }} />
          <Button onClick={downloadExample} size="sm" variant="ghost"><Download aria-hidden />{m.admin_style_library_import_example()}</Button>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">{m.admin_style_library_import_format()}</p>
        <Textarea aria-label={m.admin_style_library_import_json()} aria-invalid={Boolean(error)} className="min-h-64 resize-y font-mono text-xs leading-5" disabled={reading} placeholder={JSON.stringify(example, null, 2)} spellCheck={false} value={text} onChange={event => { setText(event.target.value); setError('') }} />
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </div>
      <DialogFooter><Button variant="ghost" onClick={onClose}>{m.admin_style_library_cancel()}</Button><Button disabled={!text.trim() || reading} onClick={submit}>{reading ? <Loader2 aria-hidden className="animate-spin" /> : <FileUp aria-hidden />}{m.admin_style_library_import_review()}</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}
