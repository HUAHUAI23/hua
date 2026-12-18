/**
 * Table-driven fixture schema for PLY episodic progression and staleness paths.
 *
 * Data files in this directory are plain JSON so downstream PLY-2b/PLY-2c suites
 * can load inputs and expected positions or version paths independently of any
 * runtime package implementation.
 */

/** Position coordinate for a series-wide (`episode: null`) or episodic step. */
export interface FixturePosition {
  readonly stageId: string
  readonly stepId: string
  readonly episode: number | null
}

/** Input selector declared on a method step. */
export type FixtureContextRef =
  | { readonly kind: 'source' }
  | { readonly kind: 'step'; readonly stageId: string; readonly stepId: string }
  | { readonly kind: 'follows_delivery'; readonly stageId: string }
  | { readonly kind: 'continuity'; readonly count: number }

/** Step definition inside a playbook method fixture. */
export interface FixtureStepDefinition {
  readonly id: string
  readonly title: string
  readonly scope: 'series' | 'episode'
  readonly context: readonly FixtureContextRef[]
}

/** Episodic configuration for a stage in a playbook method fixture. */
export interface FixtureEpisodicConfig {
  readonly batchSize: number
  readonly resumeStep: string
  readonly follows?: string
  readonly continuity: number
}

/** Stage definition inside a playbook method fixture. */
export interface FixtureStageDefinition {
  readonly id: string
  readonly title: string
  readonly steps: readonly FixtureStepDefinition[]
  readonly episodic?: FixtureEpisodicConfig
}

/** Method snapshot used by progression and staleness fixtures. */
export interface FixtureMethodDefinition {
  readonly id: string
  readonly name: string
  readonly language: string
  readonly formatVersion: number
  readonly stages: readonly FixtureStageDefinition[]
  readonly delivery: {
    readonly stageId: string
    readonly stepId: string
  }
}

/** Episode entry in a script's episode directory. */
export interface FixtureEpisodeSpec {
  readonly episode: number
  readonly title: string
}

/** Inclusive episode range for one batch partition. */
export interface FixtureBatchRange {
  readonly index: number
  readonly from: number
  readonly to: number
}

/** Waiting reason when a target position cannot run yet. */
export interface FixtureWaitingItem {
  readonly kind: 'previous_step' | 'follows_episode' | 'continuity_gap' | 'previous_stage'
  readonly requiredPosition: FixturePosition
  readonly detail: string
}

/** Adopted checkpoint record for progression fixtures. */
export interface FixtureAdoptedRecord {
  readonly position: FixturePosition
  readonly seq: number
  readonly documentId: string
  readonly version: number
}

/** Pending candidate record (awaiting human decision, not adopted). */
export interface FixturePendingCandidate {
  readonly position: FixturePosition
  readonly runId: string
  readonly decision?: 'pending' | 'rejected'
}

/** Expected state at one observation point in a progression scenario. */
export interface FixtureProgressionExpectation {
  readonly label: string
  readonly adopted: readonly FixtureAdoptedRecord[]
  readonly pending?: readonly FixturePendingCandidate[]
  readonly focusPosition?: FixturePosition
  readonly expectedBatch?: FixtureBatchRange | null
  readonly expectedNextPosition: FixturePosition | null
  readonly expectedStageCompleted?: boolean
  readonly expectedContinuityEpisodes?: readonly number[]
  readonly expectedWaiting?: readonly FixtureWaitingItem[]
  readonly expectedPreservedAdoptedVersion?: number
}

/** One progression scenario case. */
export interface FixtureProgressionCase {
  readonly id: string
  readonly title: string
  readonly portedFrom: readonly string[]
  readonly tags: readonly string[]
  readonly method: FixtureMethodDefinition
  readonly episodes: readonly FixtureEpisodeSpec[]
  readonly expectedBatches?: readonly FixtureBatchRange[]
  readonly observations: readonly FixtureProgressionExpectation[]
}

/** One method-publish validation case (valid or invalid). */
export interface FixtureMethodValidationCase {
  readonly id: string
  readonly title: string
  readonly portedFrom: readonly string[]
  readonly tags: readonly string[]
  readonly method: FixtureMethodDefinition
  readonly expectedValid: boolean
  readonly expectedErrorCode?: 'HUA_PLY_INVALID_METHOD'
  readonly expectedInvalidRef?: string
}

/** Root JSON payload for `progression.fixtures.json`. */
export interface ProgressionFixtureSet {
  readonly schemaVersion: 1
  readonly specRef: string
  readonly portedFrom: readonly string[]
  readonly cases: readonly FixtureProgressionCase[]
  readonly methodValidationCases: readonly FixtureMethodValidationCase[]
}

/** Document state in DOC for staleness fixtures. */
export interface FixtureDocumentState {
  readonly documentId: string
  readonly currentVersion: number
  readonly deleted?: boolean
}

/** Direct basis entry recorded on a checkpoint. */
export interface FixtureBasisInput {
  readonly documentId: string
  readonly version: number
  readonly sourcePosition: FixturePosition | null
  readonly sourceSeq?: number
}

/** Adopted checkpoint with recorded inputs for staleness fixtures. */
export interface FixtureCheckpointSnapshot {
  readonly id: string
  readonly position: FixturePosition
  readonly seq: number
  readonly parentId: string | null
  readonly documentId: string
  readonly version: number
  readonly inputs: readonly FixtureBasisInput[]
}

/** One hop in a version-staleness propagation path. */
export interface FixtureVersionHop {
  readonly position: FixturePosition | null
  readonly documentId: string
  readonly expectedVersion: number
  readonly currentVersion: number | null
  readonly reason: 'version_changed' | 'upstream_stale' | 'unconfirmed_draft' | 'missing_document' | 'cycle_detected'
}

/** Expected staleness and handoff evaluation for a target episode or position. */
export interface FixtureStalenessTargetExpectation {
  readonly position: FixturePosition
  readonly documentId: string
  readonly adoptedVersion: number
  readonly currentDocVersion: number | null
  readonly stale: boolean
  readonly handoffAllowed: boolean
  readonly blockedReason?: 'stale_input' | 'unconfirmed_draft' | 'missing_document' | 'cycle_detected'
  readonly earliestRedoPosition: FixturePosition | null
  readonly versionPaths: readonly (readonly FixtureVersionHop[])[]
  readonly directBasisDocumentIds?: readonly string[]
}

/** One phase (snapshot in time) of a staleness scenario. */
export interface FixtureStalenessPhase {
  readonly id: string
  readonly title: string
  readonly documents: readonly FixtureDocumentState[]
  readonly checkpoints: readonly FixtureCheckpointSnapshot[]
  readonly expectedTargets: readonly FixtureStalenessTargetExpectation[]
  readonly preservedHistoryChecks?: readonly {
    readonly checkpointId: string
    readonly documentId: string
    readonly version: number
    readonly expectedInputVersions: Readonly<Record<string, number>>
  }[]
}

/** One staleness and revision-basis scenario case. */
export interface FixtureStalenessCase {
  readonly id: string
  readonly title: string
  readonly portedFrom: readonly string[]
  readonly tags: readonly string[]
  readonly method: FixtureMethodDefinition
  readonly episodes: readonly FixtureEpisodeSpec[]
  readonly phases: readonly FixtureStalenessPhase[]
}

/** Root JSON payload for `staleness.fixtures.json`. */
export interface StalenessFixtureSet {
  readonly schemaVersion: 1
  readonly specRef: string
  readonly portedFrom: readonly string[]
  readonly cases: readonly FixtureStalenessCase[]
}
