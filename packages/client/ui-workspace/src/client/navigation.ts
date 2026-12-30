/** Workspace archive and directory UI capability. */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { AccessEffect, RemoteEndpoint } from '@deepseek-ai/dsh-api-remote-access/client'
import type { ClientRemote, DirectoryListing, RemoteFailure } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  ISessions,
  SessionCreateError,
  SessionForkError,
  SessionBinding,
  SessionReference,
  SessionTarget,
  SessionListState,
} from '@deepseek-ai/dsh-api-session-controller/client'
// Type-only: pulls the `agentPreset` Session projection value into this program.
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import type {
  IWorkspaces, WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { DraftInitializationOptions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { RowToast } from './contract/slots.ts'
import { pinOrderAccounts, pinOrderSource } from './pin-order.ts'
import { RecentSessionViews } from './recent-views.ts'
import type { WorkspaceViewStoreActions } from './stores.ts'

interface RestoredBlank {
  readonly workspaceId: WorkspaceId
  readonly sessionId: SessionId
  readonly agentPreset?: string
}

type StartupAction = { panel: MainPanelId } | { session: StartSessionOptions | undefined }

interface MainSelection {
  readonly sessionId?: SessionId
  readonly subagentAddress?: SubagentAddress
}

/** Content preparation and Agent preset for the Session a Workspace flow opens. */
export interface StartSessionOptions extends DraftInitializationOptions {
  /** Agent preset the Session runs; the Host default when omitted. */
  readonly agentPreset?: string
}

/** Workspace archive and directory operations consumed by Client UI domains. */
export interface UiWorkspace {
  /** Retained main Session, undefined during startup and null after settling without a selection. */
  readonly mainSession: ObservableSnapshot<SessionId | null | undefined>
  /**
   * Select a Session and show its Conversation as one UI navigation action.
   * @param target - known Session identity or durable direct-parent subagent address to display.
   */
  openSession(target: SessionTarget): void
  /**
   * Show folder recovery for an opened conversation, including a canvas conversation.
   * @param sessionId - Member whose registration to check.
   * @param signal - Lifetime of an embedded view. Omit to follow the main selection.
   */
  checkSessionDirectory(sessionId: SessionId, signal?: AbortSignal): void
  /**
   * Show recovery for a workspace directory failure from a session operation.
   * @param failure - Host refusal.
   * @returns Whether a workspace dialog handles this failure.
   */
  reportDirectoryFailure(failure: RemoteFailure): boolean
  /**
   * Connect a Workspace and open its Session unless a later navigation supersedes it.
   * @param workspaceId - target Workspace.
   * @param beforeOpen - optional synchronous preparation for the selected Session,
   * skipped after supersession; a throw aborts the open and releases the retained reference.
   * @param options - choices for the Session the connection creates or reuses.
   * @returns completion; a superseded request may create a Session but does not open it.
   * @throws on failure; a refused creation is also shown through the Workspace
   * notice unless a later navigation or disposal superseded the request.
   */
  openWorkspace(
    workspaceId: WorkspaceId,
    beforeOpen?: (sessionId: SessionId) => void,
    options?: Pick<StartSessionOptions, 'agentPreset'>,
  ): Promise<void>
  /**
   * Fork a Session without changing the current selection.
   * @param sessionId - source Session.
   * @param onCreated - observer before the optional child-title update.
   * @param options - optional migration permission (omission keeps the Host default) and inclusive event cut.
   * @returns the child SessionId after creation and inherited-title increment.
   */
  forkSession(
    sessionId: SessionId,
    onCreated?: (childId: SessionId) => void,
    options?: Pick<Parameters<ISessions['fork']>[0], 'allowMigration' | 'atSeq'>,
  ): Promise<SessionId>
  /**
   * Resolve the Session for a new conversation in a Workspace: navigation names the first reusable
   * blank member that is unarchived, unreserved and compatible with the requested preset,
   * and the Host reuses it under the requested preset or its default, creating another Session when it
   * reuses none. Concurrent calls for the same Workspace and preset share one attempt.
   * @param workspaceId - target Workspace.
   * @param options - choices for the created or reused Session.
   * @returns a Session already addressable through the Session Controller.
   */
  connectWorkspace(workspaceId: WorkspaceId, options?: Pick<StartSessionOptions, 'agentPreset'>): Promise<SessionId>
  /**
   * Open the Workspace blank `connectWorkspace` resolves, so New Session returns to that blank's
   * unsent draft. A creation the Host refuses is shown through the Workspace notice and leaves the
   * selection as it was.
   * @param workspaceId - explicit target; absent inherits the current or most recent Workspace.
   * @param options - initial content, the blank's preset, and `whenDraftExists`, which decides
   * whether existing text or attachments are kept, replaced, or followed by the prompt.
   */
  startSession(workspaceId?: WorkspaceId, options?: StartSessionOptions): void
  /**
   * Open a sidebar panel after the first startup attempt, including a failed attempt.
   * @param id - Registered main panel.
   */
  selectSidebarPanel(id: MainPanelId): void
  /**
   * Archive a Session and clear it when it is the current selection.
   * @param sessionId - Session to archive.
   * @param options - `stopActivity` asks the Host to stop the Session's running work instead of refusing.
   */
  archiveSession(sessionId: SessionId, options?: { readonly stopActivity?: boolean }): Promise<void>
  /**
   * Unarchive a Session, restoring it to its recorded Workspace position.
   * @param sessionId - Session to unarchive.
   */
  unarchiveSession(sessionId: SessionId): Promise<void>
  /**
   * Pin a Session on the Host, then lead it in its accounts' saved orders
   * (its Workspace group or Ungrouped, and the flat list). The order write
   * reads the memberships current at completion, so reorders that landed
   * while the Host call was pending keep their positions.
   * @param sessionId - Session to pin.
   */
  pinSession(sessionId: SessionId): Promise<void>
  /**
   * Unpin a Session on the Host; saved positions stay as they are.
   * @param sessionId - Session to unpin.
   */
  unpinSession(sessionId: SessionId): Promise<void>
  /**
   * Archive every unarchived Session of one Workspace and clear the current
   * selection when it is among them. Archives nothing while any of them runs.
   * @param workspaceId - Workspace whose Sessions are archived.
   * @returns the Sessions this call archived, in Workspace order.
   */
  archiveAllSessions(workspaceId: WorkspaceId): Promise<readonly SessionId[]>
  /**
   * Open the Host-native directory picker.
   * @returns the selected directory, or null when cancelled.
   */
  pickDirectory(): Promise<string | null>
  /**
   * List one Host directory level.
   * @param path - directory path; absent selects the Host home.
   * @param signal - cancellation for a superseded scan.
   * @returns directory entries and breadcrumb ancestry.
   */
  listDirectory(path?: string, signal?: AbortSignal): Promise<DirectoryListing>
  /**
   * Create a child directory.
   * @param path - existing parent directory.
   * @param name - child directory name.
   * @returns created absolute path.
   */
  createDirectory(path: string, name: string): Promise<string>
  /**
   * Keep `callback`'s effects installed while the current Peer may call
   * `action` on one Workspace resource, with the semantics of
   * `ctx.remoteAccess.whenAccess`: `useWorkspaceAccess` answers the same
   * question during render.
   * @param workspaceId - the Workspace resource the guarded effects depend on.
   * @param action - endpoint action the guarded effects depend on.
   * @param callback - creates one disposer or an iterable of disposers.
   * @returns idempotent disposer owned by the caller's Cordis fiber.
   */
  whenAccess(workspaceId: WorkspaceId, action: RemoteEndpoint, callback: () => AccessEffect): () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Cross-Controller Workspace navigation and directory UI capability. */
    uiWorkspace: UiWorkspace
  }
}

/** Structured directory failure exposed to directory UI consumers. */
export class DirectoryBrowseError extends Error {
  override readonly name = 'DirectoryBrowseError'

  /** @param rpcError - Host directory business failure. */
  constructor(readonly rpcError: RemoteFailure) {
    super(`directory browse failed: ${rpcError.code}: ${rpcError.message}`)
  }
}

/** Implements Workspace archive and directory UI operations. */
class UiWorkspaceService extends Service implements UiWorkspace {
  /** The latest in-flight connection per Workspace; a request joins it only when both name the same preset. */
  private readonly connecting = new Map<WorkspaceId, {
    readonly agentPreset: string | undefined
    readonly attempt: Promise<SessionId>
  }>()
  private readonly lifetime = new AbortController()
  private readonly selection = createSnapshotStore<MainSelection>(
    {}, { persist: { name: 'dsh.sessions.current' } },
  )
  private mainReference: SessionReference | undefined
  private readonly recentViews: RecentSessionViews
  private initial: 'waiting' | 'connecting' | 'done' = 'waiting'
  private readonly startup = new AbortController()
  private recovery?: AbortController
  private startupAction?: { action: StartupAction; signal: AbortSignal }
  readonly mainSession = createSnapshotStore<SessionId | null | undefined>(undefined)

  /**
   * @param ctx - Client root Context.
   * @param directoryPicker - the directory-picking Remote namespace.
   * @param workspaces - pure Workspace Controller.
   * @param sessions - pure Session Controller.
   * @param view - the browser's viewing-store write set (one instance shared with its registration).
   * @param notify - show one notice through the Workspace notice channel.
   * @param recentViewLimit - Host-synced count of recently viewed Sessions needing no attention kept
   * besides the main-view Session; absent until a value arrives, and followed while it changes.
   */
  constructor(
    ctx: Context,
    private readonly directoryPicker: ClientRemote['directoryPicker'],
    private readonly workspaces: IWorkspaces,
    private readonly sessions: ISessions,
    private readonly view: Pick<WorkspaceViewStoreActions, 'pinSessionOrder' | 'placeForkOrder' | 'rememberFork'>,
    private readonly notify: (toast: RowToast) => void,
    recentViewLimit: ObservableSnapshot<number | undefined>,
  ) {
    super(ctx, 'uiWorkspace')
    this.recentViews = new RecentSessionViews(sessions, workspaces, ctx.uiSession.sessionStatus, recentViewLimit)
    ctx.effect(() => {
      const stop = this.watchNavigation()
      const stopRecentViews = this.recentViews.start()
      return () => {
        stop()
        this.cancelStartup()
        const reference = this.mainReference
        this.mainReference = undefined
        reference?.release()
        stopRecentViews()
      }
    }, 'ui-workspace: Workspace navigation policy')
  }

  connectWorkspace(workspaceId: WorkspaceId, options: Pick<StartSessionOptions, 'agentPreset'> = {}): Promise<SessionId> {
    return this.connectBlank(workspaceId, options)
  }

  /**
   * @param reuse - preset for the reused or created blank.
   */
  private async connectBlank(
    workspaceId: WorkspaceId,
    reuse: Pick<StartSessionOptions, 'agentPreset'>,
  ): Promise<SessionId> {
    const workspace = this.workspaces.list.getSnapshot().items
      .find(item => item.workspaceId === workspaceId)
    if (workspace === undefined) {
      throw new Error(`uiWorkspace.connectWorkspace: unknown workspace ${workspaceId}`)
    }
    const inflight = this.connecting.get(workspaceId)
    if (inflight !== undefined && inflight.agentPreset === reuse.agentPreset) return inflight.attempt

    const attempt = this.createInWorkspace(workspace, reuse).finally(() => {
      if (this.connecting.get(workspaceId)?.attempt === attempt) this.connecting.delete(workspaceId)
    })
    this.connecting.set(workspaceId, { agentPreset: reuse.agentPreset, attempt })
    return attempt
  }

  /** Name the first reusable member blank; a requested preset also skips blanks listing another preset. */
  private createInWorkspace(workspace: WorkspaceView, options: Pick<StartSessionOptions, 'agentPreset'>): Promise<SessionId> {
    const archived = this.workspaces.list.getSnapshot().archivedSessionIds
    const sessions = this.sessions.list.getSnapshot()
    const blank = sessions.ids.find((id) => {
      const summary = sessions.byId[id]
      const listed = summary?.projectionValues?.agentPreset
      return summary !== undefined && summary.blank && summary.cwd === workspace.path
        && workspace.sessionIds.includes(id) && !archived.includes(id)
        && !this.ctx.bail('workspace/blank-reserved', id)
        && (options.agentPreset === undefined || typeof listed !== 'string' || listed === options.agentPreset)
    })
    return this.createNamed({
      workspaceId: workspace.workspaceId,
      ...(blank === undefined ? {} : { sessionId: blank }),
      ...(options.agentPreset === undefined ? {} : { agentPreset: options.agentPreset }),
    })
  }

  /**
   * Create through the Host. A named blank the Host declined may still read as
   * blank from stale cached list metadata, which hides it from the Session tree;
   * its projections are reloaded so the row reflects its log.
   */
  private async createNamed(request: {
    readonly workspaceId: WorkspaceId
    readonly sessionId?: SessionId
    readonly agentPreset?: string
  }): Promise<SessionId> {
    const sessionId = await this.sessions.create(request)
    const named = request.sessionId
    if (named !== undefined && named !== sessionId) {
      void this.sessions.refreshProjections(named).catch((reason: unknown) => {
        console.warn('declined blank Session projection reload failed:', reason)
      })
    }
    return sessionId
  }

  /**
   * Reopen a saved blank Session under the preset its log recorded, or under
   * the Host default once that preset no longer activates. Listed values are
   * cached hints that can lag the log after an unclean Host exit, so the
   * Session's projections are reloaded before the preset is read; a Session
   * that still awaits a format migration reloads only those cached hints.
   */
  private async restoreBlank(workspaceId: WorkspaceId, sessionId: SessionId): Promise<RestoredBlank> {
    await this.sessions.refreshProjections(sessionId)
    this.startup.signal.throwIfAborted()
    const recorded = this.sessions.list.getSnapshot().byId[sessionId]?.projectionValues?.agentPreset
    const request = { workspaceId, sessionId }
    if (typeof recorded !== 'string') return { workspaceId, sessionId: await this.createNamed(request) }
    try {
      const id = await this.createNamed({ ...request, agentPreset: recorded })
      return { workspaceId, sessionId: id, agentPreset: recorded }
    } catch (error: unknown) {
      this.startup.signal.throwIfAborted()
      const code = sessionCreateErrorOf(error)?.rpcError.code
      if (code !== 'agent-preset/not-found' && code !== 'agent-preset/invalid') throw error
      return { workspaceId, sessionId: await this.createNamed(request) }
    }
  }

  reportDirectoryFailure(failure: RemoteFailure): boolean {
    if (failure.code !== 'workspace/directory-unavailable') return false
    const { workspaceId, reason } = failure.details
    const workspace = this.workspaces.list.getSnapshot().items.find(item => item.workspaceId === workspaceId)
    if (!workspace) return false
    this.notify({ kind: 'directoryUnavailable', workspace, permissionDenied: reason === 'permission-denied' })
    return true
  }

  checkSessionDirectory(sessionId: SessionId, signal?: AbortSignal): void {
    const workspace = this.workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(sessionId))
    if (!workspace) return
    const { workspaceId } = workspace
    const access = this.ctx.get('remoteAccess')
    if (access && !access.source('workspace', workspaceId, 'workspace/missingDirectories').getSnapshot()) return
    const selection = this.mainReference
    const current = () => !this.lifetime.signal.aborted
      && (signal ? !signal.aborted : selection === this.mainReference && selection?.sessionId === sessionId)
      && this.workspaces.list.getSnapshot().items.some(item => item.workspaceId === workspaceId && item.path === workspace.path)
    void this.workspaces.missingDirectories(workspaceId).then((ids) => {
      if (current() && ids.includes(workspaceId)) {
        this.notify({ kind: 'directoryUnavailable', workspace, permissionDenied: false })
      }
    }, (error: unknown) => {
      if (!current()) return
      if (error instanceof Error && 'code' in error && error.code === 'workspace/directory-unavailable') {
        this.notify({ kind: 'directoryUnavailable', workspace, permissionDenied: true })
      } else {
        this.notify({ kind: 'createFailed', message: this.ctx.locale.bind('workspace')('folder.checkFailed') })
      }
    })
  }

  private reportCreationFailure(error: unknown): void {
    const failure = sessionCreateErrorOf(error)?.rpcError
    if (failure && this.reportDirectoryFailure(failure)) return
    this.notify({ kind: 'createFailed', message: creationFailureMessage(error) })
  }

  openSession(target: SessionTarget): void {
    this.cancelStartup()
    try {
      this.replaceMain(target, this.lifetime.signal, 'reveal')
    } finally {
      this.settleSelection()
    }
  }

  openWorkspace(
    workspaceId: WorkspaceId,
    beforeOpen?: (sessionId: SessionId) => void,
    options: Pick<StartSessionOptions, 'agentPreset'> = {},
  ): Promise<void> {
    this.cancelStartup()
    return this.revealBlank(workspaceId, beforeOpen, options).finally(() => { this.settleSelection() })
  }

  private async revealBlank(
    workspaceId: WorkspaceId,
    beforeOpen: ((sessionId: SessionId) => void) | undefined,
    reuse: Pick<StartSessionOptions, 'agentPreset'>,
    restored?: RestoredBlank,
  ): Promise<void> {
    const navigation = AbortSignal.any([this.ctx.layout.beginNavigation(), this.lifetime.signal])
    if (restored && restored.agentPreset === reuse.agentPreset) {
      beforeOpen?.(restored.sessionId)
      if (!navigation.aborted) this.ctx.layout.selectPanel(null)
      return
    }
    let sessionId: SessionId
    try {
      // A freshly created blank may have neither cwd nor Workspace membership in the Client yet.
      if (restored && (restored.agentPreset === undefined || reuse.agentPreset === undefined)) {
        sessionId = await this.createNamed({ workspaceId, sessionId: restored.sessionId, ...reuse })
      } else {
        sessionId = await this.connectBlank(workspaceId, reuse)
      }
    } catch (error: unknown) {
      if (!navigation.aborted) this.reportCreationFailure(error)
      throw error
    }
    if (navigation.aborted) return
    this.replaceMain(sessionId, navigation, 'reveal', beforeOpen)
  }

  async forkSession(
    sessionId: SessionId,
    onCreated?: (childId: SessionId) => void,
    options?: Pick<Parameters<ISessions['fork']>[0], 'allowMigration' | 'atSeq'>,
  ): Promise<SessionId> {
    return this.sessions.fork({
      sessionId,
      increaseTitle: true,
      onCreated: (childId) => {
        if (!this.lifetime.signal.aborted) this.view.rememberFork(childId, sessionId)
        onCreated?.(childId)
        this.placeFork(childId, sessionId)
      },
      ...options?.allowMigration === undefined ? {} : { allowMigration: options.allowMigration },
      ...options?.atSeq === undefined ? {} : { atSeq: options.atSeq },
    }).catch((error: unknown) => {
      if (!this.lifetime.signal.aborted && error instanceof Error && error.name === 'SessionForkError') {
        this.reportDirectoryFailure((error as SessionForkError).rpcError)
      }
      throw error
    })
  }

  /**
   * Save a Manual fork child directly above its source in each order that lists the source:
   * the source's group or Ungrouped, and the flat list. An order that already saves the child keeps
   * its position. Owner disposal or a pending Workspace list suppresses the write.
   */
  private placeFork(childId: SessionId, sourceId: SessionId): void {
    const { items, pinnedSessionIds, archivedSessionIds, phase } = this.workspaces.list.getSnapshot()
    if (this.lifetime.signal.aborted || phase !== 'ready') return
    this.view.placeForkOrder(
      childId,
      sourceId,
      pinOrderAccounts(items, sourceId),
      pinOrderSource(items, this.sessions.list.getSnapshot(), { pinnedSessionIds, archivedSessionIds }),
    )
  }

  /** Only the latest user navigation may reveal a panel after startup. */
  private deferUntilSelected(action: StartupAction): boolean {
    if (this.initial === 'done' || this.mainSession.getSnapshot() !== undefined) return false
    this.startupAction = { action, signal: this.ctx.layout.beginNavigation() }
    this.reconcileNavigation()
    return true
  }

  selectSidebarPanel(id: MainPanelId): void {
    if (!this.deferUntilSelected({ panel: id })) this.ctx.layout.selectPanel(id)
  }

  startSession(workspaceId?: WorkspaceId, options?: StartSessionOptions): void {
    if (workspaceId === undefined && this.deferUntilSelected({ session: options && { ...options } })) return
    this.startInWorkspace(workspaceId, options)
  }

  private startInWorkspace(workspaceId?: WorkspaceId, options?: StartSessionOptions, restored?: RestoredBlank): void {
    const { agentPreset, ...draft } = options ?? {}
    const draftOptions = options === undefined ? undefined : draft
    const initializeDraft = draftOptions !== undefined && (draftOptions.prompt !== undefined
      || (draftOptions.whenDraftExists ?? (draftOptions.clearPreviousDraft === true ? 'replace' : 'keep')) === 'replace')
    const workspace = this.workspaces.list.getSnapshot()
    const sessions = this.sessions.list.getSnapshot()
    const current = this.mainReference?.sessionId
    const currentWorkspaceId = current === undefined
      ? undefined
      : workspace.items.find(item => item.sessionIds.includes(current))?.workspaceId
    const recent = workspace.phase === 'ready' && sessions.phase === 'ready'
      ? recentWorkspace(workspace.items, sessions.byId)
      : undefined
    const target = workspaceId ?? currentWorkspaceId ?? recent
    if (target === undefined) {
      if (initializeDraft) {
        this.notify({ kind: 'createFailed', message: this.ctx.locale.bind('workspace')('draft.workspaceRequired') })
        return
      }
      this.clearMain()
      return
    }
    const prepare = initializeDraft ? (id: SessionId) => {
      const binding = this.sessions.binding(id)
      if (binding === undefined) this.draftPreparationFailed()
      this.prepareDraft(binding, draftOptions)
    } : undefined
    const preset = agentPreset === undefined ? {} : { agentPreset }
    const opening = restored
      ? this.revealBlank(target, prepare, preset, restored)
      : this.openWorkspace(target, prepare, preset)
    void opening.catch(
      (reason: unknown) => { console.warn('new session failed:', reason) },
    )
  }

  private prepareDraft(binding: SessionBinding, options: DraftInitializationOptions): void {
    const conversation = this.ctx.get('conversation')
    if (conversation === undefined) this.draftPreparationFailed()
    if (conversation.input.requestDraftInitialization(binding, options) === 'blocked') this.draftPreparationFailed()
  }

  private draftPreparationFailed(): never {
    const message = this.ctx.locale.bind('workspace')('draft.initializationFailed')
    this.notify({ kind: 'createFailed', message })
    throw new Error(message)
  }

  async archiveSession(sessionId: SessionId, options: { readonly stopActivity?: boolean } = {}): Promise<void> {
    await this.workspaces.archiveSession(sessionId, options)
    if (this.mainReference?.sessionId === sessionId) this.clearMain()
  }

  async unarchiveSession(sessionId: SessionId): Promise<void> {
    await this.workspaces.unarchiveSession(sessionId)
  }

  async archiveAllSessions(workspaceId: WorkspaceId): Promise<readonly SessionId[]> {
    const archived = await this.workspaces.archiveAllSessions(workspaceId)
    const current = this.mainReference?.sessionId
    if (current !== undefined && archived.includes(current)) this.clearMain()
    return archived
  }

  async pinSession(sessionId: SessionId): Promise<void> {
    await this.workspaces.pinSession(sessionId)
    const { items, pinnedSessionIds, archivedSessionIds } = this.workspaces.list.getSnapshot()
    this.view.pinSessionOrder(
      sessionId,
      pinOrderAccounts(items, sessionId),
      pinOrderSource(items, this.sessions.list.getSnapshot(), { pinnedSessionIds, archivedSessionIds }),
    )
  }

  async unpinSession(sessionId: SessionId): Promise<void> {
    await this.workspaces.unpinSession(sessionId)
  }

  /** Attach the first blank Session without switching panels or replacing a later selection.
   * @param workspaceId - Workspace adopted through the startup notice.
   */
  async recoverWorkspace(workspaceId: WorkspaceId): Promise<void> {
    if (this.mainReference || this.lifetime.signal.aborted) return
    this.cancelStartup()
    const recovery = new AbortController()
    this.recovery = recovery
    try {
      const sessionId = await this.connectWorkspace(workspaceId)
      if (!recovery.signal.aborted) this.replaceMain(sessionId, recovery.signal, 'preserve')
    } finally {
      if (!recovery.signal.aborted) {
        delete this.recovery
        this.settleSelection()
      }
    }
  }

  async pickDirectory(): Promise<string | null> {
    const result = await this.directoryPicker.pick()
    if (!result.ok) throw new Error(`directory picker failed: ${result.error.message}`)
    return result.value
  }

  async listDirectory(path?: string, signal?: AbortSignal): Promise<DirectoryListing> {
    const result = await this.directoryPicker.list(path, signal)
    if (!result.ok) throw new DirectoryBrowseError(result.error)
    return result.value
  }

  async createDirectory(path: string, name: string): Promise<string> {
    const result = await this.directoryPicker.createDirectory(path, name)
    if (!result.ok) throw new DirectoryBrowseError(result.error)
    return result.value
  }

  whenAccess(workspaceId: WorkspaceId, action: RemoteEndpoint, callback: () => AccessEffect): () => void {
    // `ctx.get` traces the service to the caller's Context, which then owns the controller.
    const access = this.ctx.get('remoteAccess')
    /* v8 ignore next -- this plugin injects remoteAccess, so the service is active while uiWorkspace is reachable. */
    if (access === undefined) throw new Error('ui-workspace: whenAccess requires the remoteAccess service')
    return access.whenResourceAccess('workspace', workspaceId, action, callback)
  }

  private settleSelection(): void {
    if (!this.mainReference && !this.lifetime.signal.aborted) this.mainSession.set(null)
  }

  private cancelStartup(): void {
    this.initial = 'done'
    this.startup.abort()
    this.recovery?.abort()
    delete this.recovery
    delete this.startupAction
  }

  private takeStartupAction(): StartupAction | undefined {
    const pending = this.startupAction
    delete this.startupAction
    return pending?.signal.aborted ? undefined : pending?.action
  }

  private reconcileNavigation(): void {
    if (this.lifetime.signal.aborted || this.clearArchivedCurrent() || this.initial !== 'waiting') return
    const workspace = this.workspaces.list.getSnapshot()
    const sessions = this.sessions.list.getSnapshot()
    if (workspace.phase !== 'ready' || sessions.phase !== 'ready') return
    this.initial = 'connecting'
    void this.restoreSelection(workspace, sessions).then(
      (blank) => {
        if (this.startup.signal.aborted) return
        this.initial = 'done'
        this.settleSelection()
        const action = this.takeStartupAction()
        if (!action) return
        if ('panel' in action) this.ctx.layout.selectPanel(action.panel)
        else this.startInWorkspace(blank?.workspaceId, action.session, blank)
      },
      (reason: unknown) => {
        if (this.startup.signal.aborted) return
        this.initial = 'waiting'
        this.mainSession.set(null)
        const action = this.takeStartupAction()
        if (action) {
          if ('panel' in action) this.ctx.layout.selectPanel(action.panel)
          this.reportCreationFailure(reason)
        } else {
          const failure = sessionCreateErrorOf(reason)?.rpcError
          if (failure) this.reportDirectoryFailure(failure)
        }
        console.warn('initial Session restoration failed:', reason)
      },
    )
  }

  private watchNavigation(): () => void {
    const reconcile = (): void => { this.reconcileNavigation() }
    const disposeWorkspaces = this.workspaces.list.subscribe(reconcile)
    const disposeSessions = this.sessions.list.subscribe(reconcile)
    reconcile()
    return () => {
      this.lifetime.abort()
      disposeSessions()
      disposeWorkspaces()
    }
  }

  /** @returns The acquired blank and its effective preset, independent of catalog publication. */
  private async restoreSelection(workspaces: WorkspaceSnapshot, sessions: SessionListState): Promise<RestoredBlank | undefined> {
    const { signal } = this.startup
    const saved = this.selection.getSnapshot()
    if (saved.subagentAddress !== undefined) {
      this.replaceMain(saved.subagentAddress, signal, 'preserve')
      return undefined
    }
    const summary = saved.sessionId === undefined ? undefined : sessions.byId[saved.sessionId]
    const workspace = summary === undefined ? undefined
      : workspaces.items.find(item => item.sessionIds.includes(summary.id))
    const reserved = summary?.blank && this.ctx.bail('workspace/blank-reserved', summary.id)
    if (summary !== undefined && !reserved && (!summary.blank || workspace === undefined)) {
      this.replaceMain(summary.id, signal, 'preserve')
      return undefined
    }
    let blank: RestoredBlank | undefined
    if (summary !== undefined && !reserved && workspace !== undefined && summary.cwd === workspace.path
      && !workspaces.archivedSessionIds.includes(summary.id)) {
      blank = await this.restoreBlank(workspace.workspaceId, summary.id)
    } else {
      let target = workspace?.workspaceId ?? recentWorkspace(workspaces.items, sessions.byId)
      if (target === undefined && workspaces.items.length === 0 && sessions.ids.length === 0) {
        try {
          target = (await this.workspaces.initializeDefault(signal))?.workspaceId
        } catch (_error: unknown) {
          if (!signal.aborted) this.notify({ kind: 'defaultWorkspaceFailed' })
        }
      }
      if (signal.aborted || target === undefined) return undefined
      blank = { workspaceId: target, sessionId: await this.connectWorkspace(target) }
    }
    if (signal.aborted) return undefined
    this.replaceMain(blank.sessionId, signal, 'preserve')
    return blank
  }

  /** @returns true when an archived current selection was cleared. */
  private clearArchivedCurrent(): boolean {
    const current = this.mainReference?.sessionId
    if (current === undefined
      || !this.workspaces.list.getSnapshot().archivedSessionIds.includes(current)) return false
    this.clearMain()
    return true
  }

  private clearMain(): void {
    this.cancelStartup()
    const previous = this.mainReference
    this.mainReference = undefined
    this.selection.set({})
    this.mainSession.set(null)
    this.recentViews.show(undefined)
    previous?.release()
    this.ctx.layout.selectPanel(null)
  }

  private replaceMain(
    target: SessionTarget,
    signal: AbortSignal,
    panel: 'reveal' | 'preserve',
    beforeOpen?: (sessionId: SessionId) => void,
  ): void {
    signal.throwIfAborted()
    const reference = this.sessions.retain(target, { source: 'mainView', facets: { conversation: true } })
    try {
      signal.throwIfAborted()
      beforeOpen?.(reference.sessionId)
      if (signal.aborted) {
        reference.release()
        return
      }
      const subagentAddress = typeof target === 'string'
        ? this.sessions.subagentAddress(reference.sessionId)
        : target
      this.selection.set({
        sessionId: reference.sessionId,
        ...(subagentAddress === undefined ? {} : { subagentAddress }),
      })
    } catch (error: unknown) {
      reference.release()
      throw error
    }
    const previous = this.mainReference
    this.mainReference = reference
    if (this.sessions.list.getSnapshot().byId[reference.sessionId]) this.checkSessionDirectory(reference.sessionId)
    // Both main references are held here, so the previous Session moves to the recent views without a gap.
    this.recentViews.show(reference.sessionId)
    previous?.release()
    this.mainSession.set(reference.sessionId)
    if (panel === 'reveal') this.ctx.layout.selectPanel(null)
  }

}

