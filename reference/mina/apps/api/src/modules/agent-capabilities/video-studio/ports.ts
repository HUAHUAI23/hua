import type { ShotStaleReason } from '@mina/contracts/modules/series/shot-compile-inputs'
import type { AssetImageOutdatedReason } from '@mina/contracts/modules/story-assets'
import type { Edit, EditVersion, EditAuthor, EditConflict, SaveEdit, TakePage, WatchObservation, WatchTarget } from '@mina/contracts/modules/production/edit-protocol'
import type { AgentGenerationSetup } from '@mina/contracts/modules/agent/generation-profile'
import type { AgentCostEstimate } from '@mina/contracts/modules/agent-kernel'
import type { ChainCallerContext } from '@mina/contracts/modules/chat'

import type { DeliveryVerification, JobTargetStatus, SessionRef, ToolContext } from '../../agent-kernel/public/capability'

/**
 * What the video-studio pack needs from the platform (docs/design/agent-plaza/08 §3). The pack
 * never imports a production module: these ports are implemented in the composition root over
 * the same public operations the studio's own buttons use. Nothing here mentions a conversation,
 * a message or a canvas document format; how a chain is started or a node is placed is the
 * adapter's business.
 */
/** A run the platform refused to create (nothing was started for that target), with the reason it gave. */
export interface RefusedRun { target: string; reason: string }

export interface ProductionWorkspace {
  projectId: string
  episodeId: string
  workflowId: string
}

export interface WorkspaceStore {
  /**
   * One project, one episode and its canvas, kept out of project lists. Idempotent per session.
   * `setup` is the generation settings the person chose when starting: written to the canvas.
   */
  provision(session: SessionRef, setup?: AgentGenerationSetup): Promise<ProductionWorkspace>
  dispose(workspace: ProductionWorkspace, session: SessionRef): Promise<void>
  /** Records the total length the finished video should have: the episode's own duration target. */
  setTargetLength(session: SessionRef, workspace: ProductionWorkspace, seconds: number): Promise<void>
  /** The frame (aspect ratio) shot videos are rendered in, set on this canvas. */
  setFrame(session: SessionRef, workspace: ProductionWorkspace, aspect: string): Promise<void>
  /** Real-person mode of this canvas: references are registered with the provider before videos are made. */
  setRealPersonMode(session: SessionRef & Pick<ToolContext, 'commit'>, workspace: ProductionWorkspace, on: boolean): Promise<void>
}

/** Who wrote a version of the script or storyboard. */
export type DocumentAuthor = 'person' | 'agent' | 'system'

export type ProductionChain = 'screenplay' | 'style' | 'assets_extract' | 'assets_revise' | 'storyboard' | 'shots_compile' | 'shot_revise' | 'review' | 'watch'

/** What the caller already decided, so the chain does not read the request for it again. */
export type ChainIntent =
  /** `redivide`: a whole rewrite that changes how the storyboard is divided into shots (docs/design/agent-plaza/15). */
  | { kind: 'generate'; redivide?: boolean | undefined; baseVersion?: number | undefined }
  /** `baseVersion`: an earlier version of the document the revision starts from. */
  | { kind: 'revise'; targetIds?: string[]; baseVersion?: number | undefined; assetEdits?: string[]; priorImagePlanId?: string }
  | { kind: 'fill_gaps'; targetIds: string[]; retryPlanId?: string }
  /** Look at rendered shots: each one's label and its video. */
  | { kind: 'watch'; items: Array<{ id: string; mediaObjectId: string; range?: [number, number]; comparison?: string }> }
  | { kind: 'review'; shots: Array<ReviewShotIntent>; editing?: 'simple' | 'advanced' }
  | { kind: 'extract_episode' }
  | { kind: 'compile_episode' }
  /** Edit one asset state's image from given pictures, base first (docs/design/agent-plaza/12). */
  | { kind: 'edit_image'; target: string; resultPolicy?: 'primary' | 'additional' | 'candidate'; sources: EditSource[]; replace: boolean }

