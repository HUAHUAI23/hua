/**
 * Workspace pick/add flow. WorkspacePickFlow is the reusable core (menu +
 * path error dialog) consumed directly by WorkspaceBrowser (same package) and
 * wrapped by WorkspacePicker for the conversation empty-state slot
 * registration and by WorkspacePickerFactory for the `workspace.picker`
 * Factory. Directory picking itself lives in the composed flow package's
 * slot occupant (see the contract module doc): this core only opens the flow,
 * adopts the picked path, and owns the error surface. Adding a workspace has
 * exactly one route — pick a host directory, new or existing — because the
 * occupant's own create-folder affordance already covers creating one.
 */
import clsx from 'clsx'
import type { MouseEvent, ReactElement, ReactNode, RefObject } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button, IconFolderCloseRegular, IconPlusOutlineRegular, Menu, Modal, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  WorkspaceCreateError, WorkspaceCreateRequest, WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { DirectoryFlowOwnerProps, WorkspacePickerFactoryProps, WorkspacePickerProps } from './contract/slots.ts'
import { distinguishingPathSuffixes } from './path-suffix.ts'
import css from './WorkspacePicker.module.css'

const ADD_WORKSPACE = '::add-workspace'
const VISIBLE_WORKSPACE_ROWS = 6

/** Core flow props: the owner supplies popover control and pick semantics. */
export interface WorkspacePickFlowProps {
  /** The standard locale seat, forwarded by whichever slot entry hosts the flow. */
  t: WorkspacePickerProps['t']
  /** Popover visibility (anchor button toggle state, owner-local). */
  open: boolean
  /** The anchor button element — the popover's placement anchor. */
  anchorRef?: RefObject<HTMLElement | null> | undefined
  /** Selector hook over the workspace list (framework standard hook). */
  useWorkspaces: <S>(selector: (state: WorkspaceSnapshot) => S) => S
  /** Adopt a picked host directory as a real Workspace. */
  createWorkspace: (input: WorkspaceCreateRequest) => Promise<WorkspaceView>
  /** Owner-only folder probe, omitted on read-only surfaces. */
  missingDirectories?: WorkspacePickerProps['missingDirectories']
  /** Bound occupancy selector hook for this surface's directory-flow hole (empty leaves the surface with no add action). */
  useDirectoryFlow: SnapshotSelectorHook<boolean>
  /** Render this surface's directory-flow hole with the owner conversation (the entry's narrowed renderSlot). */
  renderDirectoryFlow: (owner: DirectoryFlowOwnerProps) => ReactNode
  /** A real Workspace was picked or created. */
  onPick: (workspaceId: WorkspaceId) => void
  /** Close the popover (outside click / Escape / post-pick). */
  onClose: () => void
  /** Report the picking interaction and adoption occupancy. */
  onBusyChange?: (busy: boolean) => void
  /** Menu copy supplied by the caller of this picker. */
  menuLabels?: WorkspacePickerFactoryProps['menuLabels']
  /** A direct request from a failed session or canvas action. */
  recovery?: WorkspacePickerFactoryProps['recovery']
  /** Only offer the add action, hide existing workspaces. */
  addOnly?: boolean
  /** Menu opening direction relative to the anchor. */
  side?: 'bottom' | 'top' | 'right'
  /** Currently active workspace (trailing check in the picker list). */
  selectedId?: WorkspaceId | undefined
}

/**
 * Render the pick menu plus the adoption error dialog.
 * @param props - owner-controlled flow props.
 * @returns menu + dialog elements.
 */
