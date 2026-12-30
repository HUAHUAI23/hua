/** One presentation Factory and the adapters for keyed Workspace notices. */
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useState } from 'react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ArchiveToastEntryProps, ToastEntryProps, WorkspaceToastProps } from '../contract/toast.ts'

/**
 * Render one notice using the shared Factory.
 * @param props - Keyed payload, injected display mapping, locale, and Factory renderer.
 * @returns The shared Toast occurrence.
 */
export function ToastEntry<P extends PropsRuntime<'workspace.toast'>>(props: ToastEntryProps<P>) {
  const { dismissToast, display, t, renderFactorySlot, seq } = props
  return renderFactorySlot('workspace.toast.content', { ...display(props, t, dismissToast), seq, onDone: dismissToast })
}

/**
 * Keep the archive filter action reactive without subscribing unrelated notices.
 * @param props - Archive notice, display mapping, and the existing viewing store.
 * @returns The shared Toast occurrence with its current actions.
 */
export function ArchiveToastEntry(props: ArchiveToastEntryProps) {
  const { dismissToast, display, filterAction, useStore, t, renderFactorySlot, seq } = props
  const archivedVisible = useStore(state => (state.archivedFilter ?? 'default') !== 'default')
  const fields = display(props, t, dismissToast)
  return renderFactorySlot('workspace.toast.content', {
    ...fields,
    actions: [...fields.actions ?? [], ...archivedVisible ? [] : [filterAction(props, t, dismissToast)]],
    seq,
    onDone: dismissToast,
  })
}

/**
 * Present plain display data with the shared primitive's timing and portal.
 * @param props - Localized display fields, display identity, and dismissal.
 * @returns One Toast, remounted only for a new display identity.
 */
export function WorkspaceToast({ seq, text, tone, holdMs, actions, onDone }: WorkspaceToastProps) {
  return <Toast key={seq} text={text} onDone={onDone}
    {...tone === 'success' ? { tone: 'success' as const } : {}}
    {...tone === 'warning' ? { icon: <IconWarningOutlineRegular /> } : {}}
    {...holdMs === undefined ? {} : { holdMs }}
    {...actions === undefined ? {} : { actions }} />
}

/**
 * Open the same recovery dialog for the sidebar, conversation and canvas.
 * @param props - Failed registration and dismissal after recovery or cancellation.
 * @returns The folder picker with the original registration selected.
 */
export function DirectoryRecovery(props: PropsRuntime<'workspace.toast', 'directoryUnavailable'> & PropsRenderFactories) {
  const { dismissToast, renderFactorySlot, workspace, permissionDenied, seq } = props
  return renderFactorySlot('workspace.picker', {
    open: false, onClose: dismissToast, onPick: dismissToast,
    recovery: { kind: 'directoryUnavailable', workspace, permissionDenied, seq },
  }, { fallback: null })
}

/** Attach the selected folder or the Workspace created by the web picker. */
export interface RecoveryActions {
  recover: (target: { path: string } | { workspaceId: WorkspaceId }) => Promise<void>
}

type RecoveryProps = PropsRuntime<'workspace.toast', 'defaultWorkspaceFailed'> & PropsLocale<'workspace'>
  & PropsRenderFactories & InjectFace<RecoveryActions>

/** Keep startup recovery available across cancellation and failed folder adoption.
 * @param props - Localized notice controls and Workspace adoption.
 * @returns The recovery notice and the browser picker when needed.
 */
export function RecoveryToast({ t, dismissToast, renderFactorySlot, recover }: RecoveryProps) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const desktop = (globalThis as typeof globalThis & {
    __DSH_DIRECTORY_PICKER__?: { pick: () => Promise<string | null> }
  }).__DSH_DIRECTORY_PICKER__
  const choose = async (workspaceId?: WorkspaceId): Promise<void> => {
    if (pending) return
    setPending(true)
    try {
      if (workspaceId !== undefined) {
        await recover({ workspaceId })
      } else if (desktop !== undefined) {
        const path = await desktop.pick()
        if (path === null) return
        await recover({ path })
      } else {
        setOpen(true)
        return
      }
      dismissToast()
    } catch (_error) {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }
  return <>
    {!pending && <Toast text={failed ? t('folderError.title') : t('defaultWorkspace.failed')}
      icon={<IconWarningOutlineRegular />} holdMs={null} onDone={dismissToast}
      actions={[
        { label: t('defaultWorkspace.choose'), onClick: () => { void choose() } },
        { label: t('defaultWorkspace.dismiss'), onClick: dismissToast },
      ]} />}
    {desktop === undefined && renderFactorySlot('workspace.picker', {
      open, onClose: () => { setOpen(false) }, onPick: (id) => { setOpen(false); void choose(id) },
    }, { fallback: null })}
  </>
}