/** A picture an edit starts from: a file (by media object), the state's current image, or an image of the library. */
export interface EditSource { kind: 'media' | 'current' | 'asset_image'; ref?: string | undefined; role: 'base' | 'reference'; note?: string | undefined }

/** A file the person attached, carried to a chain with the call that uses it. */
export interface ChainAttachment { mediaObjectId: string; name: string; kind: 'image' | 'video' | 'file' }

/** Planning does not generate an image. Each issue describes a single state/view. */
export interface ImagePlanFact {
  planId: string
  /** Planned items still needed after reconciling current bindings and choices. */
  remaining?: number
  total: number
  ready: number
  failed: number
  blocked: number
  issues: Array<{ title: string; status: 'failed' | 'blocked'; code: string; state?: string; view?: string; errorCode?: string }>
  /** Retry only on the named plan and only when every missing item can be identified. */
  canRetry: boolean
}

export interface ChainOutcome {
  status: 'succeeded' | 'failed' | 'cancelled'
  /** Everything the chain wrote, in full; each caller decides what of it the agent reads. */
  text: string
  /** The materials a viewing or a review looked at, as its run intent named them. */
  media?: Array<{ id: string; mediaObjectId: string; range?: [number, number]; comparisonHash?: string }>
  document?: { id: string; kind: 'script' | 'storyboard'; version: number; characters: number }
  /** `refs`: the assets the run created or changed. */
  assetChanges?: { summary: string; refs?: string[] | undefined; rejected?: number; unresolved?: number }
  imagePlan?: ImagePlanFact
  styleVersion?: number
  /** A compiled plan of images or videos the chain produced. */
  plan?: { planId: string; items: number; blocked: number; failed: number; warnings?: number
    /** Each non-blocking warning with the shot it concerns. */
    warningDetails?: Array<{ shot: string; code: string; message?: string }>
    /** Each planned reference image and why: the state had no image, its image predates a description change, or a remake was asked for. */
    plannedImages?: Array<{ state: string; view: string; reason: string }> }
  /** The chain did not do the work and says what it needs instead. */
  needs?: string
  error?: string
}

export interface ChainInvoker {
  invoke(session: SessionRef, workspace: ProductionWorkspace, input: {
    chain: ProductionChain
    intent: ChainIntent
    /** The person's own words; the chain treats them as authoritative. */
    request: string
    /** The caller's additions; background for the chain. */
    instruction?: string
    idempotencyKey: string
    /** Files the person attached that this call is about: the chain sees them as the message's own. */
    attachments?: readonly ChainAttachment[] | undefined
    /** All the person said in the session and the brief, carried beside the call (docs/design/agent-plaza/34 P1). */
    context?: ChainCallerContext | undefined
  }): Promise<{ runId: string }>
  /** Finds a previously accepted chain message by its stable idempotency key without submitting it. */
  reconcile(session: SessionRef, workspace: ProductionWorkspace, input: { chain: ProductionChain; idempotencyKey: string }): Promise<{ runId: string; status: JobTargetStatus } | undefined>
  outcome(session: SessionRef, runId: string): Promise<ChainOutcome>
  status(session: SessionRef, runId: string): Promise<JobTargetStatus>
  /**
   * A run that failed on a passing fault is sent once more as it was: the retry's run id, which
   * the job then waits on. Undefined when the failure is the result (no retry is sent, or this
   * already was the retry).
   */
  retry(session: SessionRef, runId: string): Promise<string | undefined>
  cancel(session: SessionRef, runId: string): Promise<void>
}

export interface VisualView {
  key: string
  title?: string
  anchor: boolean
  revision: string
  bound?: string
  phase?: 'planned' | 'blocked' | 'failed' | 'running' | 'syncing'
}

