/** 在库内管理引用，不改变资料和当前会话。 */
import { type MouseEvent, useState } from 'react'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from '@hua/ui-kit/client'
import type { CollectionId } from '@hua/knowledge/types'
import type { Workspace } from './LibraryHome.tsx'
import type { KnowledgePageProps } from './KnowledgePage.tsx'
import css from './knowledge.module.css'
import { errorKey } from './types.ts'
import { useHandler } from './useHandler.ts'

/** 只有 Host 写入成功后才刷新引用清单。 */
export function Workspaces({ projects, libraryId, actions, reload, t }: Pick<KnowledgePageProps, 'actions' | 't'> & {
  readonly projects: readonly Workspace[]
  readonly libraryId: CollectionId
  readonly reload: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string>()
  const used = projects.filter(project => project.libraries.has(libraryId))
  const available = projects.filter(project => !project.libraries.has(libraryId))
  const change = useHandler(async (project: Workspace, enabled: boolean) => {
    setOpen(false)
    setBusy(true)
    setError(undefined)
    try {
      await actions.reference(project.id, libraryId, enabled)
      await reload()
    } catch (reason) {
      setError(t(errorKey(reason)))
    } finally {
      setBusy(false)
    }
  })
  const remove = useHandler((event: MouseEvent<HTMLButtonElement>) => {
    const target = used.find(item => item.id === event.currentTarget.value)
    if (target) void change(target, false)
  })
  const close = useHandler(() => { setOpen(false) })
  const toggle = useHandler(() => { setOpen(!open) })
  const select = useHandler((id: string) => {
    const target = available.find(item => item.id === id)
    if (target) void change(target, true)
  })
  return <div className={css.workspace}>
    {used.length ? t('using') : t('unused')}
    {used.map(project => <Button key={project.id} disabled={busy} aria-label={t('unlink', { name: project.label })}
      value={project.id} onClick={remove}>{project.label} ×</Button>)}
    {!!available.length && <Menu portal autoFocus open={open} onClose={close}
      anchor={<Button variant="ghost" disabled={busy} aria-haspopup="menu" aria-expanded={open}
        onClick={toggle}>{t('link')}</Button>}
      items={available.map(project => ({ id: project.id, label: project.label }))}
      onSelect={select}/>}
    {error && <span role="alert">{error}</span>}
  </div>
}
