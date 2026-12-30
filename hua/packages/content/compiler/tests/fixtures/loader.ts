/** Standalone loader and structural validator for CHN compiler regression fixture datasets. */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  CompilerFixtureCase,
  CompilerFixtureDataset,
  FixtureLocale,
  FixtureShotCase,
} from './types.ts'

const FIXTURES_DIR = dirname(fileURLToPath(import.meta.url))

/** Ordered list of compiler regression fixture JSON files shipped in this directory. */
export const COMPILER_FIXTURE_FILES = [
  'references.fixtures.json',
  'slots-and-capabilities.fixtures.json',
] as const

const ZH_TOKEN_PATTERN = /^(?:图|音频|视频)[1-9]\d*$/
const EN_TOKEN_PATTERN = /^(?:image|audio|video)[1-9]\d*$/

function isArrayValue(value: unknown): boolean {
  return Array.isArray(value)
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Invalid compiler fixture: ${message}`)
  }
}

function tokenMatchesLocale(locale: FixtureLocale, token: string): boolean {
  return locale === 'zh-Hans' ? ZH_TOKEN_PATTERN.test(token) : EN_TOKEN_PATTERN.test(token)
}

function validateShotCase(fixture: CompilerFixtureCase, shot: FixtureShotCase, knownShotIds: ReadonlySet<string>): void {
  const prefix = `${fixture.id}/${shot.input.shotId}`
  const { input, expected } = shot
  const { capabilities } = fixture.modelProfile

  assert(input.documentId.length > 0, `${prefix}: documentId must be non-empty`)
  assert(Number.isInteger(input.documentVersion) && input.documentVersion >= 1, `${prefix}: documentVersion must be >= 1`)
  assert(input.shotId.length > 0, `${prefix}: shotId must be non-empty`)
  assert(Number.isInteger(input.ordinal) && input.ordinal >= 1, `${prefix}: ordinal must be >= 1`)
  assert(input.rawEnvelope.trim().length > 0, `${prefix}: rawEnvelope must be non-empty`)
  assert(input.sourceShotBody.trim().length > 0, `${prefix}: sourceShotBody must be non-empty`)

  assert(
    expected.identity.documentId === input.documentId && expected.identity.shotId === input.shotId,
    `${prefix}: expected.identity must match input documentId and shotId`,
  )
  assert(expected.deterministic, `${prefix}: expected.deterministic must be true`)

  assert(
    expected.durationSeconds >= capabilities.minDurationSeconds
      && expected.durationSeconds <= capabilities.maxDurationSeconds,
    `${prefix}: expected.durationSeconds (${expected.durationSeconds}) outside model bounds [${capabilities.minDurationSeconds}, ${capabilities.maxDurationSeconds}]`,
  )

  if (expected.status === 'blocked') {
    assert(!expected.insertable, `${prefix}: blocked shot must set insertable=false`)
    assert(
      expected.blockedRefs.length > 0 || expected.issues.some(issue => issue.severity === 'error')
        || expected.adjustments.some(item => item.code === 'duration_clamped'),
      `${prefix}: blocked shot must record blockedRefs, an error issue or a clamped duration`,
    )
  } else {
    assert(expected.insertable, `${prefix}: planned shot must set insertable=true`)
    assert(expected.blockedRefs.length === 0, `${prefix}: planned shot must not have blockedRefs`)
  }

  if (input.continuesFromShotId !== undefined) {
    assert(
      knownShotIds.has(input.continuesFromShotId),
      `${prefix}: continuesFromShotId (${input.continuesFromShotId}) must reference a prior shot in the same case`,
    )
    assert(
      expected.continuesFromShotId === input.continuesFromShotId,
      `${prefix}: expected.continuesFromShotId must match input.continuesFromShotId`,
    )
  }

  const slotKeys = new Set<string>()
  const slotCountByKind = new Map<string, number>()
  for (const slot of expected.mediaSlots) {
    assert(!slotKeys.has(slot.key), `${prefix}: duplicate mediaSlot key ${slot.key}`)
    slotKeys.add(slot.key)
    const expectedOrder = slotCountByKind.get(slot.slot) ?? 0
    assert(
      slot.order === expectedOrder,
      `${prefix}: mediaSlot ${slot.key} has order ${slot.order}, expected ${expectedOrder}`,
    )
    slotCountByKind.set(slot.slot, expectedOrder + 1)
  }

  assert(
    (slotCountByKind.get('referenceImages') ?? 0) <= capabilities.maxReferenceImages,
    `${prefix}: referenceImages count exceeds model cap ${capabilities.maxReferenceImages}`,
  )
  assert(
    (slotCountByKind.get('referenceVideos') ?? 0) <= capabilities.maxReferenceVideos,
    `${prefix}: referenceVideos count exceeds model cap ${capabilities.maxReferenceVideos}`,
  )
  assert(
    (slotCountByKind.get('referenceAudios') ?? 0) <= capabilities.maxReferenceAudios,
    `${prefix}: referenceAudios count exceeds model cap ${capabilities.maxReferenceAudios}`,
  )

  for (const mention of expected.promptMentions) {
    assert(
      slotKeys.has(mention.slotKey),
      `${prefix}: promptMention references unknown slotKey ${mention.slotKey}`,
    )
    assert(
      tokenMatchesLocale(fixture.locale, mention.token),
      `${prefix}: promptMention token "${mention.token}" does not match locale ${fixture.locale}`,
    )
  }

  if (expected.keyframeNode) {
    const hasEdgeToVideo = expected.edges.some(edge => edge.fromNodeKey === expected.keyframeNode?.key)
    assert(hasEdgeToVideo, `${prefix}: keyframeNode ${expected.keyframeNode.key} must have an outgoing edge`)
  }
}

/**
 * Validates the structure and cross-field invariants of a parsed fixture dataset.
 * @param raw - Unknown JSON value parsed from a fixture file.
 * @returns The validated compiler fixture dataset.
 */
export function validateCompilerFixtureDataset(raw: unknown): CompilerFixtureDataset {
  assert(typeof raw === 'object' && raw !== null, 'dataset must be an object')
  const dataset = raw as CompilerFixtureDataset
  assert(dataset.schemaVersion === 1, `unsupported schemaVersion: ${String(dataset.schemaVersion)}`)
  assert(typeof dataset.datasetId === 'string' && dataset.datasetId.length > 0, 'datasetId must be non-empty')
  const cases: readonly CompilerFixtureCase[] = dataset.cases
  assert(isArrayValue(cases) && cases.length > 0, 'cases must be a non-empty array')

  const caseIds = new Set<string>()
  for (const fixture of cases) {
    assert(!caseIds.has(fixture.id), `duplicate case id: ${fixture.id}`)
    caseIds.add(fixture.id)
    assert(fixture.locale === 'zh-Hans' || fixture.locale === 'en', `${fixture.id}: unsupported locale`)
    const shots: readonly FixtureShotCase[] = fixture.shots
    assert(isArrayValue(shots) && shots.length > 0, `${fixture.id}: shots must be non-empty`)

    const seenShotIds = new Set<string>()
    let allInsertable = true
    for (const shot of shots) {
      assert(!seenShotIds.has(shot.input.shotId), `${fixture.id}: duplicate shotId ${shot.input.shotId}`)
      validateShotCase(fixture, shot, seenShotIds)
      seenShotIds.add(shot.input.shotId)
      if (!shot.expected.insertable) {
        allInsertable = false
      }
    }

    assert(
      fixture.graphInsertable === allInsertable,
      `${fixture.id}: graphInsertable (${fixture.graphInsertable}) must equal logical AND of shot insertable flags (${allInsertable})`,
    )
  }

  return dataset
}

/**
 * Reads and validates one compiler fixture JSON file from disk.
 * @param fileName - File name relative to the fixtures directory.
 * @returns The parsed and validated dataset.
 */
export function loadCompilerFixtureDataset(fileName: string): CompilerFixtureDataset {
  const fullPath = join(FIXTURES_DIR, fileName)
  const text = readFileSync(fullPath, 'utf8')
  const parsed: unknown = JSON.parse(text)
  return validateCompilerFixtureDataset(parsed)
}

/**
 * Reads and validates all compiler regression fixture datasets in deterministic order.
 * @returns Every validated dataset shipped under `tests/fixtures`.
 */
export function loadAllCompilerFixtureDatasets(): readonly CompilerFixtureDataset[] {
  return COMPILER_FIXTURE_FILES.map(fileName => loadCompilerFixtureDataset(fileName))
}