export interface AssetFact {
  /** Changes only when the source description, attributes or visual states change. */
  sourceDigest?: string
  sourceFields?: Record<string, string>
  /** Media identities and selections can change without a change in counts. */
  mediaDigest?: string
  ref: string
  name: string
  type: string
  /**
   * `supplied`: the main image is a picture the person gave; `chosen`: a generated main image the
   * person picked. Generated images replace neither unless the person asks for an edit.
   * `candidates`: rendered images waiting for the person to adopt.
   */
  states: Array<{ ref: string; title: string; sourceDigest?: string; images: number; supplied?: boolean | undefined; chosen?: boolean | undefined; candidates?: number | undefined
    isDefault?: boolean
    views?: VisualView[]
    /** Binding and review identities contain no media URLs. */
    selection?: string
    candidateRevision?: string
    pictures?: Array<{ ref: string; hash: string }>
    /** The image a reference to this state binds (docs/design/agent-plaza/35). */
    bound?: string | undefined
    /**
     * The bound image was made before what is listed changed. It is still bound; whether a new
     * image is worth making is a judgment, not a rule. `madeUnderStyle`: the style version it was
     * made under; `madeFrom`/`now`: the description it was made from and the state's description now.
     */
    outdated?: { reasons: AssetImageOutdatedReason[]; madeUnderStyle?: number | 'earlier' | undefined; madeFrom?: string | undefined; now?: string | undefined } | undefined }>
}

export interface ShotFact {
  /** Compiled node inputs, independent of task progress and media receipts. */
  inputDigest?: string
  id: string
  index: number
  title: string
  seconds?: number
  /** The canvas node (or its group) that renders this shot; absent until the shot is compiled. */
  target?: string
  /** The shot's video node itself. */
  node?: string
  /** Asset and state refs the shot's storyboard text names. */
  refs?: string[]
  /** Canonical variant and view keys for the shot, including episode-specific aliases. */
  visualRefs?: string[]
  /**
   * What each reference bound when the shot was last compiled: an image (`media`, `image`), or
   * `none` when its state had no image; `outdated` lists what changed since that image was made.
   */
  bound?: Array<{ ref: string; media: string; image?: string | undefined; missing?: boolean | undefined; outdated?: AssetImageOutdatedReason[] | undefined }>
  /** The node's video prompt was edited by hand after it was compiled. */
  promptEdited?: boolean
  /** The provider refused the shot because its references show a real person's face; real-person mode is the fix. */
  rejection?: 'real_person' | 'continued_tail'
  status: 'not_compiled' | 'ready' | 'running' | 'succeeded' | 'failed'
  /**
   * The node no longer matches what it was compiled from: this shot's own text, an image one of
   * its references bound, or the style. Judged per shot (see shot-compile-inputs).
   */
  stale?: boolean
  staleReasons?: ShotStaleReason[]
  /**
   * The earlier shot this one continues from its last frame, with the storyboard's basis; only while
   * shot continuity is on (docs/design/agent-plaza/36).
   */
  /** `between`: how many units stand between it and the shot it continues; absent when that shot is the one right before. */
  continues?: { shot: string; basis?: string; between?: number }
  /** A continuation line in the storyboard read as a cut, and why (docs/design/agent-plaza/39). */
  continuationUnread?: { written: string; reason: 'no_shot_id' | 'itself' | 'missing' | 'later' }
  /** Its video was rendered from a version of the continued shot's video that is no longer the one shown there. */
  continuedFromEarlierVersion?: boolean
  /** Its video opens on the last frame of the continued shot's video shown now. */
  opensOnContinuedTail?: boolean
  /**
   * A continuing shot's compiled video prompt, whole: how its body names @prev (as the opening, or as
   * where people stand, what they hold and how the light falls) decides what its seam is (docs/design/agent-plaza/40 §1.4).
   */
  compiledPrompt?: string
  /** Its latest render failed; the video of an earlier render is still the one shown. */
  earlierVideo?: boolean
  /** Its video was rendered before it continued that shot: it does not open on that shot's last frame. */
  renderedWithoutContinuation?: boolean
  /** Its render waits for the shot it continues (this id) to finish rendering, then opens on that shot's new last frame. */
  waitingFor?: string
  waitingForIndex?: number
  phase?: 'preparing' | 'queued' | 'submitting' | 'submitted' | 'receiving' | 'reconciling'
  /**
   * Where the shown video's last frame was taken (docs/design/agent-plaza/37 §2): seconds before the end and what the
   * final frames held that was passed over, with the video's own duration and frame rate. A continuation opens on it.
   */
  tail?: ShotTail
  /** The shot's storyboard text names no asset with an @ref; the compiler's model chooses by meaning. */
  unreferenced?: boolean
  error?: string
  videoMediaObjectId?: string
  /** The video on show was rendered before the node's prompt or references last changed: rendering again would follow the current ones. */
  renderedFromEarlierInputs?: boolean
  /** Advanced editing: every rendered take of this shot, and how many of them were watched. */
  takes?: { count: number; watched: number }
}

