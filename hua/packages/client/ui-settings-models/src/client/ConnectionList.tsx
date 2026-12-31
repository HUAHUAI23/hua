/** Rows of the saved connections, with disabled ones folded below, following mina's connection list. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConnectionSettingsView, ConnectionVendorView } from '@hua/connections/types'
import {
  IconChevronRightOutlineRegular, IconEllipsisOutlineRegular, Menu,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { MediaReview, type ReviewActions } from './MediaReview.tsx'
import { Button } from '@hua/ui-kit/client'
import { filterConnections, purposeLocaleKey } from './connection-form-domain.ts'
import type { ConnectionTestState } from './connection-health-domain.ts'
import { type ConnectionRowStatus, connectionRowStatus, healthNoticeKey, keyTail, pluginUnavailable, providerLine } from './connection-list-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

type Translate = (key: ModelsSettingsLocaleKey) => string

/** Actions a row can request; the owner runs them. */
export interface ConnectionRowHandlers {
  readonly reviewRevision?: number
  readonly review?: ReviewActions | undefined
  readonly onTest: (id: string) => void
  readonly onManage: (connection: ConnectionSettingsView) => void
  readonly onToggle: (connection: ConnectionSettingsView) => void
  readonly onDelete: (connection: ConnectionSettingsView) => void
}

/** Props for {@link ConnectionList}. */
export interface ConnectionListProps extends ConnectionRowHandlers {
  readonly connections: readonly ConnectionSettingsView[]
  readonly vendorRevision: number
  readonly vendors: readonly ConnectionVendorView[]
  readonly tests: Readonly<Record<string, ConnectionTestState>>
  readonly shares: ReadonlyMap<string, number>
  /** Connection whose enable state is being saved. */
  readonly busyId: string | null
  /** 要滚动到并聚焦的连接。 */
  readonly focusId?: string | undefined
  readonly t: Translate
}

/** List saved connections: enabled ones first, disabled ones in a collapsed group. */
export function ConnectionList({ connections, vendors, tests, shares, busyId, focusId, t, ...handlers }: ConnectionListProps) {
  const [showDisabled, setShowDisabled] = useState(false)
  const sorted = filterConnections(connections, 'all')
  const enabled = sorted.filter(item => item.enabled)
  const disabled = sorted.filter(item => !item.enabled)
  const toggleDisabled = useCallback((): void => { setShowDisabled(current => !current) }, [])
  const focusedDisabled = disabled.some(item => item.id === focusId)
  useEffect(() => {
    if (focusedDisabled) setShowDisabled(true)
  }, [focusedDisabled, focusId])
  const row = (connection: ConnectionSettingsView) => (
    <ConnectionRow
      busy={busyId === connection.id}
      connection={connection}
      focused={connection.id === focusId}
      key={connection.id}
      share={shares.get(connection.id)}
      t={t}
      test={tests[connection.id]}
      vendors={vendors}
      {...handlers}
    />
  )

  return (
    <>
      {enabled.length > 0 ? <ul className={styles.rows}>{enabled.map(row)}</ul> : null}
      {disabled.length > 0 ? (
        <div>
          <button aria-expanded={showDisabled} className={styles.disclosure} onClick={toggleDisabled} type="button">
            <IconChevronRightOutlineRegular aria-hidden="true" className={styles.disclosureChevron} size={14} />
            {t('connectionsDisabled')} · {disabled.length}
          </button>
          {showDisabled ? <ul className={styles.rows}>{disabled.map(row)}</ul> : null}
        </div>
      ) : null}
    </>
  )
}

interface RowProps extends ConnectionRowHandlers {
  readonly connection: ConnectionSettingsView
  readonly vendorRevision: number
  readonly vendors: readonly ConnectionVendorView[]
  readonly test: ConnectionTestState | undefined
  readonly share: number | undefined
  readonly busy: boolean
  readonly focused: boolean
  readonly t: Translate
}

