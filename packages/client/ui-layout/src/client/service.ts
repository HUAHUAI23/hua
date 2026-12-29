/**
 * LayoutController: the cross-plugin panel-action face behind ctx.layout.
 * Panel geometry and main-panel selection live in the root layout store;
 * the current-session selection lives with the runtime sessions service, and
 * the per-session active view dissolved into ui-conversation's session store
 * (its only consumer). What remains here is the contract other plugins'
 * apply worlds reach for panel transitions (main-panel selection and sidebar toggle,
 * right-panel show/hide from ui-sidebar-right) — writes stay inside the
 * store's declared action set, shared with the root registration.
 */
import type { BoundActions, HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { createLayoutStore } from './stores.ts'

/** Identity shared by a sidebar panel entry and its main-slot occupant. */
export type MainPanelId = Branded<'MainPanelId'>

/** Root-scoped navigation state exposed to panel-aware components. */
export interface PanelInfo {
  /** Selected global panel; null displays the current Conversation. */
  readonly activePanelId: MainPanelId | null
}

/** The layout store's bound action set (framework-baked, draft params peeled). */
export type PanelActions = BoundActions<ReturnType<typeof createLayoutStore>>

/** Panel navigation and geometry actions exposed through ctx.layout. */
export interface ILayout {
  /** Selected central panel from the same root store used by `usePanelInfo`. */
  readonly panelInfo: HostObservable<PanelInfo>
  /**
   * Select a global central panel without changing the current Session.
   * @param panelId - registered main key, or null to show the Conversation.
   * @param options - An initial panel fills an untouched selection without cancelling pending navigation.
   * @throws if the selected main key is not registered; preserves the current selection.
   */
  selectPanel(panelId: MainPanelId | null, options?: { readonly initial: true }): void
  /**
   * Defer leaving a mounted panel until its editor allows the transition.
   * @param id - Panel owning the editor.
   * @param prompt - Receives a one-shot continuation superseded by later navigation.
   * @returns Unregisters this prompt.
   */
  deferPanelLeave?(id: MainPanelId, prompt: (resume: () => void) => void): () => void
  /**
   * Start an asynchronous navigation, superseding any earlier pending navigation.
   * @returns a signal aborted by the next navigation or layout disposal; check it before committing UI state.
   */
  beginNavigation(): AbortSignal
  /** Toggle the sidebar panel (closed ⟷ contract default width). */
  toggleSidebar(): void
  /**
   * Temporarily collapse the sidebar using the active profile's normal closed presentation.
   * @returns release function that reopens the sidebar at its previous width, unless the user changed the sidebar meanwhile.
   */
  collapseSidebar(): () => void
  /**
   * Report the right panel's presentation without changing its expanded state.
   * @param track - whether the normal panel width reserves a grid track,
   *   including beneath a fullscreen overlay.
   * @param fullscreen - whether the panel covers the frame and hides its outer
   *   resize handle; independent of the underlying grid track.
   */
  openRightbar(track: boolean, fullscreen: boolean): void
  /** Report the right panel as hidden: no track, no handle. */
  closeRightbar(): void
}

/** Cross-plugin panel-action face (ctx.layout). */
export class LayoutController implements ILayout {
  private readonly prompts = new Map<MainPanelId, (resume: () => void) => void>()
  private selected = false
  private navigation = new AbortController()

  /**
   * @param panels - actions of the instance shared with the root entry.
   * @param hasMainPanel - checks the live main-slot registry for a panel id.
   * @param panelInfo - root store's shared central-panel selection source.
   */
  constructor(
    private readonly panels: PanelActions,
    private readonly hasMainPanel: (id: MainPanelId) => boolean,
    readonly panelInfo: HostObservable<PanelInfo>,
  ) {}

  deferPanelLeave(id: MainPanelId, prompt: (resume: () => void) => void): () => void {
    this.prompts.set(id, prompt)
    return () => {
      if (this.prompts.get(id) === prompt) this.prompts.delete(id)
    }
  }

  /** Select a global panel or return to the Conversation. */
  selectPanel(panelId: MainPanelId | null, options?: { readonly initial: true }): void {
    if (panelId !== null && !this.hasMainPanel(panelId)) {
      throw new Error(`layout.selectPanel: main panel "${panelId}" is not registered`)
    }
    const current = this.panelInfo.getSnapshot().activePanelId
    if (options?.initial) {
      if (!this.selected && current === null) this.panels.selectPanel(panelId)
      return
    }
    this.selected = true
    const prompt = current !== null && current !== panelId && this.prompts.get(current)
    if (prompt) {
      const signal = this.beginNavigation()
      prompt(() => {
        if (signal.aborted || this.panelInfo.getSnapshot().activePanelId !== current) return
        this.navigation.abort()
        if (panelId === null || this.hasMainPanel(panelId)) this.panels.selectPanel(panelId)
      })
      return
    }
    this.navigation.abort()
    this.panels.selectPanel(panelId)
  }

  /** @returns the new pending navigation's cancellation signal. */
  beginNavigation(): AbortSignal {
    this.navigation.abort()
    this.navigation = new AbortController()
    return this.navigation.signal
  }

  /** Invalidate pending navigations when the layout owner is unloaded. */
  dispose(): void {
    this.navigation.abort()
  }

  /** Toggle the sidebar panel (closed ⟷ contract default width). */
  toggleSidebar(): void {
    this.panels.toggleSidebar()
  }

  /** @returns idempotent release function that restores the width the collapse replaced. */
  collapseSidebar(): () => void {
    this.panels.collapseSidebar()
    let held = true
    return () => {
      if (!held) return
      held = false
      this.panels.restoreSidebar()
    }
  }

  /** Report the right panel's track and fullscreen presentation. */
  openRightbar(track: boolean, fullscreen: boolean): void {
    this.panels.openRightbar(track, fullscreen)
  }

  /** Report the right panel as hidden: no track, no handle. */
  closeRightbar(): void {
    this.panels.closeRightbar()
  }
}