/**
 * One shot of a review (docs/design/agent-plaza/40 §2): the take on show, every other take of the shot
 * with what its saved viewing found (read from the viewing cache, nothing watched anew), and a continuing
 * shot's compiled prompt.
 */
export interface ReviewShotIntent {
  id: string; label: string; mediaObjectId: string
  otherTakes?: Array<{ mediaObjectId: string; label: string; observed?: { summary: string; cuts?: number[]; usable: Array<{ from: number; to: number; note: string }>; defects: Array<{ from: number; to: number; kind: string; note: string }> } }>
  compiledPrompt?: string
}

export interface ShotTail {
  offsetSeconds: number
  skipped?: string[]
  endsFlat?: string
  durationSeconds?: number
  frameRate?: number
}

export interface WorkspaceOverview {
  /** The total length the finished video should have, once it is settled. */
  targetSeconds?: number
  /** The video model shots will be rendered with, and the clip lengths it offers. */
  video?: { model: string; minSeconds?: number; maxSeconds?: number; defaultSeconds: number; aspect?: string | undefined
    /** The model takes reference videos, so clips of a reference can be bound to shots. */
    referenceVideos?: boolean
    /** Whether the model takes any image: without one a continuation cannot open on the last frame it continues. */
    takesImages?: boolean
    /** It reads image 1 only as the first frame: a continuation opens on the last frame it continues (40 §1). */
    firstFrameOnly?: boolean
    /** Set when no connection can run this model: the refusal code. */
    unavailable?: string | undefined }
  /** The model reference images are rendered with, and whether a connection can run it. */
  image?: { model: string; unavailable?: string | undefined }
  /** Real-person mode of the canvas, and whether a video connection could register media for it now. */
  realPerson?: { on: boolean; available: boolean }
  /** Whether shot continuity is on for this canvas (docs/design/agent-plaza/36). */
  continuity?: boolean
  /** `by`: who wrote the current version. */
  script?: { id: string; version: number; characters: number; updatedAt: string; by?: DocumentAuthor | undefined }
  storyboard?: {
    id: string; version: number; updatedAt: string; by?: DocumentAuthor | undefined
    /** Assets added or changed after this storyboard was last written. */
    assetsChangedAfter?: string[]
    /** Asset refs the storyboard names whose state has no reference image yet. */
    imagelessRefs?: string[]
    /** Blocks of the storyboard that could not be read; the readable shots are unaffected. */
    problems?: number
    /** Shots holding a single composition: many short ones means the storyboard is divided too finely for one-generation units. */
    singleComposition?: number
  }
  /** The style's version and its one-paragraph summary. */
  /** `staleShots`: compiled shots made for an earlier style, which a recompile brings up to date. */
  style?: { version: number; summary?: string | undefined; staleShots?: number | undefined }
  /** The reference video this episode follows, when there is one. */
  reference?: ReferenceFact
  imagePlan?: ImagePlanFact
  assets: AssetFact[]
  shots: ShotFact[]
  editing?: 'simple' | 'advanced'
  /** How much picture models see when they look at videos: the person's choice for this session. */
  viewing?: 'quality' | 'economy'
  review?: { used: number; limit: number; finalChecks: number; stopped: boolean }
  edit?: { documentId?: string; finalizedBy?: 'person' | 'agent'; version: number; state: 'draft' | 'review' | 'finalized'; by: DocumentAuthor; clips: number; durationMs: number; hash: string; unusedNewTakes: number; missing: string[]; identicalTo?: number; recentChanges?: number }
  finalCut?: { id: string; status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'; clips: number; mediaObjectId?: string; createdAt: string
    /** The shot videos the cut was joined from, in order. */
    clipMedia?: string[]
    /** Why a failed cut failed (MEDIA_COMPOSITION_*). */
    errorCode?: string; sourceEdit?: { version: number; hash: string }; viewed?: boolean; staleReasons?: string[] }
}