/**
 * `error` as the Session Controller's creation failure, or undefined when it
 * is not one. Client plugin bundles do not share error-class identity, so the
 * name decides.
 */
function sessionCreateErrorOf(error: unknown): SessionCreateError | undefined {
  return error instanceof Error && error.name === 'SessionCreateError' ? error as SessionCreateError : undefined
}

/**
 * The words a failed Session creation is reported in: a Host refusal keeps its
 * stable code and message; any other failure keeps its own message.
 */
function creationFailureMessage(error: unknown): string {
  const refused = sessionCreateErrorOf(error)
  if (refused !== undefined) return `${refused.rpcError.code}: ${refused.rpcError.message}`
  return error instanceof Error ? error.message : String(error)
}

/** Stable tie-breaking follows Host Workspace order. */
function recentWorkspace(
  workspaces: readonly WorkspaceView[],
  sessions: SessionListState['byId'],
): WorkspaceId | undefined {
  let selected: WorkspaceId | undefined
  let selectedTime = Number.NEGATIVE_INFINITY
  let newest: WorkspaceId | undefined
  let newestTime = Number.NEGATIVE_INFINITY
  for (const workspace of workspaces) {
    const createdAt = Date.parse(workspace.createdAt)
    if (newest === undefined || createdAt > newestTime) {
      newest = workspace.workspaceId
      newestTime = createdAt
    }
    for (const sessionId of workspace.sessionIds) {
      const session = sessions[sessionId]
      if (session !== undefined && session.updatedAt > selectedTime) {
        selected = workspace.workspaceId
        selectedTime = session.updatedAt
      }
    }
  }
  return selected ?? newest
}

export { UiWorkspaceService }
