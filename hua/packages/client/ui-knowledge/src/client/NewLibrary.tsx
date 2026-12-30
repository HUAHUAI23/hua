/** 新建知识库并预览封面。 */
import { type ChangeEvent, useRef, useState } from 'react'
import { Button, Field, FormDialog, KnowledgeCover, knowledgeCovers, TextInput } from '@hua/ui-kit/client'
import type { LibraryInput } from '@hua/knowledge/types'
import { useHandler } from './useHandler.ts'
import { dropped, type Source } from './import.ts'
import css from './knowledge.module.css'
import { errorCode, errorKey, type KnowledgeTranslate } from './types.ts'

// Host 的 cover 字段最多 4096 字节，WebP 数据地址仅含 ASCII。
async function thumbnail(file: File) {
  const image = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas unavailable')
    for (const width of [240, 180, 120, 80, 40]) {
      canvas.width = width
      canvas.height = Math.round(width * 38 / 30)
      const scale = Math.max(width / image.width, canvas.height / image.height)
      const w = image.width * scale
      const h = image.height * scale
      ctx.drawImage(image, (width - w) / 2, (canvas.height - h) / 2, w, h)
      for (const quality of [0.85, 0.55, 0.3]) {
        const data = canvas.toDataURL('image/webp', quality)
        if (data.startsWith('data:image/webp;') && data.length <= 4096) return data
      }
    }
    throw new Error('Image too large')
  } finally {
    image.close()
  }
}

/** 创建失败时保留已选封面和待导入的资料。 */
export function NewLibrary({ t, onClose, create }: {
  readonly t: KnowledgeTranslate
  readonly onClose: () => void
  readonly create: (input: LibraryInput, sources: readonly Source[]) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [cover, setCover] = useState<string>(knowledgeCovers[0] ?? 'valley')
  const [sources, setSources] = useState<Source[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const image = useRef<HTMLInputElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const changeName = useHandler((event: ChangeEvent<HTMLInputElement>) => { setName(event.currentTarget.value); setError(undefined) })
  const pickImage = useHandler(() => { image.current?.click() })
  const clearFiles = useHandler(() => { setSources([]) })
  const submit = useHandler(() => {
    if (!name.trim()) {
      setError(t('nameRequired'))
      return
    }
    setBusy(true)
    void create({ name: name.trim(), cover }, sources).catch((reason: unknown) => {
      const code = errorCode(reason)
      setError(t(code === 'knowledge/exists' ? 'duplicateLibrary' : code === 'knowledge/invalid-name' ? 'invalidLibrary' : errorKey(reason)))
      setBusy(false)
    })
  })
  return <FormDialog t={t} title={t('newLibrary')} onSubmit={submit} onClose={onClose} busy={busy} submitLabel={t('create')}
    dirty={!!name || !!sources.length || cover !== knowledgeCovers[0]} error={error}>
    <div className={css.createGrid}>
      <div className={css.preview}><KnowledgeCover cover={cover}/></div>
      <div className={css.fields}>
        <Field label={t('name')}>
          <TextInput data-modal-autofocus="" disabled={busy} maxLength={128} placeholder={t('example')} value={name}
            onChange={changeName}/>
        </Field>
        <fieldset className={css.covers} disabled={busy}>
          <legend>{t('cover')}</legend>
          {knowledgeCovers.map((key, index) => <label key={key}>
            <input type="radio" name="cover" checked={cover === key} aria-label={t('pattern', { index: index + 1 })}
              onChange={() => { setCover(key); setError(undefined) }}/>
            <KnowledgeCover cover={key}/>
          </label>)}
        </fieldset>
        <input hidden type="file" ref={image} accept="image/png,image/jpeg,image/webp" onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (!file) return
          setBusy(true)
          setError(undefined)
          void thumbnail(file).then(setCover, () => { setError(t('imageFailed')) }).finally(() => { setBusy(false) })
        }}/>
        <Button disabled={busy} onClick={pickImage}>{t('custom')}</Button>
        <input hidden multiple type="file" ref={files} accept=".md,.txt,.markdown" onChange={event => {
          const added = Array.from(event.currentTarget.files ?? [])
          setSources(items => [...items, ...added])
          event.currentTarget.value = ''
        }}/>
        <button type="button" className={css.drop} disabled={busy} onClick={() => { files.current?.click() }}
          onDragOver={event => { event.preventDefault() }} onDrop={event => {
            event.preventDefault()
            const added = dropped(event.dataTransfer)
            if (!busy) setSources(items => [...items, ...added])
          }}>{sources.length ? t('pending', { count: sources.length }) : t('dropNew')}</button>
        {!!sources.length && <Button disabled={busy} variant="ghost" onClick={clearFiles}>{t('clearFiles')}</Button>}
      </div>
    </div>
  </FormDialog>
}