export interface WorkspaceReader {
  supplementaryPlan?(session: SessionRef, workspace: ProductionWorkspace, planId: string): Promise<ImagePlanFact | undefined>
  /** Bound to this exact observation, never a later read of a different revision. */
  deliveryGuard?(overview: WorkspaceOverview, kind: string): DeliveryVerification['validate']
  overview(session: SessionRef, workspace: ProductionWorkspace): Promise<WorkspaceOverview>
  /** What one style version changed, field by field, in full (before and after). */
  styleChange?(session: SessionRef, workspace: ProductionWorkspace, version: number): Promise<{
    version: number; changed: Array<{ field: string; before: string; after: string }>; instruction?: string | undefined } | undefined>
  /**
   * A range of the script or storyboard: the current version, or the earlier `version` named. With
   * `history`, also the latest versions: who made each and when.
   */
  document(session: SessionRef, workspace: ProductionWorkspace, kind: 'script' | 'storyboard', range: { offset: number; limit: number; version?: number | undefined; history?: boolean | undefined }): Promise<{
    id: string; version: number; currentVersion: number; text: string; totalCharacters: number
    versions?: Array<{ version: number; by: 'person' | 'agent' | 'system'; at: string }>
  } | undefined>
}

export interface CanvasActuator {
  /** Prepare the effective graph for these exact canvas nodes. The returned write joins admission. */
  preparePickup?(session:SessionRef,workspace:ProductionWorkspace, input:{template:string;id:string;prompt:string;seconds?:number|undefined}):Promise<import('../../agent-kernel/public/execution').PreparedTarget>
  prepareRuns?(session: SessionRef, workspace: ProductionWorkspace, targets: readonly string[], options?: { regenerate?: readonly string[] }):
    Promise<Array<import('../../agent-kernel/public/execution').PreparedTarget>>
  prepareAssetRuns?(session: SessionRef, workspace: ProductionWorkspace,
    args: { planId?: string | undefined; regenerate?: readonly string[] | undefined; only?: readonly string[] | undefined },
    fixed?: readonly import('../../agent-kernel/public/execution').ExecutionTarget[]): Promise<import('../../agent-kernel/public/execution').ExecutionCandidate>
  runReceipt?(session: SessionRef, workspace: ProductionWorkspace, runId: string):
    Promise<{ spent: number; evidence: unknown } | undefined>
  /**
   * Puts a plan's reference-image items on the canvas. Items already there are left as they are,
   * except the asset states named in `regenerate` (their refs): those take the plan's prompt again.
   */
  /**
   * Places the plan's image nodes. A plan compiled under another style is first brought to the
   * current one (`restyled` states); states whose prompts cannot be proven to carry the old style
   * are left out (`unrestyled`), since their images could never bind.
   */
  /** How the reference images these runs rendered were attached to their asset states (one row per image). */
  /** How the images of these runs were attached to their asset states; `id` is the attachment's, which a job can wait on. */
  imageBindings?(session: SessionRef, workspace: ProductionWorkspace, runIds: readonly string[]): Promise<Array<{ id?: string | undefined; ref: string; asset: string; state: string; status: string; reason?: string | undefined
    runId?: string; nodeId?: string; variantId?: string; renderKey?: string; mediaObjectId?: string; errorCode?: string }>>
  /** Whether one attachment ended (attached or not): `succeeded`, or still `pending`. */
  imageSyncStatus?(session: SessionRef, id: string): Promise<JobTargetStatus>
  placeAssetImages(session: SessionRef, workspace: ProductionWorkspace, input: { planId?: string | undefined; regenerate?: readonly string[]; only?: readonly string[] }): Promise<{ sectionId: string; nodeIds: string[]; inserted: number; skipped: number; refreshedNodeIds: string[]; unknownStates: string[]; restyled?: number; unrestyled?: string[]
    /** States left out: their plan was written for an earlier description and would draw the old look. */
    outdated?: string[]
    planId?: string | undefined }>
  /** What rendering a plan's reference images is expected to cost; places nothing. */
  estimateAssetImages(session: SessionRef, workspace: ProductionWorkspace, input: { planId?: string | undefined; regenerate?: readonly string[]; only?: readonly string[] }): Promise<AgentCostEstimate>
  /**
   * Renders the given image nodes that have no finished output yet, in dependency order where the
   * platform can; `deferred` counts nodes that must wait for another image to finish first. Nodes
   * in `again` are rendered even though they have a finished output.
   */
  runAssetImages(session: SessionRef, workspace: ProductionWorkspace, input: { sectionId: string; nodeIds: readonly string[]; idempotencyKey: string; again?: readonly string[] }): Promise<{ runIds: string[]; deferred: number; refused?: RefusedRun[]
    deferredNodeIds?: string[]
    /** How many images actually render: those not finished already or named to be drawn again. */
    rendering?: number }>
  /** Starts one run per target. A target that is already running is joined, not started again. */
  /** Why canvas runs failed, as the platform recorded it; runs that did not fail are left out. */
  runErrors?(session: SessionRef, runIds: readonly string[]): Promise<Array<{ runId: string; reason: string }>>
  run(session: SessionRef, workspace: ProductionWorkspace, targets: readonly string[], idempotencyKey: string): Promise<{ runIds: string[]; refused?: RefusedRun[] }>
  findRunsByIdempotencyPrefix(session: SessionRef, workspace: ProductionWorkspace, prefix: string): Promise<string[]>
  /** The run started under exactly this key (as `run` keys each target: `${idempotencyKey}:node:${target}`). */
  findRunByIdempotencyKey(session: SessionRef, workspace: ProductionWorkspace, key: string): Promise<string | undefined>
  estimate(session: SessionRef, workspace: ProductionWorkspace, targets: readonly string[]): Promise<AgentCostEstimate>
  runStatus(session: SessionRef, runId: string): Promise<JobTargetStatus>
  cancelRun(session: SessionRef, runId: string): Promise<void>
}