function ConnectionRow({ review, reviewRevision, connection, vendors, vendorRevision, test, share, busy, focused, t, onTest, onManage, onToggle, onDelete }: RowProps) {
  const testing = test?.status === 'testing'
  const vendor = vendors.find(item => item.id === connection.vendor)
  const plugin = connection.kind !== 'llm' && (connection.pluginVendor || vendor?.canTest !== undefined)
  const reportedUnsupported = test?.status === 'info' && test.messageKey === 'testUnsupported'
  const stale = reportedUnsupported && plugin && (test.vendorRevision ?? 0) !== vendorRevision
  const unsupported = (reportedUnsupported && !stale) || (plugin && (
    !vendor?.canTest || !vendor.offers.some(offer => offer.kind === connection.kind
      && (offer.format === connection.format || offer.relayFormat === connection.format))
  ))
  const unavailable = pluginUnavailable(connection, vendors)
  const status: ConnectionRowStatus = unavailable
    ? { labelKey: 'statusPluginOff', tone: 'muted', detailKey: 'pluginOffHint' }
    : unsupported
      ? { labelKey: 'testUnsupported', tone: 'muted' }
      : connectionRowStatus(connection, stale ? undefined : test)
  const notice = unavailable ? undefined : healthNoticeKey(connection)
  const provider = unavailable ? connection.vendor : providerLine(connection, vendors, { official: t('channelOfficial'), relay: t('channelRelayShort') })
  const key = connection.maskedSecret === undefined ? undefined : keyTail(connection.maskedSecret)
  const meta = [provider, t(purposeLocaleKey(connection.kind)), key].filter(Boolean).join(' · ')
  const runTest = useCallback((): void => { onTest(connection.id) }, [connection.id, onTest])
  const manage = useCallback((): void => { onManage(connection) }, [connection, onManage])
  const enable = useCallback((): void => { onToggle(connection) }, [connection, onToggle])

  const element = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (!focused) return
    element.current?.scrollIntoView({ block: 'center' })
    element.current?.focus()
  }, [focused])

  return (
    <li ref={element} tabIndex={focused ? -1 : undefined} className={styles.row} data-enabled={connection.enabled ? 'true' : 'false'} data-health={connection.health}>
      <div className={styles.rowIdentity}>
        <div className={styles.rowTitle}>
          <h3 className={styles.rowName}>{connection.upstream}</h3>
          {share === undefined ? null : (
            <span className={styles.shareBadge}>{share ? t('connectionShare').replace('{percent}', () => String(share)) : t('connectionStandby')}</span>
          )}
        </div>
        <p className={styles.rowMeta}>{meta}</p>
        {notice ? <p className={styles.rowWarning}>{t(notice)}</p> : null}
      </div>
      <div className={styles.rowActions}>
        <span aria-live="polite" className={styles.rowStatus} data-tone={status.tone} role="status">{t(status.labelKey)}</span>
        {unavailable ? null : connection.enabled ? (
          <>
            {!unsupported && <Button busy={testing} disabled={busy} onClick={runTest}>{t('actionTest')}</Button>}
            <Button disabled={busy} onClick={manage} variant="ghost">{t('actionManage')}</Button>
          </>
        ) : (
          <Button busy={busy} onClick={enable}>{t('actionEnable')}</Button>
        )}
        <RowMenu busy={busy} canToggle={!unavailable} connection={connection} onDelete={onDelete} onToggle={onToggle} t={t} />
      </div>
      {review && !unavailable && connection.enabled && connection.kind === 'video' &&
        <MediaReview key={JSON.stringify([connection.id, connection.baseUrl, connection.format, connection.vendor, connection.upstream, vendorRevision])}
          connection={connection} revision={reviewRevision} actions={review} t={t} />}
      {status.detailKey ? (
        <p className={styles.rowDetail} data-tone={status.tone} role={status.tone === 'error' ? 'alert' : undefined}>{t(status.detailKey)}{test?.status === 'error' && test.diagnostic ? <bdi className={styles.connectionNote}>{test.diagnostic}</bdi> : null}</p>
      ) : null}
    </li>
  )
}

function RowMenu({ connection, busy, canToggle, t, onToggle, onDelete }: {
  readonly connection: ConnectionSettingsView
  readonly busy: boolean
  readonly canToggle: boolean
  readonly t: Translate
  readonly onToggle: ConnectionRowHandlers['onToggle']
  readonly onDelete: ConnectionRowHandlers['onDelete']
}) {
  const [open, setOpen] = useState(false)
  const toggle = useCallback((): void => { setOpen(current => !current) }, [])
  const close = useCallback((): void => { setOpen(false) }, [])
  const select = useCallback((id: string): void => {
    setOpen(false)
    if (id === 'delete') onDelete(connection)
    else onToggle(connection)
  }, [connection, onDelete, onToggle])

  return (
    <Menu
      align="end"
      anchor={(
        <Button
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={t('actionMore').replace('{name}', () => connection.upstream)}
          className={styles.moreButton}
          disabled={busy}
          onClick={toggle}
          variant="ghost"
        >
          <IconEllipsisOutlineRegular aria-hidden="true" size={16} />
        </Button>
      )}
      autoFocus
      items={[
        // A disabled row already offers enabling as its button.
        ...(connection.enabled && canToggle ? [{ id: 'disable', label: t('actionDisable') }, { type: 'separator' as const, id: 'separator' }] : []),
        { id: 'delete', label: t('actionDelete'), danger: true },
      ]}
      onClose={close}
      onSelect={select}
      open={open}
      portal
    />
  )
}
