import type { ComponentType } from 'react'
import type { AgentArtifactSummary, AgentCostEstimate, AgentDirectAction, AgentExecutionSummary, AgentActionFailureCode, AgentGate, AgentSession, AgentSessionSettings } from '@mina/contracts/modules/agent-kernel'

/**
 * Panels by key (docs/design/agent-plaza/08 §5). The session shell renders whichever panel an
 * artifact names and knows nothing about what it shows; a capability pack's web part registers
 * its panels here.
 */
export interface WorkspacePanelProps {
  session: AgentSession
  artifact: AgentArtifactSummary
  /** Puts something the person pointed at into the composer. */
  onReviewEditing?(gateId: string | undefined): void
  onConfirmBrief?(item: { label: string; value: string }): Promise<boolean>
  onPoint(selection: { kind: string; id: string; label?: string }): void
  /** Sends the agent a message about these items, as if written in the composer while pointing at them. */
  onAsk(input: { text: string; selection: ReadonlyArray<{ kind: string; id: string; label?: string }> }): Promise<boolean>
  /** What running a tool directly would cost, or why it cannot run; nothing starts. */
  onEstimate(action: WorkspaceAction, refresh?: boolean): Promise<WorkspaceQuote>
  /** Runs a tool the person chose: the exact call, with no model step. Undefined when the request failed. */
  onAct(action: WorkspaceAction): Promise<{ status: string; summary: string; code?: AgentActionFailureCode | undefined; executionPlan?: AgentExecutionSummary | undefined } | undefined>
}

/** A tool the person runs from a panel, with the arguments the panel set. */
export type WorkspaceAction = Omit<AgentDirectAction, 'clientRequestId'> & { clientRequestId?: string }
export interface WorkspaceQuote {
  sessionId: string
  gateId?: string | undefined
  request: WorkspaceAction
  estimate?: AgentCostEstimate | undefined
  executionPlan?: AgentExecutionSummary | undefined
  refusal?: string | undefined
  refusalCode?: AgentActionFailureCode | undefined
  retry?: boolean
  unavailable?: boolean
}

const panels = new Map<string, ComponentType<WorkspacePanelProps>>()

export const registerWorkspacePanels = (entries: Readonly<Record<string, ComponentType<WorkspacePanelProps>>>): void => {
  for (const [key, panel] of Object.entries(entries)) panels.set(key, panel)
}

export const workspacePanel = (key: string): ComponentType<WorkspacePanelProps> | undefined => panels.get(key)

/**
 * A pack's own entries in the workspace's overflow menu (opening the full editors, keeping the
 * work), rendered as menu items. The shell shows the menu only when a pack registered some.
 */
export interface WorkspaceMenuProps { session: AgentSession }
const menus = new Map<string, ComponentType<WorkspaceMenuProps>>()
export const registerWorkspaceMenu = (pack: string, menu: ComponentType<WorkspaceMenuProps>): void => { menus.set(pack, menu) }
export const workspaceMenu = (pack: string): ComponentType<WorkspaceMenuProps> | undefined => menus.get(pack)

/**
 * What a pack's workspace starts from, chosen before the session begins (production: the
 * generation settings, as a new canvas asks for them). The start page opens it before the first
 * message is sent, and passes what was chosen through as the session's setup for that pack.
 */
export interface SessionSetupProps {
  value: unknown
  onChange(next: unknown): void
  open: boolean
  onOpenChange(open: boolean): void
  onConfirm(): void
  /** The dialog is the last step before the session starts, so its button says so. */
  starting: boolean
}
export interface SessionSetup {
  /** What is offered first: the person's last choice, or nothing chosen. */
  initial(): unknown
  /** Remembers what was used, for the next session. */
  remember(value: unknown): void
  /** Session-level choices (for example editing mode) kept beside pack-specific setup. */
  sessionSettings?(value: unknown): Partial<AgentSessionSettings>
  Setup: ComponentType<SessionSetupProps>
}
const setups = new Map<string, SessionSetup>()
export const registerSessionSetup = (pack: string, setup: SessionSetup): void => { setups.set(pack, setup) }
export const sessionSetup = (pack: string): SessionSetup | undefined => setups.get(pack)

/** A pack's control in the session header (production: its generation settings), shown while the session uses that pack. */
export interface SessionControlProps { session: AgentSession }
const controls = new Map<string, ComponentType<SessionControlProps>>()
export const registerSessionControl = (pack: string, control: ComponentType<SessionControlProps>): void => { controls.set(pack, control) }
export const sessionControl = (pack: string): ComponentType<SessionControlProps> | undefined => controls.get(pack)

/**
 * What a pack needs the person to decide, above the composer: a problem only they can fix, with
 * the action that fixes it. It renders nothing when there is nothing to decide.
 */
export interface SessionNoticeProps extends Pick<WorkspacePanelProps, 'session' | 'onEstimate' | 'onAct'> {
  openPanel(panel: string): void
}
const notices = new Map<string, ComponentType<SessionNoticeProps>>()

/**
 * What a review shows of its artifact (docs/design/agent-plaza/14 §4): the parts the work changed,
 * as the person sees them (an asset state's image), never the summary written for the model.
 * It renders nothing when it has nothing to show.
 */
export interface ReviewPreviewProps { session: AgentSession; changes?: AgentGate['payload']['changes']; reviewKey?: string | undefined; artifact: NonNullable<AgentGate['payload']['artifact']> }
const previews = new Map<string, ComponentType<ReviewPreviewProps>>()
export const registerReviewPreview = (pack: string, preview: ComponentType<ReviewPreviewProps>): void => { previews.set(pack, preview) }
export const reviewPreview = (pack: string): ComponentType<ReviewPreviewProps> | undefined => previews.get(pack)
export const registerSessionNotice = (pack: string, notice: ComponentType<SessionNoticeProps>): void => { notices.set(pack, notice) }
export const sessionNotice = (pack: string): ComponentType<SessionNoticeProps> | undefined => notices.get(pack)