/** The asset library of the workspace, for what a person supplies instead of having it generated. */
export interface AssetStore {
  /**
   * Makes an image the reference image of an asset state. The asset is found by its ref or its
   * exact name; with a `name` and `type` and no match it is added. Returns what it was bound to,
   * or what stopped it.
   */
  useImage(session: SessionRef & Pick<ToolContext, 'commit'>, workspace: ProductionWorkspace, input: { asset?: string; name?: string; type?: 'character' | 'scene' | 'prop'; state?: string; description?: string; imageRef: string }):
    Promise<{ assetRef: string; assetName: string; stateRef: string; created: boolean; selection?: string; picture?: string } | { problem: string }>
  /** Rendered images of an asset's states that wait for the person to adopt them. */
  candidates?(session: SessionRef, workspace: ProductionWorkspace, asset: string): Promise<Array<{ id: string; stateRef: string; mediaObjectId: string; createdAt: string }>>
  /** The person adopts a waiting image as its state's main image. */
  adopt?(session: SessionRef & Pick<ToolContext, 'commit'>, workspace: ProductionWorkspace, input: { asset: string; candidate: string }): Promise<{ assetName: string; stateRef: string } | { problem: string }>
}

export type ReferenceLayer = 'style' | 'camera' | 'narrative' | 'structure' | 'cast'

