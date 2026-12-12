import type { ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, FolderPlus } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@mina/ui/components/dropdown-menu'
import { Spinner } from '@mina/ui/components/spinner'
import { toast } from 'sonner'

import { rememberAgentReturn } from '../../../../app/agent-return'
import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import type { WorkspaceMenuProps, WorkspacePanelProps } from '../../../agent-session/domain/panel-registry'
import { updateProject } from '../../../projects/api/projects.client'
import { useProductionView, type ProductionView } from '../production-view'

/** What every production panel shares: the workspace's current facts, or why there are none yet. */
export function PanelFrame({ session, empty, children }: Pick<WorkspacePanelProps, 'session'> & { empty: string; children(view: ProductionView): ReactNode }) {
  const m = useMessages()
  const view = useProductionView(session.id, 'production' in session.workspaces)
  if (!('production' in session.workspaces) || view.data === null) return <p className="m-0 px-5 py-6 text-sm text-muted-foreground">{empty}</p>
  if (view.isPending) return <div className="grid h-40 place-items-center"><Spinner className="size-4 text-muted-foreground" /></div>
  if (!view.data) return <p className="m-0 px-5 py-6 text-sm text-muted-foreground" role="alert">{m.agent_action_failed()}</p>
  return <div className="min-w-0 px-4 pt-1 pb-6">{children(view.data)}</div>
}

/** Leaving for the full editors keeps the way back to this session for the visit. */
export const leaveFor = (sessionId: string, workspace: ProductionView['workspace']) =>
  () => rememberAgentReturn({ sessionId, projectId: workspace.projectId, workflowId: workspace.workflowId })

/**
 * The workspace's overflow menu: the two full editors, where everything shown here can be
 * changed and rerun, and keeping the work as a production project.
 */
export function ProductionMenu({ session }: WorkspaceMenuProps) {
  const m = useMessages()
  const client = useQueryClient()
  const view = useProductionView(session.id, 'production' in session.workspaces)
  const workspace = view.data?.workspace
  if (!workspace) return <DropdownMenuItem disabled>{m.agent_production_assets_empty()}</DropdownMenuItem>
  const leave = leaveFor(session.id, workspace)
  const keep = () => {
    void updateProject(workspace.projectId, { name: session.title?.slice(0, 120) || m.agent_session_untitled(), listed: true })
      .then(() => { toast.success(m.agent_production_kept()); void client.invalidateQueries({ queryKey: ['projects'] }) })
      .catch(error => toast.error(getErrorMessage(error, m.agent_action_failed())))
  }
  return <>
    <DropdownMenuItem asChild><Link to="/canvas/$workflowId" params={{ workflowId: workspace.workflowId }} onClick={leave}><ArrowUpRight />{m.agent_production_open_canvas()}</Link></DropdownMenuItem>
    <DropdownMenuItem asChild><Link to="/studio/$projectId/$episodeId" params={{ projectId: workspace.projectId, episodeId: workspace.episodeId }} onClick={leave}><ArrowUpRight />{m.agent_production_open_studio()}</Link></DropdownMenuItem>
    <DropdownMenuSeparator />
    <DropdownMenuItem onClick={keep}><FolderPlus />{m.agent_production_keep()}</DropdownMenuItem>
  </>
}
