import type { AgentArtifactRef, AgentAutonomy, AgentBrief, AgentObjectiveMetrics, AgentSessionSettings, AgentCostEstimate, AgentFocus, AgentToolSideEffect } from '@mina/contracts/modules/agent-kernel'
import type { MinaLocale } from '@mina/i18n'
import type { ZodType } from 'zod'

/**
 * The contract between the kernel and a capability pack (docs/design/agent-plaza/08 §3).
 * A pack says what the platform can do; the kernel decides when a call may run, keeps it
 * idempotent, waits for background work and tells the model what happened. The kernel never
 * looks inside a workspace reference, an artifact kind or a tool's arguments.
 */
export interface SessionRef {
  readonly objectiveId?: string
  /** Stable across follow-ups, changes when the task goal is corrected in place. */
  readonly objectiveKey?: string
  /** Private, pack-owned decisions. Never part of a workspace reference or its digest. */
  readonly packState?: (pack: string) => Readonly<PackState> | undefined
  readonly acceptedParts?: (pack: string, key: string) => readonly ReviewPart[] | undefined
  /** Scoped to one read phase. Never pass through a mutation or serialize. */
  readonly reads?: { revision: number; permissionRevision: number; values: Map<string, Promise<unknown>> }
  readonly autonomy?: AgentAutonomy
  readonly settings?: Readonly<AgentSessionSettings>
  sessionId: string
  accountId: string
  userId: string
  locale: MinaLocale
}

export type PackState = Record<string, unknown>

export interface PersonInput {
  id: string
  text: string
  images: string[]
  /** Only set for a question this exact message closed, in this pack and objective. */
  question?: { id: string; tool: string; subject: string }
}

export interface ToolContext extends SessionRef {
  /** Derived by the dispatcher. Never read authority from model arguments. */
  actor?: 'person' | 'model'
  /** A pack-owned reference produced by an earlier write for this same request. */
  reviewContinuation?: string
  callId: string
  /** `<sessionId>:<callId>`: the idempotency key for every side effect of this call. */
  idempotencyKey: string
  /** This pack's workspace reference, created on first use. */
  workspace(): Promise<unknown>
  /** The reference if the workspace already exists; reads must not create one. */
  existingWorkspace(): unknown | undefined
  /**
   * A file the person attached, by the handle shown next to it in the conversation. `ref` is the
   * platform's own reference to the file; the kernel passes it through unread.
   */
  attachment(handle: string): Promise<{ kind: 'image' | 'video' | 'file'; name: string; ref: string } | undefined>
  /**
   * Everything the person has said in this session, as they wrote it: their messages, their
   * answers to questions and their notes on reviews. Read-only, for telling their words from ours.
   */
  sourceContext?(): Promise<{ goal?: string; words: string; handles: string[]; messages?: Array<{handle:string;characters:number}> }>
  sourceRange?(input:{handle:string;offset:number;limit:number}): Promise<{text:string;totalCharacters:number}|undefined>
  personWords?(): Promise<string>
  latestInput?(): Promise<PersonInput | undefined>
  /** Whether this session can currently offer a particular action. */
  offers?(tool: string): boolean
  /** Write only this pack's data, under the current call's lease and control version. */
  updatePackState?(update: (current: Readonly<PackState>) => PackState): Promise<void>
  /** The brief as it is now, each fact with whose it is. Read-only. */
  brief?(): Promise<AgentBrief | undefined>
  /** Only the latest authenticated decision on this precise subject. A granted action is
   * bound to this call when commit() writes the protected change. */
  answeredQuestion?(subject: string): Promise<{ gateId: string; optionId?: string; text?: string } | undefined>
  commit?: import('../../../db/client').CommitWrite
  signal?: AbortSignal
}

/** Background work a tool handed to the platform: the entities whose end means the job's end. */
export interface JobSpec {
  title: string
  targets: Array<{ kind: string; refId: string }>
  /** How long the job may run before it is treated as failed. */
  timeoutMs?: number
}

