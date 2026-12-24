/** Pure domain helpers for `@hua/ui-playbooks` (scope matching, search, method pinning, episode directory, validation, error mapping). */
import type { BasisRef, DocumentScope, DocumentView } from '@hua/documents/types'
import type { CanvasId, ProjectId } from '@hua/ids'
import type {
  EpisodeSpec,
  MethodId,
  MethodSummary,
  PlaybookErrorCode,
  Progress,
  ScriptSummary,
} from '@hua/playbooks/types'
import type { PlaybooksLocaleKey } from './locales.ts'

/** Maximum allowed episode count in the creation wizard. */
export const MAX_WIZARD_EPISODES = 100

/** Maximum title length matching mina's ScriptListPage input constraint. */
export const MAX_SCRIPT_TITLE_LENGTH = 300

/**
 * Resolve the same workspace as the Host session binding.
 * @param canvasId - Canvas identifier.
 * @param projectId - Owning project, if any.
 * @returns Project or standalone canvas scope.
 */
export function resolveCanvasPlaybookScope(canvasId: CanvasId, projectId?: ProjectId): DocumentScope {
  if (projectId) return { kind: 'project', id: projectId }
  return { kind: 'canvas', id: canvasId }
}

/**
 * Check whether two `DocumentScope` objects denote the same scope.
 * @param left - First scope.
 * @param right - Second scope.
 * @returns `true` when kind and id match.
 */
export function isSamePlaybookScope(left: DocumentScope | undefined, right: DocumentScope | undefined): boolean {
  if (!left || !right) return false
  return left.kind === right.kind && left.id === right.id
}

/**
 * Filter script summaries by case-insensitive title match.
 * @param scripts - Loaded script summaries.
 * @param query - Raw search input.
 * @returns Filtered script summaries in original order.
 */
export function filterScripts(scripts: readonly ScriptSummary[], query: string): readonly ScriptSummary[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return scripts
  return scripts.filter(script => script.title.toLowerCase().includes(needle))
}

/**
 * Filter method summaries by case-insensitive name match.
 * @param methods - Loaded method summaries.
 * @param query - Raw search input.
 * @returns Filtered method summaries in original order.
 */
export function filterMethods(methods: readonly MethodSummary[], query: string): readonly MethodSummary[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return methods
  return methods.filter(method => method.name.toLowerCase().includes(needle))
}

/**
 * Build the visible method picker option list, pinning the currently selected option
 * when no search filter is active and deduplicating by `id` (adapted from mina `ScriptMethodPicker`).
 * @param pageItems - Flattened method summaries loaded from pages.
 * @param selectedOption - Currently selected method summary, if any.
 * @param searchQuery - Debounced search string.
 * @returns Deduplicated option list for display.
 */
export function buildMethodPickerItems(
  pageItems: readonly MethodSummary[],
  selectedOption: MethodSummary | undefined,
  searchQuery: string,
): readonly MethodSummary[] {
  const trimmed = searchQuery.trim()
  const filtered = filterMethods(pageItems, trimmed)
  if (trimmed || !selectedOption) return filtered
  const seen = new Set<string>(filtered.map(item => item.id))
  if (seen.has(selectedOption.id)) return filtered
  return [selectedOption, ...filtered]
}

/**
 * Map a script's step completion progress onto 0–4 book cover bars (adapted from mina `ScriptBookGeometry`).
 * @param progress - Script completed/total step counts.
 * @returns Integer between 0 and 4 inclusive.
 */
export function computeBookCompletedStages(progress: Progress): number {
  if (progress.total <= 0 || progress.completed <= 0) return 0
  if (progress.completed >= progress.total) return 4
  return Math.max(1, Math.min(3, Math.floor((progress.completed / progress.total) * 4)))
}

/**
 * Check whether a DOC document can be selected as a playbook source document (`text` or `script`).
 * @param doc - Document summary from DOC.
 * @returns `true` if eligible as a source document.
 */
