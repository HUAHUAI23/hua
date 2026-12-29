/** 画布标题栏的成片清单。 */
import { useCallback, useState } from 'react'
import { QueryClientProvider, useQuery, type QueryClient } from '@tanstack/react-query'
import { IconPlayOutlineRegular, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CanvasId } from '@hua/ids'
import { Dialog, ToolbarButton } from '@hua/ui-kit/client'
import { ComposeEditor } from './ComposeEditor.tsx'
import type { ComposeSessions } from './composeSession.ts'
import type { TranslateFn } from './locales.ts'
import { playbooksKeys, useCanvasScopesQuery, type ComposeActions, type PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'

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
  const retryCanvases = useHandler(() => { void canvases.refetch() })
  const retryVideos = useHandler(() => { void videos.refetch() })
  const show = useCallback(() => { setOpen(true) }, [])
  if (canvases.isError && !canvases.data) {
    return <ToolbarButton label={`${t('retry')} · ${t('scopeError')}`} disabled={canvases.isFetching}
      onClick={retryCanvases}>
      <IconRefreshOutlineRegular aria-hidden="true" size={16} />
    </ToolbarButton>
  }
  if (!canvas) return null
  if (videos.isError && !videos.data) {
    return <ToolbarButton label={`${t('retry')} · ${t('composeTitle')}`} disabled={videos.isFetching} onClick={retryVideos}>
      <IconRefreshOutlineRegular aria-hidden="true" size={16} />
    </ToolbarButton>
  }
  const sources = videos.data?.kind === 'planned' ? videos.data : undefined
  const unavailable = !sources?.draft.clips.length
  return <>
    <ToolbarButton label={t('composeTitle')} aria-haspopup="dialog" data-testid="canvas-compose" disabled={unavailable}
      title={unavailable ? t('composeNeedsVideo') : undefined} onClick={show}>
      <IconPlayOutlineRegular aria-hidden="true" size={16} />
    </ToolbarButton>
    {open && <Dialog onClose={close} size="compose" t={t} testId="canvas-compose-dialog" title={t('composeTitle')}>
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
