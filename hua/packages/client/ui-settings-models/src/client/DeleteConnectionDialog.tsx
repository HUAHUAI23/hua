/** Confirmation dialog for deleting a saved BYOK connection and its keychain secret. */

import { useEffect, useState } from 'react'
import type { ConnectionSettingsView } from '@hua/connections/types'
import { kindLocaleKey } from './connection-form-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

/** Props accepted by {@link DeleteConnectionDialog}. */
export interface DeleteConnectionDialogProps {
  readonly connection: ConnectionSettingsView
  readonly t: (key: ModelsSettingsLocaleKey) => string
  readonly onConfirm: (id: string) => Promise<void>
  readonly onClose: () => void
}

/** Confirm permanent deletion of a BYOK connection. */
export function DeleteConnectionDialog({ connection, t, onConfirm, onClose }: DeleteConnectionDialogProps) {
  const [deleting, setDeleting] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !deleting) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [deleting, onClose])

  const handleConfirm = async (): Promise<void> => {
    if (deleting) return
    setDeleting(true)
    setFailed(false)
    try {
      await onConfirm(connection.id)
      onClose()
    } catch {
      setFailed(true)
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className={styles.backdrop} role="presentation" onClick={event => {
      if (event.target === event.currentTarget && !deleting) onClose()
    }}>
      <div
        className={`${styles.dialog} ${styles.confirmDialog}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="hua-delete-connection-title"
        aria-describedby="hua-delete-connection-desc"
      >
        <div className={styles.dialogHeader}>
          <h2 id="hua-delete-connection-title" className={styles.dialogTitle}>{t('deleteDialogTitle')}</h2>
          <button
            type="button"
            className={styles.closeButton}
            aria-label={t('actionClose')}
            disabled={deleting}
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <p id="hua-delete-connection-desc" className={styles.stateDescription}>
          {t('deleteDialogDescription')}
        </p>

        <div className={styles.cardIdentity}>
          <strong className={styles.cardTitle}>{connection.upstream}</strong>
          <span className={styles.brandBadge}>{t(kindLocaleKey(connection.kind))}</span>
          <span className={styles.badge}>{connection.format}</span>
        </div>

        {failed ? (
          <div className={styles.inlineBanner} role="alert">{t('errorDeleteGeneric')}</div>
        ) : null}

        <div className={styles.dialogFooter}>
          <button type="button" className={styles.secondaryButton} disabled={deleting} onClick={onClose}>
            {t('actionCancel')}
          </button>
          <button type="button" className={styles.dangerButton} disabled={deleting} onClick={() => { void handleConfirm() }}>
            {deleting ? t('deleteDialogDeleting') : t('deleteDialogConfirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