export function isSourceDocumentEligible(doc: Pick<DocumentView, 'kind' | 'currentVersion'>): boolean {
  return (doc.kind === 'text' || doc.kind === 'script') && doc.currentVersion >= 1
}

/**
 * Build a contiguous 1..N episode directory.
 * @param count - Desired episode count (clamped to `1..MAX_WIZARD_EPISODES`).
 * @param formatTitle - Formatter producing default title for a 1-based episode number.
 * @returns Contiguous episode specifications.
 */
export function buildInitialEpisodes(
  count: number,
  formatTitle: (episode: number) => string,
): readonly EpisodeSpec[] {
  const clamped = Math.max(1, Math.min(MAX_WIZARD_EPISODES, Math.floor(Number.isFinite(count) ? count : 1)))
  return Array.from({ length: clamped }, (_item, index) => {
    const episode = index + 1
    return { episode, title: formatTitle(episode) }
  })
}

/**
 * Resize an existing episode directory to `targetCount`, preserving existing titles and contiguous 1..N numbering.
 * @param current - Current episode list.
 * @param targetCount - Desired episode count (clamped to `1..MAX_WIZARD_EPISODES`).
 * @param formatTitle - Default title formatter for newly appended episodes.
 * @returns Resized contiguous episode specifications.
 */
export function resizeEpisodeList(
  current: readonly EpisodeSpec[],
  targetCount: number,
  formatTitle: (episode: number) => string,
): readonly EpisodeSpec[] {
  const clamped = Math.max(1, Math.min(MAX_WIZARD_EPISODES, Math.floor(Number.isFinite(targetCount) ? targetCount : 1)))
  const next: EpisodeSpec[] = []
  for (let index = 0; index < clamped; index++) {
    const episode = index + 1
    const existing = current[index]
    next.push({
      episode,
      title: existing ? existing.title : formatTitle(episode),
    })
  }
  return next
}

/**
 * Remove the episode at `removeIndex` when more than one episode exists, renumbering remaining items `1..N`.
 * @param current - Current episode list.
 * @param removeIndex - Zero-based index to remove.
 * @returns Updated contiguous episode list (unchanged if only 1 episode remains).
 */
export function removeEpisodeAt(current: readonly EpisodeSpec[], removeIndex: number): readonly EpisodeSpec[] {
  if (current.length <= 1 || removeIndex < 0 || removeIndex >= current.length) return current
  return current
    .filter((_item, index) => index !== removeIndex)
    .map((item, index) => ({ episode: index + 1, title: item.title }))
}

/** Draft values submitted from the script creation wizard. */
export interface CreateScriptDraft {
  readonly title: string
  readonly methodId: MethodId | undefined
  readonly source: BasisRef | undefined
  readonly episodes: readonly EpisodeSpec[]
}

/** Result of validating the script creation wizard form. */
export type CreateScriptValidationResult =
  | { readonly ok: true; readonly title: string; readonly methodId: MethodId; readonly source: BasisRef; readonly episodes: readonly EpisodeSpec[] }
  | { readonly ok: false; readonly errorKey: PlaybooksLocaleKey }

/**
 * Validate creation wizard draft values against `PLY.md` §3 creation preconditions.
 * @param draft - Current wizard form values.
 * @returns Normalized payload on success or localized validation error key.
 */
export function validateCreateScriptForm(draft: CreateScriptDraft): CreateScriptValidationResult {
  const title = draft.title.trim()
  if (!title) return { ok: false, errorKey: 'validationTitleRequired' }
  if (!draft.methodId) return { ok: false, errorKey: 'validationMethodRequired' }
  if (!draft.source || draft.source.version < 1) return { ok: false, errorKey: 'validationSourceRequired' }
  if (draft.episodes.length === 0) return { ok: false, errorKey: 'validationEpisodesRequired' }
  const normalizedEpisodes: EpisodeSpec[] = []
  for (let index = 0; index < draft.episodes.length; index++) {
    const item = draft.episodes[index]
    if (!item) return { ok: false, errorKey: 'validationEpisodesRequired' }
    const episodeTitle = item.title.trim()
    if (!episodeTitle) return { ok: false, errorKey: 'validationEpisodesRequired' }
    normalizedEpisodes.push({ episode: index + 1, title: episodeTitle })
  }
  return {
    ok: true,
    title,
    methodId: draft.methodId,
    source: draft.source,
    episodes: normalizedEpisodes,
  }
}

