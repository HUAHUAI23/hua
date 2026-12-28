/** 画布标题栏的成片清单。 */
import { useCallback, useState } from 'react'
import { QueryClientProvider, useQuery, type QueryClient } from '@tanstack/react-query'
import type { CanvasId } from '@hua/ids'
import { Dialog } from '@hua/ui-kit/client'
import { ComposeEditor } from './ComposeEditor.tsx'
import type { ComposeSessions } from './composeSession.ts'
import type { TranslateFn } from './locales.ts'
import { playbooksKeys, useCanvasScopesQuery, type ComposeActions, type PlaybooksActions } from './queries.ts'

interface Props {
  readonly canvasId: CanvasId
  readonly actions: PlaybooksActions
  readonly queryClient: QueryClient
  /** 各画布的成片清单，关闭弹窗或离开画布后仍保留。 */
  readonly composeSessions: ComposeSessions
  readonly t: TranslateFn
}

function ComposeAction({ canvasId, actions, compose, composeSessions, t }: Omit<Props, 'queryClient'> & { compose: ComposeActions }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const canvases = useCanvasScopesQuery(actions)
  const canvas = canvases.data?.find(item => item.id === canvasId)
  const scope = { canvasId, ...(canvas?.projectId && { projectId: canvas.projectId }) }
  const videos = useQuery({
    queryKey: playbooksKeys.clips(canvasId),
    enabled: !!canvas,
    queryFn: () => compose.plan({ ...scope, fromCanvas: true }),
  })
  if (canvases.isError && !canvases.data) {
    return <button type="button" title={t('scopeError')} disabled={canvases.isFetching}
      onClick={() => { void canvases.refetch() }}>{t('retry')} · {t('scopeError')}</button>
  }
  if (!canvas) return null
  if (videos.isError && !videos.data) {
    return <button type="button" disabled={videos.isFetching} onClick={() => { void videos.refetch() }}>
      {t('retry')} · {t('composeTitle')}
    </button>
  }
  const sources = videos.data?.kind === 'planned' ? videos.data : undefined
  const unavailable = !sources?.draft.clips.length
  return <>
    <button aria-haspopup="dialog" data-testid="canvas-compose" disabled={unavailable}
      title={unavailable ? t('composeNeedsVideo') : undefined} onClick={() => { setOpen(true) }} type="button">{t('composeTitle')}</button>
    {open && <Dialog onClose={close} size="page" t={t} testId="canvas-compose-dialog" title={t('composeTitle')}>
      <ComposeEditor actions={compose} sources={sources} scope={scope} session={composeSessions(scope)} t={t} />
    </Dialog>}
  </>
}

/**
 * @param props - 当前画布、Host 操作、成片清单与词典。
 * @returns 有视频时可用的「成片」按钮及其弹窗。
 */
export function CanvasCompose({ queryClient, ...props }: Props) {
  if (!props.actions.compose) return null
  return <QueryClientProvider client={queryClient}>
    <ComposeAction key={props.canvasId} compose={props.actions.compose} {...props} />
  </QueryClientProvider>
}
