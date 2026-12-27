/** 画布标题栏的成片清单。 */
import { useCallback, useState } from 'react'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import type { CanvasId } from '@hua/ids'
import { Dialog } from '@hua/ui-kit/client'
import { ComposeEditor } from './ComposeEditor.tsx'
import type { ComposeSessions } from './composeSession.ts'
import type { TranslateFn } from './locales.ts'
import { useCanvasScopesQuery, type PlaybooksActions } from './queries.ts'

interface Props {
  readonly canvasId: CanvasId
  readonly actions: PlaybooksActions
  readonly queryClient: QueryClient
  /** 各画布的成片清单，关闭弹窗或离开画布后仍保留。 */
  readonly composeSessions: ComposeSessions
  readonly t: TranslateFn
}

function ComposeAction({ canvasId, actions, composeSessions, t }: Omit<Props, 'queryClient'>) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const canvases = useCanvasScopesQuery(actions)
  const projectId = canvases.data?.find(item => item.id === canvasId)?.projectId
  if (canvases.isError && !canvases.data) {
    return <button type="button" title={t('scopeError')} disabled={canvases.isFetching}
      onClick={() => { void canvases.refetch() }}>{t('retry')} · {t('scopeError')}</button>
  }
  if (!projectId || !actions.compose) return null
  const scope = { projectId, canvasId }
  return <>
    <button aria-haspopup="dialog" data-testid="canvas-compose" onClick={() => { setOpen(true) }} type="button">{t('composeTitle')}</button>
    {open && <Dialog onClose={close} size="lg" t={t} testId="canvas-compose-dialog" title={t('composeTitle')}>
      <ComposeEditor actions={actions.compose} scope={scope} session={composeSessions(scope)} t={t} />
    </Dialog>}
  </>
}

/**
 * @param props - 当前画布、Host 操作、成片清单与词典。
 * @returns 仅项目画布可用的「成片」按钮及其弹窗。
 */
export function CanvasCompose({ queryClient, ...props }: Props) {
  if (!props.actions.compose) return null
  return <QueryClientProvider client={queryClient}>
    <ComposeAction key={props.canvasId} {...props} />
  </QueryClientProvider>
}
