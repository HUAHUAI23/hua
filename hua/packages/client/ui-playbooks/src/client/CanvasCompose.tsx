/** 画布标题栏的成片清单。 */
import { useCallback, useState } from 'react'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import type { CanvasId } from '@hua/ids'
import { Button, Dialog } from '@hua/ui-kit/client'
import { ComposeEditor } from './ComposeEditor.tsx'
import type { ComposeSessions } from './composeSession.ts'
import type { TranslateFn } from './locales.ts'
import { useCanvasScopesQuery, type PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

interface Props {
  readonly canvasId: CanvasId
  readonly actions: PlaybooksActions
  readonly queryClient: QueryClient
  /** 各画布的成片清单，关闭弹窗或离开画布后仍保留。 */
  readonly composeSessions: ComposeSessions
  readonly t: TranslateFn
}

function ComposeDialog({ canvasId, actions, composeSessions, close, t }: Omit<Props, 'queryClient'> & {
  readonly close: () => void
}) {
  const canvases = useCanvasScopesQuery(actions)
  const canvas = canvases.data?.find(item => item.id === canvasId)
  const compose = canvas?.projectId && { projectId: canvas.projectId, canvasId }
  const retry = useHandler(() => { void canvases.refetch() })
  return (
    <Dialog onClose={close} size="lg" t={t} testId="canvas-compose-dialog" title={t('composeTitle')}>
      {canvases.isError ? (
        <div className={styles.notice} role="alert">{t('scopeError')} <Button onClick={retry}>{t('retry')}</Button></div>
      ) : !canvas ? <p className={styles.muted} role="status">{t('loadingScopes')}</p> : (
        compose && actions.compose
          ? <ComposeEditor actions={actions.compose} scope={compose} session={composeSessions(compose)} t={t} />
          : <p className={styles.muted}>{t('composeProject')}</p>
      )}
    </Dialog>
  )
}

/**
 * @param props - 当前画布、Host 操作、成片清单与词典。
 * @returns 「成片」按钮及其弹窗。
 */
export function CanvasCompose({ canvasId, actions, queryClient, composeSessions, t }: Props) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  if (!actions.compose) return null
  return (
    <QueryClientProvider client={queryClient}>
      <button aria-haspopup="dialog" data-testid="canvas-compose" onClick={() => { setOpen(true) }} type="button">{t('composeTitle')}</button>
      {open ? <ComposeDialog actions={actions} canvasId={canvasId} close={close} composeSessions={composeSessions} t={t} /> : null}
    </QueryClientProvider>
  )
}