/** A reference video of the episode as the agent sees it: never the breakdown text itself. */
export interface ReferenceFact {
  id: string
  name: string
  status: 'analyzing' | 'ready' | 'failed'
  version: number
  method?: 'video' | 'frames' | 'mixed' | undefined
  model?: string | undefined
  durationSeconds?: number | undefined
  aspect?: string | undefined
  shotCount?: number | undefined
  /** Shots that could not be read; analysing again with `failed` reads only them. */
  unread?: number | undefined
  /** The layers the new video follows; none means the reference is not followed yet. */
  focus: ReferenceLayer[]
  /** Each subject of the reference, with its looks (states) when it has several. */
  cast: Array<{ id: string; name: string; type: string; use: 'keep' | 'replace' | 'drop'; asset?: string | undefined; states?: string[] | undefined }>
  /** The person allowed clips of the reference to be sent to the video model. */
  allowMediaReference: boolean
  /** Seconds of filmed picture: the length without the shots graphics fill, which the remake does not make. */
  filmedSeconds?: number | undefined
  /** What became of its spoken words: heard, read off subtitles, missing (sound but no words recognised), or none to hear. */
  speech?: 'heard' | 'subtitles' | 'missing' | 'none' | undefined
  limitations?: string[] | undefined
  progress?: { done: number; total: number; stage: string } | undefined
  error?: string | undefined
}

/** Reference videos of the episode (docs/design/agent-plaza/11). */
export interface ReferenceStore {
  /** Seconds of a video the person attached, when the platform measured it. */
  duration(session: SessionRef, mediaObjectId: string): Promise<number | undefined>
  /** Registers the video as the episode's reference (or reuses one registered for the same file) and starts analysing it. */
  analyze(session: SessionRef, workspace: ProductionWorkspace, input: {
    mediaObjectId?: string | undefined; name?: string | undefined; referenceId?: string | undefined; scope: 'all' | 'failed'
    focus?: ReferenceLayer[] | undefined; request: string; instruction?: string | undefined; idempotencyKey: string
    /** How much picture the analysis sends: the session's viewing setting. */
    detail?: 'quality' | 'economy' | undefined
  }): Promise<{ referenceId: string; runId: string } | { problem: string }>
  /** Finds an analysis already accepted for this call. */
  reconcile(session: SessionRef, workspace: ProductionWorkspace, idempotencyKey: string): Promise<{ referenceId: string; runId: string; status: JobTargetStatus } | undefined>
  setUse(session: SessionRef, workspace: ProductionWorkspace, input: { referenceId?: string | undefined; focus?: ReferenceLayer[] | undefined
    cast?: Array<{ castId: string; use: 'keep' | 'replace' | 'drop'; asset?: string | undefined; note?: string | undefined }> | undefined
    allowMediaReference?: boolean | undefined }): Promise<ReferenceFact | { problem: string }>
  /** The breakdown as text: the given layers, or every layer; shots limited to a range when given. */
  read(session: SessionRef, workspace: ProductionWorkspace, input: { referenceId?: string | undefined; layers?: ReferenceLayer[] | undefined; fromShot?: number | undefined; toShot?: number | undefined }): Promise<{ text: string; fact: ReferenceFact } | undefined>
  /** The reference as it is after the run, by id. */
  fact(session: SessionRef, referenceId: string): Promise<ReferenceFact | undefined>
}

export interface ComposeTasks {
  prepare?(session: ToolContext, workspace: ProductionWorkspace, seen: WorkspaceOverview,
    clips: import('@mina/contracts/modules/media/composition').CompositionTimeline['clips']): Promise<import('../../agent-kernel/public/execution').PreparedTarget>
  receipt?(session: SessionRef, workspace: ProductionWorkspace, id: string): Promise<{ spent: number; evidence: unknown } | undefined>
  start(session: SessionRef, workspace: ProductionWorkspace, input: { clips: Array<{ mediaObjectId: string; label?: string }>; requestId: string }): Promise<{ id: string }>
  status(id: string): Promise<JobTargetStatus>
  findByRequestId(session: SessionRef, requestId: string): Promise<string | undefined>
  cancel(session: SessionRef, id: string): Promise<void>
}