const KNOWN_PLAYBOOK_ERROR_CODES: readonly PlaybookErrorCode[] = [
  'HUA_PLY_NOT_FOUND',
  'HUA_PLY_INVALID_METHOD',
  'HUA_PLY_INVALID_POSITION',
  'HUA_PLY_MISSING_INPUT',
  'HUA_PLY_STALE_INPUT',
  'HUA_PLY_BUSY',
  'HUA_PLY_REVISION_CONFLICT',
  'HUA_PLY_REQUEST_CONFLICT',
  'HUA_PLY_APPROVAL_REQUIRED',
  'HUA_PLY_CHAIN_FAILED',
  'HUA_PLY_STORAGE_FAILED',
  'HUA_PLY_OUTCOME_UNKNOWN',
]

const ERROR_CODE_TO_LOCALE: Readonly<Record<PlaybookErrorCode, PlaybooksLocaleKey>> = {
  HUA_PLY_NOT_FOUND: 'errorNotFound',
  HUA_PLY_INVALID_METHOD: 'errorInvalidMethod',
  HUA_PLY_INVALID_POSITION: 'errorInvalidPosition',
  HUA_PLY_MISSING_INPUT: 'errorMissingInput',
  HUA_PLY_STALE_INPUT: 'errorStaleInput',
  HUA_PLY_BUSY: 'errorBusy',
  HUA_PLY_REVISION_CONFLICT: 'errorRevisionConflict',
  HUA_PLY_REQUEST_CONFLICT: 'errorRequestConflict',
  HUA_PLY_APPROVAL_REQUIRED: 'errorApprovalRequired',
  HUA_PLY_CHAIN_FAILED: 'errorChainFailed',
  HUA_PLY_STORAGE_FAILED: 'errorStorageFailed',
  HUA_PLY_OUTCOME_UNKNOWN: 'errorOutcomeUnknown',
}

/**
 * Extract a known `HUA_PLY_*` error code from an arbitrary error value.
 * @param error - Thrown error or rejection reason.
 * @returns Matching `PlaybookErrorCode`, or `undefined`.
 */
export function extractPlaybookErrorCode(error: unknown): PlaybookErrorCode | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    const code = KNOWN_PLAYBOOK_ERROR_CODES.find(candidate => candidate === error.code)
    if (code) return code
  }
  if (error instanceof Error) {
    return KNOWN_PLAYBOOK_ERROR_CODES.find(candidate => error.message.includes(candidate))
  }
  if (typeof error === 'string') {
    return KNOWN_PLAYBOOK_ERROR_CODES.find(candidate => error.includes(candidate))
  }
  return undefined
}

/**
 * Map a playbook failure to a user-facing locale key without leaking paths or stack traces.
 * @param error - Thrown error or rejection reason.
 * @returns Locale key describing the error safely.
 */
export function mapPlaybookErrorKey(error: unknown): PlaybooksLocaleKey {
  const code = extractPlaybookErrorCode(error)
  return code ? ERROR_CODE_TO_LOCALE[code] : 'errorUnknown'
}

/**
 * Read the unpriced model from a failed estimate, when a missing price is why it failed.
 * @param error - Thrown error carrying Remote failure details.
 * @returns `provider/model` key, or `undefined` for every other failure.
 */
export function extractUnpricedModel(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('details' in error)) return
  const { details } = error
  if (typeof details !== 'object' || details === null || !('priceMissing' in details) || !('model' in details)) return
  return details.priceMissing === true && typeof details.model === 'string' ? details.model : undefined
}