export type ToolOutcome =
  /** Done now. */
  | { status: 'ok'; summary: string; data?: unknown; artifacts?: AgentArtifactRef[]; review?: boolean }
  /** Handed to the background; the session hears about it when the targets settle. */
  | { status: 'started'; summary: string; job: JobSpec }
  /** An expected failure the model can act on: say what is missing or what went wrong. */
  | { status: 'error'; summary: string; data?: unknown }
  /** Only the person can decide. */
  | { status: 'ask'; subject?: string; question: string; options: Array<{ id: string; label: string; detail?: string; action?: 'attach_image' }>; allowCustom?: boolean }

/** Result of checking a previously submitted side effect by its stable idempotency key. */
export type ToolReconciliation =
  | { status: 'succeeded'; receipt?: unknown; result?: ToolReconciliationResult }
  | { status: 'failed'; receipt?: unknown; result?: ToolReconciliationResult; errorCode?: string; errorMessage?: string }

/** A result recovered after the worker lost its lease. An accepted request may still have a
 * durable background job, so reconciliation carries the job description to the kernel. */
export interface ToolReconciliationResult {
  status: 'ok' | 'started' | 'error'
  summary: string
  data?: unknown
  job?: JobSpec
}

export type JobTargetStatus = 'pending' | 'succeeded' | 'failed' | 'cancelled'

export interface JobOutcome {
  targets: Array<{ kind: string; refId: string; status: Exclude<JobTargetStatus, 'pending'> }>
}

