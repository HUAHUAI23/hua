/**
 * Offline replay corpus types for `hua-director` goal routing and stop-point verification.
 *
 * Adapted structurally from `reference/mina/apps/api/src/modules/agent/chains/agent/turn/replay-cases.ts`
 * (declarative offline cases + expected action sequences), scoped to hua's Host services,
 * Cordis plugins, POL spend gates, and Session event model (`hua/docs/modules/DIRECTOR.md`).
 */

/** Versioned director skill names from `DIRECTOR.md` §6.2. */
export type DirectorSkillName =
  | 'director-brief'
  | 'director-look'
  | 'director-board'
  | 'director-finish'

/** Logical CHN chain names from `DIRECTOR.md` §6.2. */
export type DirectorChainName =
  | 'screenplay'
  | 'style'
  | 'assets_extract'
  | 'storyboard'
  | 'shots_compile'
  | 'watch'
  | 'review'

/** Tool and logical capability names referenced by director replay cases (`DIRECTOR.md` §6.1–6.2). */
export type DirectorCapabilityName =
  | 'skill'
  | 'canvas_read'
  | 'media_view'
  | 'doc_list'
  | 'doc_read'
  | 'asset_list'
  | 'asset_read'
  | 'ply_read'
  | 'run_read'
  | 'canvas_add_nodes'
  | 'canvas_update_node'
  | 'doc_create'
  | 'doc_save'
  | 'asset_upsert'
  | 'asset_attach_image'
  | 'shots_compile'
  | 'canvas_apply_plan'
  | 'run_cancel'
  | 'cmp_compose'
  | 'screenplay'
  | 'style'
  | 'assets_extract'
  | 'storyboard'
  | 'generate_image'
  | 'flow_run'
  | 'watch'
  | 'review'

/** Execution timing category from `DIRECTOR.md` §6.1. */
export type DirectorToolKind = 'instant' | 'job'

/** Side-effect permission tier from `DIRECTOR.md` §6.1. */
export type DirectorSideEffect = 'read' | 'draft' | 'spend'

/** Autonomy mode enforced by Host and POL (`DIRECTOR.md` §3.2). */
export type AutonomyMode = 'read-only' | 'confirm-each' | 'budget-auto'

/** High-level delivery target that determines routing and stop points. */
export type DeliveryGoal = 'storyboard-only' | 'final-cut' | 'partial-redo'

/** Why the director must pause and wait for user or policy input. */
export type PauseReason =
  | 'clarify-goal'
  | 'spend-approval'
  | 'conflict-or-disambiguation'
  | 'review-gate'
  | 'goal-reached'

/** Stage label for each action in an offline replay sequence. */
export type DirectorPhase =
  | 'inspect'
  | 'brief'
  | 'look'
  | 'board'
  | 'generate'
  | 'finish'
  | 'compose'

/** Offline document state before the user turn starts. */
export interface WorkspaceDocumentState {
  kind: 'screenplay' | 'style' | 'storyboard'
  ref: string
  version: number
  status: 'missing' | 'draft' | 'finalized'
  stale?: boolean
}

/** Offline asset state before the user turn starts. */
export interface WorkspaceAssetState {
  ref: string
  type: 'character' | 'scene' | 'prop'
  name: string
  bound: boolean
}

/** Offline shot state before the user turn starts. */
export interface WorkspaceShotState {
  shotId: string
  title: string
  status: 'uncompiled' | 'compiled' | 'generated' | 'accepted' | 'modified'
  mediaId?: string
}

/** External user edit injected before `agent/pre-step` (`DIRECTOR.md` §6.2, §10). */
export interface ExternalWorkspaceChange {
  summary: string
  affectedShotIds: readonly string[]
  basisChange: string
}

/** Offline project snapshot used as deterministic input for a replay case. */
export interface WorkspaceSnapshot {
  projectTitle: string
  documents: readonly WorkspaceDocumentState[]
  assets: readonly WorkspaceAssetState[]
  planGraph: { ref: string; version: number; stale?: boolean } | null
  shots: readonly WorkspaceShotState[]
  finalCut: { mediaId: string } | null
  externalChange?: ExternalWorkspaceChange
}

/** Pause point attached before or after an action step. */
export interface PauseGate {
  reason: PauseReason
  condition: string
  resumeSignal: string
}

/** Expected single action in a director replay sequence. */
export interface DirectorActionStep {
  id: string
  phase: DirectorPhase
  capability: DirectorCapabilityName
  kind: DirectorToolKind
  sideEffect: DirectorSideEffect
  skill?: DirectorSkillName
  targetShotIds?: readonly string[]
  requiresApproval?: boolean
  pauseBefore?: PauseGate
  pauseAfter?: PauseGate
  evidence: readonly string[]
  note: string
}

/** Index entry highlighting a mandatory stop point in the case. */
export interface MandatoryPauseSpec {
  stepId: string
  position: 'before' | 'after'
  reason: PauseReason
  description: string
}

/** Verifiable artifact or receipt required before reporting completion. */
export interface CompletionEvidenceSpec {
  artifactRef: string
  description: string
  verifiedBy: DirectorCapabilityName
}

/** Canonical IDs for the four M3 DIR-0 replay scenarios. */
export type DirectorReplayCaseId =
  | 'rainy-night-three-shots'
  | 'storyboard-only'
  | 'existing-finalized-basis'
  | 'user-edits-second-shot'

/** Complete offline input, routing constraints, pause points, and expected sequence for one scenario. */
export interface DirectorReplayCase {
  id: DirectorReplayCaseId
  title: string
  source: string
  goal: DeliveryGoal
  autonomy: AutonomyMode
  input: {
    prompt: string
    workspace: WorkspaceSnapshot
  }
  allowedCapabilities: readonly DirectorCapabilityName[]
  forbiddenCapabilities: readonly DirectorCapabilityName[]
  expectedSkills: readonly DirectorSkillName[]
  expectedSequence: readonly DirectorActionStep[]
  mandatoryPauses: readonly MandatoryPauseSpec[]
  completionEvidence: readonly CompletionEvidenceSpec[]
  preservedArtifacts?: readonly string[]
  expectedFinalSummary: {
    mustMention: readonly string[]
    mustNotClaim: readonly string[]
  }
}

/** Recorded candidate action produced by a mock or live director run for offline comparison. */
export interface CandidateAction {
  capability: DirectorCapabilityName
  skill?: DirectorSkillName
  targetShotIds?: readonly string[]
  approved?: boolean
  pausedBeforeReason?: PauseReason
  pausedAfterReason?: PauseReason
  evidence?: readonly string[]
}