export function WorkspacePickFlow({
  t,
  open,
  anchorRef,
  useWorkspaces,
  createWorkspace,
  missingDirectories,
  useDirectoryFlow,
  renderDirectoryFlow,
  onPick,
  onClose,
  menuLabels,
  addOnly = false,
  recovery,
  onBusyChange,
  side = 'bottom',
  selectedId,
}: WorkspacePickFlowProps) {
  // Without an owner-provided anchor, the menu remains hidden.
  const absentAnchor = useRef<HTMLElement>(null)
  const workspaceSnapshot = useWorkspaces(state => state)
  const workspaces = workspaceSnapshot.items
  const showSearch = !addOnly && workspaces.length > 1
  const [query, setQuery] = useState('')
  if ((!open || !showSearch) && query !== '') setQuery('')
  const [errorOpen, setErrorOpen] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)
  const [flowOpen, setFlowOpen] = useState(false)
  const [pickingFolder, setPickingFolder] = useState(false)
  const [missing, setMissing] = useState<readonly WorkspaceId[]>([])
  const [checking, setChecking] = useState(false)
  const [checkFailed, setCheckFailed] = useState(false)
  const [relocating, setRelocating] = useState<WorkspaceView | undefined>(recovery?.workspace)
  const [suggestion, setSuggestion] = useState<{ path: string; ids: readonly WorkspaceId[] }>()
  const [locateOpen, setLocateOpen] = useState(!!recovery)
  useEffect(() => {
    if (!open || addOnly || !missingDirectories) return
    let active = true
    setChecking(true)
    setCheckFailed(false)
    void missingDirectories().then((ids) => {
      if (active) setMissing(ids)
    }, (reason: unknown) => {
      console.warn('workspace folder check failed', reason)
      if (active) setCheckFailed(true)
    }).finally(() => { if (active) setChecking(false) })
    return () => { active = false }
  }, [open, addOnly, missingDirectories])
  // One picking interaction at a time: while the flow is open (native chooser
  // pending, browse dialog up) or its pick is being adopted, every other
  // menu action stays disabled — a late outcome must not race a concurrent
  // selection or adoption.
  const flowBusy = flowOpen || pickingFolder || locateOpen || suggestion !== undefined || errorOpen
  useEffect(() => { onBusyChange?.(flowBusy) }, [flowBusy, onBusyChange])

  // The occupied hole gates the picking affordance: with no composed flow the
  // entry simply is not there (the seam's documented no-flow default). The
  // framework-bound hook keeps occupancy live: flow plugins activate (and
  // HMR-reload) independently of this menu's renders.
  const flowAvailable = useDirectoryFlow(occupied => occupied)
  const dismissRecovery = recovery ? onClose : undefined
  const cancelFlow = useCallback(() => {
    dismissRecovery?.()
    setFlowOpen(false)
    setRelocating(undefined)
  }, [dismissRecovery])
  // An occupant that unloads mid-interaction leaves nobody to cancel: an
  // open flow over an empty hole withdraws so the menu actions come back.
  // flowOpen is a dependency because the flow can also OPEN over an already
  // empty hole (Choose again after the occupant unloaded with the error
  // dialog up) — that transition must snap back too, not just occupancy loss.
  useEffect(() => {
    if (flowOpen && !flowAvailable) cancelFlow()
  }, [flowOpen, flowAvailable, cancelFlow])
  const addEntries: MenuEntry[] = flowAvailable
    ? [{ id: ADD_WORKSPACE, label: menuLabels?.add ?? t('menu.addWorkspace'), icon: <IconPlusOutlineRegular size={16} />, disabled: flowBusy }]
    : []
  // With workspaces listed, the add action pins below the scroll region
  // (divider + always visible); otherwise it IS the menu.
  const pinAdd = !addOnly && workspaces.length > 0
  // The resolved name, not `t`, is the memo dependency: the bound seat keeps
  // its identity across a language switch.
  const defaultWorkspaceName = menuLabels?.defaultName ?? t('workspace.defaultName')
  const listed = useMemo(() => {
    if (!pinAdd) return []
    const rows = workspaces.map(workspace => ({
      id: workspace.workspaceId,
      title: workspaceDisplayTitle(workspace.title, defaultWorkspaceName),
      path: workspace.path,
    }))
    const suffixes = distinguishingPathSuffixes(rows)
    return rows.map(row => ({ ...row, suffix: suffixes.get(row.id) }))
  }, [pinAdd, workspaces, defaultWorkspaceName])
  const searchIndex = useMemo(() => open && showSearch
    ? new TextSearchIndex(listed, ({ title, path }) => ({ fuzzy: [title], substring: [path] }))
    : undefined, [open, showSearch, listed])
  const matching = searchIndex?.search(query) ?? listed
  const items: MenuEntry[] = pinAdd
    ? matching.map(({ id, title, path, suffix }) => ({
      id,
      // The title gives way first, so the suffix that tells the rows apart
      // stays visible; the native tooltip carries the full path.
      label: suffix === undefined && !missing.includes(id)
        ? title
        : (
          <span className={css.disambiguated} title={path}>
            <span className={css.title}>{title}</span>
            {' '}
            {suffix && <span className={css.pathSuffix}>{suffix}</span>}
            {missing.includes(id) && <span className={css.pathSuffix}>{t('folder.missing')}</span>}
          </span>
        ),
      icon: <IconFolderCloseRegular size={16} />,
      disabled: flowBusy || checking || checkFailed,
    }))
    : addEntries
  // Nothing listed and nothing to add with (a composition that mounts this
  // package without any directory-picker): an empty popover would claim a
  // choice that does not exist, so the anchor gesture shows nothing at all.
  const menuIsEmpty = !pinAdd && addEntries.length === 0

  const closeModal = useCallback((): void => {
    dismissRecovery?.()
    setRelocating(undefined)
    setErrorOpen(false)
    setModalError(null)
  }, [dismissRecovery])

  /** Keep failures on this surface and require a second, explicit choice for possible matches. */
  const adoptDirectory = useCallback(async (input: WorkspaceCreateRequest): Promise<void> => {
    setPickingFolder(true)
    setSuggestion(undefined)
    try {
      const workspace = await createWorkspace(input)
      setRelocating(undefined)
      onPick(workspace.workspaceId)
    } catch (reason) {
      const failure = reason instanceof Error && reason.name === 'WorkspaceCreateError'
        ? (reason as WorkspaceCreateError).rpcError
        : undefined
      if (failure?.code === 'workspace/possible-move') {
        setSuggestion({ path: input.path, ids: failure.details.candidates })
        return
      }
      if (failure?.code === 'workspace/invalid-path') {
        setModalError(failure.details.permissionDenied ? t('folder.permission') : t('folder.invalid'))
      } else if (failure !== undefined) {
        setModalError(t('folder.checkFailed'))
      } else {
        setModalError(reason instanceof Error ? reason.message : String(reason))
      }
      setErrorOpen(true)
    } finally {
      setPickingFolder(false)
      setFlowOpen(false)
    }
  }, [createWorkspace, onPick, t])

  const [permissionDenied, setPermissionDenied] = useState(recovery?.permissionDenied ?? false)
  const [retryError, setRetryError] = useState<string>()
  const retrying = useRef(false)
  useEffect(() => () => { retrying.current = false }, [])
  const closeLocate = useCallback(() => {
    retrying.current = false
    dismissRecovery?.()
    setLocateOpen(false)
    setRelocating(undefined)
  }, [dismissRecovery])
  const retryAccess = useCallback(() => {
    if (!missingDirectories || !relocating || retrying.current) return
    retrying.current = true
    setChecking(true)
    setRetryError(undefined)
    void missingDirectories(relocating.workspaceId).then((ids) => {
      if (!retrying.current) return
      if (ids.includes(relocating.workspaceId)) setPermissionDenied(false)
      else closeLocate()
    }, (error: unknown) => {
      if (!retrying.current) return
      const denied = error instanceof Error && 'code' in error && error.code === 'workspace/directory-unavailable'
      setRetryError(denied ? t('folder.stillDenied') : t('folder.checkFailed'))
    }).finally(() => {
      retrying.current = false
      setChecking(false)
    })
  }, [closeLocate, missingDirectories, relocating, t])
  const closeSuggestion = useCallback(() => { setSuggestion(undefined) }, [])
  const addSeparately = useCallback(() => {
    if (suggestion) void adoptDirectory({ path: suggestion.path, separate: true })
  }, [adoptDirectory, suggestion])
  const reconnect = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const item = workspaces.find(row => row.workspaceId === event.currentTarget.value)
    if (!suggestion || !item) return
    setRelocating(item)
    void adoptDirectory({ path: suggestion.path, relocate: item.workspaceId })
  }, [adoptDirectory, suggestion, workspaces])

  const openDirectoryFlow = useCallback((): void => {
    if (!recovery) onClose()
    setErrorOpen(false)
    setLocateOpen(false)
    setModalError(null)
    setFlowOpen(true)
  }, [onClose, recovery])

  const startAdd = useCallback(() => {
    setRelocating(undefined)
    openDirectoryFlow()
  }, [openDirectoryFlow])

  // A menu exists to disambiguate between targets. With no workspaces listed
  // and the add action the only entry left, the anchor gesture IS that action:
  // a one-row popover would cost a click and offer nothing to choose between.
  // The owner's open request is consumed the same way selecting the entry
  // would consume it (close the popover, raise the flow). An empty list is
  // only final once the baseline lands — until then the menu stays up with its
  // loading status instead of jumping into a flow the arriving list would have
  // made unnecessary; the add-only surface lists nothing and never waits.
  const listSettled = addOnly || workspaceSnapshot.phase === 'ready'
  const addIsTheOnlyEntry = !pinAdd && listSettled && addEntries.length === 1
  // `flowBusy` gates this exactly as it disables the equivalent menu entry: a
  // pick still being adopted owns the surface until it settles.
  useEffect(() => {
    if (open && addIsTheOnlyEntry && !flowBusy) startAdd()
  }, [open, addIsTheOnlyEntry, flowBusy, startAdd])

  /** Owner side of the flow conversation: adopt keeps the flow open (busy) until the Host answers. */
  const flowOwner: DirectoryFlowOwnerProps = {
    open: flowOpen,
    busy: pickingFolder,
    onPicked: (path) => {
      void adoptDirectory(relocating ? { path, relocate: relocating.workspaceId } : { path })
    },
    onCancel: cancelFlow,
    onError: (message) => {
      setFlowOpen(false)
      setModalError(message)
      setErrorOpen(true)
    },
  }

  const handleSelect = useCallback((id: string): void => {
    if (id === ADD_WORKSPACE) {
      startAdd()
      return
    }
    const target = workspaces.find(item => item.workspaceId === id)
    if (target && missing.includes(target.workspaceId)) {
      onClose()
      setRelocating(target)
      setLocateOpen(true)
      return
    }
    onPick(id as WorkspaceId)
  }, [onPick, startAdd, workspaces, missing, onClose])

  return (
    <>
      <Menu
        open={open && !addIsTheOnlyEntry && !menuIsEmpty}
        anchor={null}
        items={items}
        {...pinAdd ? { footer: addEntries } : {}}
        search={showSearch ? {
          label: menuLabels?.search ?? t('picker.search'),
          value: query,
          onChange: setQuery,
          emptyMessage: menuLabels?.empty ?? t('picker.noResults'),
          skipAutoFocusOnTouch: true,
        } : undefined}
        maxVisibleRows={pinAdd ? VISIBLE_WORKSPACE_ROWS : undefined}
        selectedId={selectedId}
        onSelect={handleSelect}
        onClose={onClose}
        side={side}
        portal
        anchorRef={anchorRef ?? absentAnchor}
      />
      {open && !addIsTheOnlyEntry && !menuIsEmpty && workspaceSnapshot.phase === 'pending' && <div className={css.menuStatus} role="status">{menuLabels?.loading ?? t('picker.loading')}</div>}
      {open && !addOnly && checkFailed && <div className={css.modalError} role="alert">{t('folder.checkFailed')}</div>}
      {renderDirectoryFlow(flowOwner)}
      <Modal
        open={locateOpen}
        onClose={closeLocate}
        closeLabel={t('close')}
        title={permissionDenied ? t('folderError.title') : t('folder.missing')}
        description={permissionDenied ? t('folder.permission') : t('folder.missingDescription')}
        className={clsx(css.folderDialog)}
        footer={<>
          <Button variant="outline" onClick={closeLocate}>{t('cancel')}</Button>
          {permissionDenied
            ? <Button variant="primary" disabled={!missingDirectories || checking} onClick={retryAccess}>{t('folder.retry')}</Button>
            : <Button variant="primary" disabled={!flowAvailable} onClick={openDirectoryFlow}>{t('folder.locate')}</Button>}
        </>}
      >
        <div className={css.folderPath}>{relocating?.path}</div>
        {retryError && <div className={css.modalError} role="alert">{retryError}</div>}
      </Modal>
      {suggestion && <Modal
        open
        onClose={closeSuggestion}
        closeLabel={t('close')}
        title={t('folder.possible')}
        description={t('folder.possibleDescription')}
        className={clsx(css.folderDialog)}
        footer={<>
          <Button variant="outline" onClick={closeSuggestion}>{t('cancel')}</Button>
          <Button variant="outline" onClick={addSeparately}>{t('folder.separate')}</Button>
        </>}
      >
        <div className={css.folderPath}>{suggestion.path}</div>
        {workspaces.filter(item => suggestion.ids.includes(item.workspaceId)).map(item =>
          <div className={css.candidate} key={item.workspaceId}>
            <div className={css.folderPath}>
              <div>{workspaceDisplayTitle(item.title, defaultWorkspaceName)}</div>
              <div className={css.menuStatus}>{item.path}</div>
            </div>
            <Button variant="primary" value={item.workspaceId} onClick={reconnect}>{t('folder.reconnect')}</Button>
          </div>)}
      </Modal>}
      <Modal
        open={errorOpen}
        onClose={closeModal}
        closeLabel={t('close')}
        title={t('folderError.title')}
        footer={(
          <>
            <Button variant="outline" className={css.modalAction} onClick={closeModal}>{t('cancel')}</Button>
            {/* Retrying needs an occupant to serve the flow; without one the
              * button would open a flow nobody can answer or cancel. */}
            <Button variant="primary" className={css.modalAction} disabled={!flowAvailable} onClick={openDirectoryFlow}>{t('folderError.retry')}</Button>
          </>
        )}
      >
        <div className={css.modalError} role="alert">{modalError}</div>
      </Modal>
    </>
  )
}

