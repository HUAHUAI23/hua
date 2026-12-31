/** 停用厂商插件的确认框，挂在应用浮层上。 */
import { useCallback, useSyncExternalStore } from 'react'
import { Button, Dialog } from '@hua/ui-kit/client'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import type { VendorStop } from './vendor-stop.ts'

/** 浮层需要的确认状态与文案。 */
export interface VendorStopDialogProps {
  readonly stop: VendorStop
  readonly t: (key: ModelsSettingsLocaleKey) => string
}

const COPY = {
  disable: { title: 'vendorDisableTitle', tasks: 'vendorDisableTasks', confirm: 'vendorDisable' },
  uninstall: { title: 'vendorUninstallTitle', tasks: 'vendorUninstallTasks', confirm: 'vendorUninstall' },
} as const

export function VendorStopDialog({ stop, t }: VendorStopDialogProps) {
  const pending = useSyncExternalStore(stop.subscribe, stop.getSnapshot)
  const cancel = useCallback(() => { stop.answer(false) }, [stop])
  const confirm = useCallback(() => { stop.answer(true) }, [stop])
  if (!pending) return null
  const copy = COPY[pending.action]
  return <Dialog
    size="sm"
    t={t}
    title={t(copy.title).replace('{name}', () => pending.names.join(t('vendorKindSeparator')))}
    description={t(copy.tasks).replace('{count}', () => String(pending.tasks))}
    onClose={cancel}
    footer={<>
      <Button data-modal-autofocus="" onClick={cancel}>{t('kitCancel')}</Button>
      <Button onClick={confirm} variant="primary">{t(copy.confirm)}</Button>
    </>}
  />
}
