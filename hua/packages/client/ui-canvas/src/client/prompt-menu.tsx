/** A canvas-only shortcut beside the assistant input. */
import { useCallback, useState, useSyncExternalStore } from 'react'
import { Button, IconListPenOutlineMedium, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PromptAbility } from '@hua/ui-settings-models/client'

const links = [
  ['screenplay', 'screenplayTitle'], ['storyboard', 'storyboardTitle'], ['assets_extract', 'extractTitle'],
  ['style', 'styleTitle'], ['shots_compile', 'compileTitle'], ['review', 'reviewTitle'], ['watch', 'watchTitle'],
] as const satisfies ReadonlyArray<readonly [PromptAbility, string]>

type Props = PropsLocale<'settings.huaModels'> & {
  readonly panel: HostObservable<PanelInfo>
  readonly openPrompt: (ability: PromptAbility) => void
}

/**
 * @param props - Active panel, localized settings labels and a capability deep link.
 * @returns A menu on the canvas, nothing in other conversations.
 */
export function PromptMenu({ t, panel, openPrompt }: Props) {
  const subscribe = useCallback((notify: () => void) => panel.subscribe(notify), [panel])
  const visible = useSyncExternalStore(subscribe, () => panel.getSnapshot().activePanelId === 'hua-canvas')
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const close = useCallback(() => { setOpen(false) }, [])
  const select = useCallback((id: string) => {
    const item = links.find(([key]) => key === id)
    setOpen(false)
    if (item) openPrompt(item[0])
  }, [openPrompt])
  if (!visible) return null
  return <Menu portal autoFocus open={open} side="top" onSelect={select} onClose={close}
    anchor={<Button size="sm" variant="ghost" aria-label={t('promptsNav')} title={t('promptsNav')}
      aria-haspopup="menu" aria-expanded={open} onClick={toggle}><IconListPenOutlineMedium size={16} /></Button>}
    items={links.map(([id, key]) => ({ id, label: t(key) }))} />
}