export interface JobResult {
  reviewContinuation?: string
  /** A candidate the person may review and initiate. Never dispatched on completion. */
  suggestion?: import('@mina/contracts/modules/agent-kernel').AgentJobSuggestion
  status: 'succeeded' | 'partial' | 'failed'
  summary: string
  data?: unknown
  artifacts?: AgentArtifactRef[]
  /** What the work cost, when the pack knows; otherwise the estimate stands in. */
  costCredits?: number
  /**
   * The work goes on: these targets join the job, which stays running and is read again (with
   * every target so far) once they settle. Observations must refer to work already issued.
   */
  continueWith?: { targets: Array<{ kind: string; refId: string }>; timeoutMs?: number }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a registry holds tools of every argument type.
export interface AgentTool<Args = any> {
  /** Increment on incompatible execution or receipt semantics. */
  version?: number
  /** A handler for work whose concrete scope must be approved before submission. */
  planned?: import('./execution').PlannedExecution<Args>
  /** A real render needs a new, scoped human decision even with personal credentials. */
  generation?: 'image' | 'video'
  /** Required for all jobs. Querying a receipt never authorizes a submission. */
  execution?: import('./execution').ToolExecution
  /** Persist the effect of accepting this exact artifact in the gate transaction. */
  onReview?(session: SessionRef, workspace: unknown, subject: AgentArtifactRef, tx: import('../../../db/client').MinaDbTransaction):
    Promise<{ applied: AgentArtifactRef; afterCommit?: () => Promise<void> }>
  /** Persist durable choices such as ending review even if the next agent run never opens. */
  onAnswer?(session: SessionRef, input: { optionId: string; subject: string; callId: string; gateId: string }, tx: import('../../../db/client').MinaDbTransaction): Promise<void | PackState>
  when?(settings: Readonly<AgentSessionSettings>): boolean
  /** snake_case, unique among the tools an agent sees. */
  name: string
  /**
   * Names the tool went by before: calls, jobs and gates recorded under them still find it. A
   * rename keeps a name valid on every relay (see the tool-name test in agent-kernel).
   */
  formerNames?: readonly string[]
  /** For the model: what it does, when it applies, when it does not, what it needs first. */
  description(locale: MinaLocale): string
  parameters: ZodType<Args>
  kind: 'instant' | 'job'
  sideEffect: AgentToolSideEffect
  /** Artifact kinds (of this pack) that must exist before the call can run. */
  requires: readonly string[]
  /** Artifact kinds the call creates or updates. */
  produces: readonly string[]
  /**
   * Artifact kinds the call reads when they exist, without needing them (a storyboard reads the
   * assets it names). While another job of the session is producing one of these, or one waits
   * for approval, the call does not start: it would build on a version about to be replaced.
   */
  reads?: readonly string[]
  /** Resolve the optional reads of this specific call, also used for persisted jobs. */
  readsFor?(args: Args): readonly string[]
  /** Exact selected refs for a narrower conflict check. Unknown scope means the entire artifact. */
  selectedRefs?(args: Args, kind: string): readonly string[] | undefined
  /** A read whose result informs a subsequent decision, even when neither tool writes the input. */
  observes?: string
  /** Decisions over these observations must see their results before using the inputs. */
  waitsForObservations?: string
  /** May ask the person to decide which inputs are usable. */
  inputQuestion?: boolean
  /** A completed observation can unblock a decision while unrelated jobs continue. */
  notifyOnResult?: boolean
  /** Group writes for one input. An initial extraction may deliver directly when it has no prior draft. */
  reviewAtDelivery?: boolean | 'revision'
  /** The produced kind a person reviews when they asked to confirm every step. */
  checkpoint?: string
  /**
   * This call settles a key decision everything after it is built on. In "confirm at key points"
   * autonomy the person reviews its checkpoint too, not only spending.
   */
  keyCheckpoint?: boolean
  /** Separate reviews for distinct outputs that share a panel (e.g. plan and result). */
  reviewKey?: string
  /** Current versions of these inputs require the person's review in review modes. */
  reviewInputs?: readonly string[]
  /**
   * The call only reads or writes Mina's own records and starts nothing outside. When it throws,
   * the call failed (the state shows what is current); there is no outcome to reconcile. A read that starts external work also needs an execution declaration.
   */
  local?: boolean
  /**
   * The person may run this tool themselves from a workspace panel, with arguments the panel
   * sets. Planned calls additionally need an exact plan reference and request id; everything
   * else (prerequisites, budget, ledger, jobs) is as for the model's calls.
   */
  direct?: boolean
  /**
   * Only the person runs this tool (from a panel): it carries a decision that is theirs, such as
   * sending their pictures to a provider for review. The model is not offered it.
   */
  personOnly?: boolean
  /** A short reading of one call for approval cards and the work log. */
  describe?(args: Args, locale: MinaLocale): { title: string; items?: Array<{ label: string; detail?: string }> }
  /** Required for `spend` tools: what the call is expected to cost. */
  estimate?(context: ToolContext, args: Args): Promise<AgentCostEstimate>
  execute(context: ToolContext, args: Args): Promise<ToolOutcome>
  /** Reads downstream state after a worker died. Must not submit a new side effect. */
  reconcile?(context: ToolContext, args: Args): Promise<ToolReconciliation | undefined>
  /** For `job` tools: read what the finished work produced. */
  complete?(context: ToolContext, args: Args, outcome: JobOutcome): Promise<JobResult>
  /** For `job` tools: stop work that is still running. */
  cancel?(context: ToolContext, args: Args, targets: Array<{ kind: string; refId: string }>): Promise<void>
}

export interface ReviewPart {
  ref: string
  label: string
  hash: string
  refs: string[]
  hasMedia: boolean
  mediaHash?: string
  fields?: Record<string, string>
  parts?: Array<{ ref: string; label: string; hash: string }>
}

export interface PackFacts {
  /** A pending question can stop a dependent job, including within the same model reply. */
  awaitsInput?(tool: string, args: Record<string, unknown>, question: string, details: Record<string, unknown>): boolean
  /** A decision on a stale subject cannot carry over to new material. */
  questionCurrent?(tool: string, subject: string): boolean
  /** The pack can establish that all parts of an input already have exact acceptance. */
  reviewedInputs?: readonly string[]
  /** Check the selected inputs against the same snapshot shown to the model. */
  inputIssue?(tool: string, args: Record<string, unknown>): string | undefined
  reviewParts?: Readonly<Record<string, ReviewPart[]>>
  /** An aggregate checkpoint can cover more inputs than the action that produced it. */
  observationAffects?(tool: string, args: Record<string, unknown>, refs: readonly string[], review: boolean): boolean
  /** The pack's part of the state the model reads before every step: overview, catalogue, freshness. */
  text: string
  /** Changes whenever something the model should know about changed. */
  fingerprint: string
  /** Immutable identities of reviewable inputs. No raw creative material crosses this boundary. */
  reviewSubjects?: Readonly<Record<string, AgentArtifactRef | undefined>>
  artifacts: Array<{ kind: string; exists: boolean; count?: string; attention?: boolean }>
  /** What changed since the fingerprint the model last saw, as one or two factual lines. */
  describeChange(previousFingerprint: string): string | undefined
}

export interface DeliveryVerification {
  valid: boolean
  reason?: string
  state?: 'missing' | 'stale' | 'unavailable'
  actual?: AgentArtifactRef
  /** Re-check the same version while the objective transaction holds the session lock. */
  validate?(tx: import('../../../db/client').MinaDbTransaction): Promise<boolean>
}

export interface CapabilityPack {
  /** Distinct tool sets may share a persisted workspace and artifact namespace (key). */
  name?: string
  key: string
  tools: readonly AgentTool[]
  /** For the model: this pack's artifacts, how they depend on each other, what costs money. */
  domainNote(locale: MinaLocale, settings?: Readonly<AgentSessionSettings>, offered?: ReadonlySet<string>): string
  workspace?: {
    /**
     * Idempotent per session. `setup` is what the person chose for this pack when starting the
     * session (production: the generation settings), opaque to the kernel.
     */
    provision(session: SessionRef, setup?: unknown): Promise<unknown>
    dispose(reference: unknown, session: SessionRef): Promise<void>
  }
  facts?: {
    read(reference: unknown | undefined, input: { session: SessionRef; focus?: AgentFocus }): Promise<PackFacts>
  }
  /** What this pack's own panels show for a workspace. Passed through to them unread. */
  view?(reference: unknown, session: SessionRef): Promise<unknown>
  /** Optional deterministic checks for a declared delivery reference. Creative quality stays with the model/person. */
  verifyCompletion?(reference: unknown | undefined, session: SessionRef, input: { goal: string; artifactRef: string; declared?: AgentArtifactRef }): Promise<DeliveryVerification>
  /**
   * Facts about the delivery the person is told with it, whatever the agent listed in `unmet`
   * (docs/design/agent-plaza/34 P0.4): a notice, never a refusal.
   */
  completionNotes?(reference: unknown | undefined, session: SessionRef, metrics: AgentObjectiveMetrics,
    accepted?: (key: string, subject: AgentArtifactRef) => boolean): Promise<string[]>
  /**
   * The artifact kind an id the agent saw in this pack's facts names (a document id, a final cut's
   * id or its media): how finish_work reads an artifact named by its id instead of `pack:kind`.
   */
  artifactKind?(reference: unknown | undefined, session: SessionRef, id: string): Promise<string | undefined>
  /** Artifact kinds this pack produces, in display order; `panel` keys the web panel registry. */
  artifacts: ReadonlyArray<{ kind: string; titleMessageKey: string; panel: string }>
  /** State of a job target, asked when an event may have been missed. */
  probes: Readonly<Record<string, (refId: string, session: SessionRef) => Promise<JobTargetStatus>>>
  /**
   * What a failed target is followed by, when the pack sends it once more on a passing fault: the
   * replacement's ref, which the job then waits on instead. Undefined means the failure stands.
   */
  successors?: Readonly<Record<string, (refId: string, session: SessionRef) => Promise<string | undefined>>>
}

/** The dependency section of a domain note, generated from the tools' own declarations. */
export const dependencyLines = (tools: readonly AgentTool[]): string[] => tools
  .filter(tool => tool.produces.length || tool.requires.length)
  .map(tool => `- ${tool.name}: ${tool.requires.length ? `needs ${tool.requires.join(', ')}` : 'needs nothing'}${tool.reads?.length ? `; reads ${tool.reads.join(', ')}` : ''}${tool.produces.length ? `; produces ${tool.produces.join(', ')}` : ''}${tool.reviewInputs?.length ? `; reviewed inputs when present: ${tool.reviewInputs.join(', ')}` : ''}${tool.checkpoint ? `; ${tool.keyCheckpoint ? 'key' : 'step'} review: ${tool.reviewKey ?? tool.checkpoint}` : ''}${tool.generation ? '; requires separate confirmation for this batch' : tool.sideEffect === 'spend' ? '; costs credits' : ''}`)

/**
 * Thrown by a tool when the platform refused the action before anything happened (no connection
 * serves the model, membership or validation refused it). The call is recorded as failed with this
 * message; any other exception means the side effect may have begun and is recorded as an unknown
 * outcome that needs reconciliation.
 */
export class ToolRejectedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolRejectedError'
  }
}