/**
 * The flow inputs both picker surfaces forward unchanged; each surface
 * supplies only the render function of its own directory-flow hole.
 */
type PickerSurfaceProps = Pick<
  WorkspacePickFlowProps,
  'menuLabels' | 'recovery' | 't' | 'open' | 'anchorRef' | 'useWorkspaces' | 'createWorkspace' | 'missingDirectories' | 'useDirectoryFlow' | 'selectedId' | 'onPick' | 'onClose'
>

function surfaceFlow(
  props: PickerSurfaceProps,
  renderDirectoryFlow: WorkspacePickFlowProps['renderDirectoryFlow'],
): ReactElement {
  const { t, open, anchorRef, useWorkspaces, createWorkspace, missingDirectories, useDirectoryFlow, selectedId, onPick, onClose } = props
  return (
    <WorkspacePickFlow
      {...{ t, open, anchorRef, useWorkspaces, createWorkspace, missingDirectories, useDirectoryFlow, selectedId, onPick, onClose }}
      key={props.recovery?.seq}
      menuLabels={props.menuLabels}
      recovery={props.recovery}
      renderDirectoryFlow={renderDirectoryFlow}
    />
  )
}

/**
 * The conversation empty-state registration: adapts the owner share to the
 * core flow (all state and semantics live in the flow / the owner).
 * @param props - empty-state slot props (owner share + injected creation callback).
 * @returns the flow element.
 */
export function WorkspacePicker(props: WorkspacePickerProps) {
  const { renderSlot } = props
  const missingDirectories = props.useRemoteAccess('workspace/missingDirectories') ? props.missingDirectories : undefined
  return surfaceFlow({ ...props, missingDirectories }, owner => renderSlot('conversation.hero.workspace.directoryFlow', owner))
}

/**
 * The `workspace.picker` Factory definition: the same flow for another
 * plugin's surface, under the Factory's own directory-flow hole.
 * @param props - caller input, injected creation share, and the locale seat.
 * @returns the flow element.
 */
export function WorkspacePickerFactory(props: WorkspacePickerFactoryProps) {
  const { renderSlot } = props
  const missingDirectories = props.useRemoteAccess('workspace/missingDirectories') ? props.missingDirectories : undefined
  return surfaceFlow({ ...props, missingDirectories }, owner => renderSlot('workspace.picker.directoryFlow', owner))
}