export interface ProductionEditingPort {
  get(session: SessionRef, workspace: ProductionWorkspace): Promise<{ current: EditVersion | null }>
  history(session: SessionRef, workspace: ProductionWorkspace, before: number | undefined, limit: number): Promise<unknown>
  version(session: SessionRef, workspace: ProductionWorkspace, version: number): Promise<{ current: EditVersion }>
  save(session: SessionRef, workspace: ProductionWorkspace, input: SaveEdit, by: EditAuthor, requestId?: string, guard?: { commit: ToolContext['commit']; version: number; hash?: string }): Promise<{ current: EditVersion; corrections?: string[]; merged?: boolean } | { conflict: true; current: EditVersion; conflicts: EditConflict[]; incoming: Edit }>
  acceptReview?(session: SessionRef, workspace: ProductionWorkspace, input: { documentId: string; version: number; hash: string },
    commit: NonNullable<ToolContext['commit']>): Promise<{ current: EditVersion; afterCommit?: () => Promise<void> }>
  finalize(session: SessionRef, workspace: ProductionWorkspace, version: number, by: EditAuthor, expectedHash?: string, commit?: ToolContext['commit']): Promise<{ current: EditVersion }>
  takes(session: SessionRef, workspace: ProductionWorkspace, query: { shotId?: string | undefined; cursor?: string | undefined; limit: number }): Promise<TakePage>
  resolve(session: SessionRef, workspace: ProductionWorkspace, targets: WatchTarget[]): Promise<{ items: Array<{ id: string; mediaObjectId: string; range?: [number, number]; comparison?: string }>; problems: string[] }>
  /** `ownKey`: regenerating runs on the person's own key, so no platform credits are charged. */
  estimate(session: SessionRef, workspace: ProductionWorkspace, mediaIds: string[]): Promise<{ tokens: number; cached: number; regenerationCredits?: number; ownKey?: boolean }>
  round(session: SessionRef, key: string, phase: 'review' | 'final', action?: 'reserve' | 'release' | 'stop', tx?: import('../../../db/client').MinaDbTransaction, page?: { scope:string; offset:number; ids:string[] }): Promise<{ allowed: boolean; used: number; limit: number; stopped: boolean }>
  record(session: SessionRef, key: string, metrics: Record<string, number>): Promise<void>
  /**
   * The newest saved observation of each material, as the viewing cache holds it: how a viewing's
   * facts reach the agent when the run's own reply cannot be read.
   */
  observations?(session: SessionRef, items: ReadonlyArray<{ id: string; mediaObjectId: string; range?: [number, number] | undefined }>): Promise<WatchObservation[]>
  /** The materials whose observations reached the agent through this call: what "viewed" means. */
  receivedMedia?(session: SessionRef, mediaObjectIds: readonly string[]): Promise<string[]>
  delivered?(session: SessionRef, key: string, mediaObjectIds: readonly string[]): Promise<void>
}
export interface ProductionPorts {
  pickupOpen?(session: SessionRef, pickupId:string, tx?: import('../../../db/client').MinaDbTransaction): Promise<boolean>
  editing?: ProductionEditingPort
  /** Server-side diagnostics only; never part of what the agent reads. */
  log?: { warn(detail: Record<string, unknown>, message: string): void }

  workspaces: WorkspaceStore
  chains: ChainInvoker
  reader: WorkspaceReader
  canvas: CanvasActuator
  assets: AssetStore
  compose: ComposeTasks
  references: ReferenceStore
}

/** `image_sync`: attaching a rendered image to its asset state, after the canvas run ended (docs/design/agent-plaza/14 §2). */
export const JOB_KINDS = { chain: 'chain_run', run: 'workflow_run', composition: 'composition', imageSync: 'image_sync' } as const

/**
 * A continuing shot's compiled prompt is read where its seam is judged (review_shots, list_takes);
 * the panels and read_workspace do not carry it or internal decision hashes on every refresh.
 */
export const withoutCompiledPrompts = (overview: WorkspaceOverview): WorkspaceOverview =>
  ({ ...overview, shots: overview.shots.map(({ compiledPrompt: _prompt, ...shot }) => shot),
    assets: overview.assets.map(asset => ({ ...asset, states: asset.states.map(
      ({ selection: _selection, candidateRevision: _candidates, pictures: _pictures, views: _views, ...state }) => state) })) })
