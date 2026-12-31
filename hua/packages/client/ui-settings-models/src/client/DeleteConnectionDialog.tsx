/** Confirmation dialog for deleting a saved connection and its keychain secret. */

import { useCallback, useState } from 'react'
import type { ConnectionSettingsView } from '@hua/connections/types'
import { Button, Dialog, Notice } from '@hua/ui-kit/client'
import { credentialErrorKey } from './connection-form-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'

/** Props accepted by {@link DeleteConnectionDialog}. */
export interface DeleteConnectionDialogProps {
  readonly connection: ConnectionSettingsView
  /** Refuse the deletion: it is the only connection of a use that can switch to the platform AI first. */
  readonly service?: boolean
  readonly locked?: boolean
  readonly t: (key: ModelsSettingsLocaleKey) => string
  readonly onConfirm: (id: string) => Promise<void>
  readonly onClose: () => void
}

/** Confirm permanent deletion of a connection. The cancel button has the initial focus. */
export function DeleteConnectionDialog({ connection, service, locked = false, t, onConfirm, onClose }: DeleteConnectionDialogProps) {
  const [deleting, setDeleting] = useState(false)
  const [failed, setFailed] = useState<ModelsSettingsLocaleKey>()

  const confirm = useCallback((): void => {
    setDeleting(true)
    setFailed(undefined)
    void onConfirm(connection.id).then(onClose, (error: unknown) => {
      setFailed(credentialErrorKey(error) ?? 'errorDeleteGeneric')
      setDeleting(false)
    })
  }, [connection.id, onClose, onConfirm])

  return (
    <Dialog
      busy={deleting}
      description={t(locked ? 'deleteDialogLastInUse' : service ? 'serviceDelete' : 'deleteDialogDescription')}
      footer={(
        <>
          <Button data-modal-autofocus="" disabled={deleting} onClick={onClose}>{t('kitCancel')}</Button>
          <Button busy={deleting} disabled={locked} onClick={confirm} variant="danger">{t('deleteDialogConfirm')}</Button>
        </>
      )}
      onClose={onClose}
      size="sm"
      t={t}
      title={t('deleteDialogTitle').replace('{name}', () => connection.upstream)}
    >
      {failed ? <Notice tone="error">{t(failed)}</Notice> : null}
    </Dialog>
  )
}
