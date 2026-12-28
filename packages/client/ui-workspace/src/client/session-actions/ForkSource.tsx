/** Link an ordinary branch to its source in this client's Session list. */
import { IconBranchOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceViewStoreHandle } from '../contract/slots.ts'
import css from '../rows/Rows.module.css'

type Props = PropsRuntime<'sidebar.session.row.leading'> & PropsStore<WorkspaceViewStoreHandle>
  & PropsLocale<'workspace'> & { openForkSource: (id: SessionId) => void }

/**
 * @param props - Branch row and the shared Workspace view.
 * @returns A link with the source's current title while it is listed.
 */
export function ForkSource({ sessionId, useStore, useSessions, openForkSource, t }: Props) {
  const id = useStore(state => state.forkSources?.[sessionId])
  const source = useSessions(state => id && state.byId[id])
  if (!source) return null
  const label = t('actions.forkSource', { name: source.displayTitle || t('session.untitled') })
  return (
    <Tooltip label={label} side="bottom" portal>
      <button type="button" className={css.iconButton} aria-label={label} onClick={(event) => {
        event.stopPropagation()
        openForkSource(source.id)
      }}>
        <IconBranchOutlineRegular size={14} />
      </button>
    </Tooltip>
  )
}
