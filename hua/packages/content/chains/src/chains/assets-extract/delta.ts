/** assets_extract 链的确定性身份对账、语义校验、状态排序与候选差异构造，移植自 mina assets/extract。 */
import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { AssetId, AssetType, RemoteAssetManifest, VariantInput } from '@hua/story-assets'
import type { AssetInventoryEntry, AssetInventoryVariant } from '../../input.ts'
import {
  jsonOutputParser, type ChainOutputIssue, type ChainOutputParseResult, type ChainOutputParser,
} from '../../json-output.ts'
import type { AssetCandidate, AssetCandidateId } from '../../results.ts'
import {
  AssetExtractionOutputSchema, MAX_EXTRACTION_UNRESOLVED,
  type AssetExtractionItem, type AssetExtractionOutput, type AssetExtractionState,
} from './schema.ts'

const MAX_EVIDENCE_CHARS = 4_000
const MAX_UNRESOLVED_CHARS = 300
const VALID_STATE_KEY = /^[a-z0-9][a-z0-9-]{0,119}$/
const MANIFEST_LINE = /^@(char|scene|prop)_([a-z0-9][a-z0-9-]*)(.*)$/

/** 资产差异对账的可选约束。 */
export interface ReconcileAssetsExtractionOptions {
  /** 请求清单按单一资产类别过滤时，拒绝超出该类别的模型条目。 */
  readonly filterType?: AssetType
}

/** 通过语义校验与差异计算后的资产抽取结果，可直接组装为链候选。 */
export interface ReconciledAssetsExtraction {
  /** 仅包含存在真实新增或变更的待确认候选项，未变化资产不入列。 */
  readonly items: readonly AssetCandidate[]
  /** 原文提及但与当前清单完全一致、无需写入的已有资产 ID。 */
  readonly unchangedAssetIds: readonly AssetId[]
  /** 去重后的模糊或不确定项说明，供审阅诊断展示。 */
  readonly unresolved: readonly string[]
}

function normalizeName(value: string): string {
  return value.normalize('NFKC').trim()
}

function normalizeIdentity(value: string): string {
  return normalizeName(value).toLocaleLowerCase('und')
}

function stripAtPrefix(value: string): string {
  const trimmed = value.normalize('NFKC').trim()
  return trimmed.startsWith('@') ? trimmed.slice(1).trim() : trimmed
}

function digest(value: string, length: number): string {
  return createHash('sha256').update(value).digest('hex').slice(0, length)
}

/**
 * 将模型输出的状态键归一化为合法的 `stateKey`；保留已有合法 ASCII 键，非 ASCII 或含非法字符时映射为确定性哈希键。
 * @param key - 模型输出的原始状态键。
 * @returns 归一化后的合法 `stateKey`。
 */
export function normalizeAssetStateKey(key: string): string {
  const trimmed = stripAtPrefix(key)
  const lowered = trimmed.toLowerCase()
  if (lowered === 'base') return 'base'
  return VALID_STATE_KEY.test(lowered) ? lowered : `state-${digest(trimmed, 24)}`
}

/**
 * 为候选项生成运行内稳定、与 AST 最终 `refKey` 无关的 `AssetCandidateId`。
 * @param kind - 新增或更新类别。
 * @param identityKey - 稳定身份标识（更新为真实 `AssetId`，新增为 `type:normalizedName`）。
 * @returns 品牌化的 `AssetCandidateId`。
 */
export function makeAssetCandidateId(kind: 'create' | 'update', identityKey: string): AssetCandidateId {
  return brandString<AssetCandidateId>(
    kind === 'update' ? `update:${identityKey}` : `create:${digest(identityKey, 16)}`,
  )
}

function parseManifestLabels(rest: string): readonly string[] {
  const labels: string[] = []
  let cursor = rest.trimStart()
  while (cursor.startsWith('"')) {
    let end = 1
    let escaped = false
    while (end < cursor.length) {
      const ch = cursor[end]
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        break
      }
      end += 1
    }
    if (end >= cursor.length) break
    try {
      const parsed: unknown = JSON.parse(cursor.slice(0, end + 1))
      if (typeof parsed === 'string') labels.push(parsed)
    } catch (error) {
      // 无法解析的引号片段按省略处理，避免把截断文本当作资产名。
      void error
      break
    }
    cursor = cursor.slice(end + 1).trimStart()
  }
  return labels
}

/**
 * 当旧快照缺少结构化 `assetInventory` 时，从 `RemoteAssetManifest` 尽力还原基础清单条目。
 * @param manifest - 冻结的紧凑清单及其引用映射。
 * @returns 基础资产清单条目列表。
 */
export function inventoryFromManifest(manifest: RemoteAssetManifest | undefined): readonly AssetInventoryEntry[] {
  if (!manifest) return []
  const byRef = new Map<string, { name?: string; description?: string | null }>()
  for (const line of manifest.text.split('\n')) {
    const match = MANIFEST_LINE.exec(line)
    if (!match) continue
    const refKey = `${match[1]}_${match[2]}`
    const [name, description] = parseManifestLabels(match[3] ?? '')
    byRef.set(refKey, { ...(name !== undefined && { name }), ...(description !== undefined && { description }) })
  }
  const entries: AssetInventoryEntry[] = []
  for (const [refKey, resolved] of Object.entries(manifest.refs)) {
    if (resolved.kind !== 'asset') continue
    const type: AssetType | undefined = refKey.startsWith('char_') ? 'character'
      : refKey.startsWith('scene_') ? 'scene'
      : refKey.startsWith('prop_') ? 'prop'
      : undefined
    if (!type) continue
    const parsed = byRef.get(refKey)
    entries.push({
      id: resolved.assetId,
      type,
      refKey,
      name: parsed?.name ?? refKey,
      description: parsed?.description ?? null,
      variants: [],
    })
  }
  return entries
}

interface NormalizedState {
  readonly index: number
  readonly stateKey: string
  readonly title: string
  readonly inheritsFromRaw?: string
  readonly excerpt?: string
}

interface ResolvedState extends NormalizedState {
  readonly parentStateKey?: string
  readonly parentVariantId?: AssetInventoryVariant['id']
}

function collectEvidence(item: AssetExtractionItem): string {
  const seen = new Set<string>()
  const parts: string[] = []
  for (const raw of [item.evidence, ...item.states.map(state => state.excerpt)]) {
    const text = raw?.trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    parts.push(text)
  }
  return parts.join('\n').slice(0, MAX_EVIDENCE_CHARS)
}

function summarizeUnresolved(values: readonly string[]): readonly string[] {
  const unique = [...new Set(values.map(value => value.trim().slice(0, MAX_UNRESOLVED_CHARS)).filter(Boolean))]
  return unique.slice(0, MAX_EXTRACTION_UNRESOLVED)
}

function sameNameQuestion({ name, refKey, description }: AssetInventoryEntry, found: string): string {
  const brief = (value: string) => Array.from(value.replace(/\s+/gu, ' ').trim()).slice(0, 80).join('')
  return `「${name}」与已有的 @${refKey} 同名但描述不同，请确认是不是同一个人。已有：${brief(description ?? '')}。剧本：${brief(found)}。`
}

function normalizeAndOrderStates(
  itemIndex: number,
  states: readonly AssetExtractionState[],
  existing: AssetInventoryEntry | undefined,
  issues: ChainOutputIssue[],
): readonly ResolvedState[] {
  const existingByStateKey = new Map<string, AssetInventoryVariant>()
  const existingByRefKey = new Map<string, AssetInventoryVariant>()
  const existingById = new Map<string, AssetInventoryVariant>()
  for (const variant of existing?.variants ?? []) {
    existingByStateKey.set(variant.stateKey.toLowerCase(), variant)
    existingByRefKey.set(variant.refKey.toLowerCase(), variant)
    existingById.set(variant.id, variant)
  }

  const normalized: NormalizedState[] = []
  const seenKeys = new Set<string>()
  for (const [stateIndex, state] of states.entries()) {
    const rawKey = stripAtPrefix(state.key)
    const matchedExisting = existingByStateKey.get(rawKey.toLowerCase()) ?? existingByRefKey.get(rawKey.toLowerCase())
    const stateKey = matchedExisting ? matchedExisting.stateKey : normalizeAssetStateKey(rawKey)
    const lookupKey = stateKey.toLowerCase()
    if (seenKeys.has(lookupKey)) {
      issues.push({
        code: 'DUPLICATE_STATE_KEY',
        path: `assets.${itemIndex}.states.${stateIndex}.key`,
        message: '同一资产包含重复的状态键。',
        repairMessage: `Duplicate state key "${state.key}" on assets.${itemIndex}; declare each state once.`,
      })
      continue
    }
    seenKeys.add(lookupKey)
    const inheritsRaw = state.inheritsFrom ? stripAtPrefix(state.inheritsFrom) : undefined
    normalized.push({
      index: stateIndex,
      stateKey,
      title: normalizeName(state.title),
      ...(inheritsRaw ? { inheritsFromRaw: inheritsRaw } : {}),
      ...(state.excerpt?.trim() ? { excerpt: state.excerpt.trim() } : {}),
    })
  }

  const declaredKeys = new Map<string, string>(normalized.map(state => [state.stateKey.toLowerCase(), state.stateKey]))
  const knownStates = new Set<string>(['base', ...existingByStateKey.keys(), ...declaredKeys.keys()])

  const resolved: ResolvedState[] = []
  const edges = new Map<string, string>()

  for (const variant of existing?.variants ?? []) {
    if (variant.inheritsFromVariantId) {
      const parent = existingById.get(variant.inheritsFromVariantId)
      if (parent) edges.set(variant.stateKey.toLowerCase(), parent.stateKey.toLowerCase())
    }
  }

  for (const state of normalized) {
    const statePath = `assets.${itemIndex}.states.${state.index}.inheritsFrom`
    const existingVariant = existingByStateKey.get(state.stateKey.toLowerCase())
    const storedParent = existingVariant?.inheritsFromVariantId
      ? existingById.get(existingVariant.inheritsFromVariantId)
      : undefined
    const inheritsRaw = state.inheritsFromRaw

    if (state.stateKey === 'base') {
      if (inheritsRaw && inheritsRaw.toLowerCase() !== 'base') {
        issues.push({
          code: 'DEFAULT_STATE_INHERITS',
          path: statePath,
          message: '默认状态 base 不能继承其他状态。',
          repairMessage: `Default state "base" on assets.${itemIndex} cannot specify inheritsFrom "${inheritsRaw}".`,
        })
      }
      resolved.push(state)
      continue
    }

    let parentStateKey: string | undefined
    let parentVariantId: AssetInventoryVariant['id'] | undefined

    if (inheritsRaw) {
      const matchedParentVariant = existingByStateKey.get(inheritsRaw.toLowerCase())
        ?? existingByRefKey.get(inheritsRaw.toLowerCase())
      if (matchedParentVariant) {
        parentStateKey = matchedParentVariant.stateKey
        parentVariantId = matchedParentVariant.id
      } else {
        const candidateKey = normalizeAssetStateKey(inheritsRaw)
        const lookup = candidateKey.toLowerCase()
        if (knownStates.has(lookup)) {
          parentStateKey = declaredKeys.get(lookup) ?? existingByStateKey.get(lookup)?.stateKey ?? candidateKey
          parentVariantId = existingByStateKey.get(lookup)?.id
        } else {
          issues.push({
            code: 'UNKNOWN_INHERITED_STATE',
            path: statePath,
            message: '状态继承指向了不存在的状态。',
            repairMessage: `State "${state.stateKey}" inherits from unknown state "${inheritsRaw}"; use "base" or another declared state key of the same asset.`,
          })
          resolved.push(state)
          continue
        }
      }

      if (parentStateKey.toLowerCase() === state.stateKey.toLowerCase()) {
        issues.push({
          code: 'CYCLIC_STATE_INHERITANCE',
          path: statePath,
          message: '状态不能继承自身。',
          repairMessage: `State "${state.stateKey}" cannot inherit from itself.`,
        })
        resolved.push(state)
        continue
      }

      if (existingVariant) {
        const expectedParentKey = storedParent?.stateKey.toLowerCase() ?? 'base'
        if (parentStateKey.toLowerCase() !== expectedParentKey) {
          issues.push({
            code: 'REPARENT_EXISTING_STATE',
            path: statePath,
            message: '已有状态不能修改继承关系。',
            repairMessage: `Existing state "${state.stateKey}" cannot change inheritance to "${parentStateKey}"; preserve its current parent "${expectedParentKey}" or omit inheritsFrom.`,
          })
          resolved.push(state)
          continue
        }
      }

      edges.set(state.stateKey.toLowerCase(), parentStateKey.toLowerCase())
    } else if (storedParent) {
      parentStateKey = storedParent.stateKey
      parentVariantId = storedParent.id
    }

    resolved.push({
      ...state,
      ...(parentStateKey !== undefined && { parentStateKey }),
      ...(parentVariantId !== undefined && { parentVariantId }),
    })
  }

  // 检测跨既有变体与本次声明变体的继承环。
  const done = new Set<string>()
  for (const state of resolved) {
    const start = state.stateKey.toLowerCase()
    if (done.has(start)) continue
    const path: string[] = []
    const inPath = new Map<string, number>()
    let current: string | undefined = start
    while (current !== undefined) {
      const cycleAt = inPath.get(current)
      if (cycleAt !== undefined) {
        const cycle = [...path.slice(cycleAt), current].join(' -> ')
        issues.push({
          code: 'CYCLIC_STATE_INHERITANCE',
          path: `assets.${itemIndex}.states`,
          message: '资产状态之间存在循环继承。',
          repairMessage: `Cyclic state inheritance on assets.${itemIndex}: ${cycle}. Break the cycle so states inherit acyclically from base.`,
        })
        break
      }
      if (done.has(current)) break
      inPath.set(current, path.length)
      path.push(current)
      current = edges.get(current)
    }
    for (const node of path) done.add(node)
  }

  // 父状态优先排序，保持确定性顺序。
  const byKey = new Map(resolved.map(state => [state.stateKey.toLowerCase(), state]))
  const ordered: ResolvedState[] = []
  const visited = new Set<string>()
  const visit = (key: string) => {
    if (visited.has(key)) return
    visited.add(key)
    const state = byKey.get(key)
    if (!state) return
    if (state.parentStateKey && state.parentStateKey.toLowerCase() !== key) {
      visit(state.parentStateKey.toLowerCase())
    }
    ordered.push(state)
  }
  for (const state of resolved) visit(state.stateKey.toLowerCase())
  return ordered
}

/**
 * 对照冻结的 AST 清单校验资产抽取结果，消除无变化项并构造待逐项确认的 `AssetCandidate` 列表。
 * @param output - 已通过结构校验的模型资产抽取输出。
 * @param inventory - 冻结的当前域 AST 清单摘要。
 * @param options - 可选资产类别过滤约束。
 * @returns 校验通过的差异候选列表，或可供修复循环定位的语义错误。
 */
export function reconcileAssetsExtraction(
  output: AssetExtractionOutput,
  inventory: readonly AssetInventoryEntry[],
  options: ReconcileAssetsExtractionOptions = {},
): ChainOutputParseResult<ReconciledAssetsExtraction> {
  const issues: ChainOutputIssue[] = []
  const byRefKey = new Map(inventory.map(asset => [asset.refKey.toLowerCase(), asset]))
  const byTypeAndName = new Map<string, AssetInventoryEntry>()
  for (const asset of inventory) {
    byTypeAndName.set(`${asset.type}:${normalizeIdentity(asset.name)}`, asset)
  }

  const seenExistingIds = new Set<AssetId>()
  const seenNewRefs = new Set<string>()
  const seenTypeNames = new Map<string, number>()

  const items: AssetCandidate[] = []
  const unchangedAssetIds: AssetId[] = []
  const ambiguous: string[] = []

  for (const [index, entry] of output.assets.entries()) {
    if (options.filterType && entry.assetType !== options.filterType) {
      issues.push({
        code: 'ASSET_TYPE_FILTER_MISMATCH',
        path: `assets.${index}.assetType`,
        message: '抽取的资产类别超出本次请求的清单范围。',
        repairMessage: `assets.${index}.assetType "${entry.assetType}" does not match requested filter "${options.filterType}". Return only "${options.filterType}" assets.`,
      })
      continue
    }

    const cleanedRef = stripAtPrefix(entry.ref)
    const refLookup = cleanedRef.toLowerCase()
    const normalizedName = normalizeName(entry.name)
    const nameKey = `${entry.assetType}:${normalizeIdentity(normalizedName)}`
    const normalizedDescription = entry.description.trim()

    const matchedByRef = byRefKey.get(refLookup)
    if (matchedByRef && matchedByRef.type !== entry.assetType) {
      issues.push({
        code: 'ASSET_TYPE_CONFLICT',
        path: `assets.${index}.assetType`,
        message: '已有资产的类别与清单不一致。',
        repairMessage: `Existing asset "${matchedByRef.refKey}" has type "${matchedByRef.type}", not "${entry.assetType}". Keep the existing assetType or choose a new local ref.`,
      })
      continue
    }

    const matchedByName = byTypeAndName.get(nameKey)
    if (matchedByRef && matchedByName && matchedByName.id !== matchedByRef.id) {
      issues.push({
        code: 'ASSET_NAME_CONFLICT',
        path: `assets.${index}.name`,
        message: '已有资产的新名称与清单中另一同类资产重名。',
        repairMessage: `Renaming "${matchedByRef.refKey}" to "${normalizedName}" collides with existing asset "${matchedByName.refKey}". Keep distinct names or record ambiguity in unresolved.`,
      })
      continue
    }

    // 沿用清单引用才表示同一身份。临时引用撞名且描述不同，须由用户判断。
    if (!matchedByRef && matchedByName?.type === 'character' && matchedByName.description?.trim() && normalizedDescription
      && matchedByName.description.trim() !== normalizedDescription) {
      ambiguous.push(sameNameQuestion(matchedByName, normalizedDescription))
      continue
    }

    const existing = matchedByRef ?? matchedByName
    if (existing) {
      if (seenExistingIds.has(existing.id)) {
        issues.push({
          code: 'DUPLICATE_ASSET_REF',
          path: `assets.${index}.ref`,
          message: '同一已有资产在输出中重复出现。',
          repairMessage: `Existing asset "${existing.refKey}" appears more than once; merge all facts and states for one identity into a single entry.`,
        })
        continue
      }
      seenExistingIds.add(existing.id)
    } else {
      if (seenNewRefs.has(refLookup)) {
        issues.push({
          code: 'DUPLICATE_ASSET_REF',
          path: `assets.${index}.ref`,
          message: '输出中存在重复的新资产临时引用键。',
          repairMessage: `Duplicate local ref "${cleanedRef}" at assets.${index}; each new identity must have a unique ref.`,
        })
        continue
      }
      seenNewRefs.add(refLookup)
    }

    const previousNameAt = seenTypeNames.get(nameKey)
    if (previousNameAt !== undefined) {
      issues.push({
        code: 'DUPLICATE_ASSET_NAME',
        path: `assets.${index}.name`,
        message: '同类别下出现重复的资产名称。',
        repairMessage: `Duplicate ${entry.assetType} name "${normalizedName}" (already declared at assets.${previousNameAt}); return one entry per identity.`,
      })
      continue
    }
    seenTypeNames.set(nameKey, index)

    const issueCountBeforeStates = issues.length
    const states = normalizeAndOrderStates(index, entry.states, existing, issues)
    if (issues.length > issueCountBeforeStates) continue

    const evidence = collectEvidence(entry)

    if (existing) {
      const existingVariants = new Map(existing.variants.map(variant => [variant.stateKey.toLowerCase(), variant]))
      const nameChanged = normalizedName !== normalizeName(existing.name)
      const descriptionChanged = normalizedDescription !== (existing.description ?? '').trim()
      const deltaVariants: VariantInput[] = []

      for (const state of states) {
        if (state.stateKey === 'base') continue
        const prior = existingVariants.get(state.stateKey.toLowerCase())
        if (!prior) {
          deltaVariants.push({
            stateKey: state.stateKey,
            title: state.title,
            ...(state.parentVariantId !== undefined && { inheritsFromVariantId: state.parentVariantId }),
          })
        } else if (state.title !== normalizeName(prior.title)) {
          deltaVariants.push({ stateKey: state.stateKey, title: state.title })
        }
      }

      if (!nameChanged && !descriptionChanged && deltaVariants.length === 0) {
        unchangedAssetIds.push(existing.id)
        continue
      }

      if (!evidence) {
        issues.push({
          code: 'MISSING_EVIDENCE',
          path: `assets.${index}.evidence`,
          message: '变更的资产缺少剧本原文依据。',
          repairMessage: `Updated asset "${existing.refKey}" (${normalizedName}) is missing source evidence; provide a supporting quote from the script in "evidence".`,
        })
        continue
      }

      items.push({
        itemId: makeAssetCandidateId('update', existing.id),
        evidence,
        input: {
          id: existing.id,
          type: existing.type,
          name: normalizedName,
          ...(descriptionChanged && { description: normalizedDescription }),
          ...(deltaVariants.length > 0 && { variants: deltaVariants }),
        },
      })
      continue
    }

    if (!evidence) {
      issues.push({
        code: 'MISSING_EVIDENCE',
        path: `assets.${index}.evidence`,
        message: '新增的资产缺少剧本原文依据。',
        repairMessage: `New ${entry.assetType} "${normalizedName}" is missing source evidence; provide a supporting quote from the script in "evidence".`,
      })
      continue
    }

    const newVariants: VariantInput[] = states
      .filter(state => state.stateKey !== 'base')
      .map(state => ({ stateKey: state.stateKey, title: state.title }))

    items.push({
      itemId: makeAssetCandidateId('create', nameKey),
      evidence,
      input: {
        createOnly: true,
        type: entry.assetType,
        name: normalizedName,
        description: normalizedDescription,
        ...(newVariants.length > 0 && { variants: newVariants }),
      },
    })
  }

  const [firstIssue, ...restIssues] = issues
  if (firstIssue) {
    return { ok: false, kind: 'semantic', issues: [firstIssue, ...restIssues] }
  }

  return {
    ok: true,
    value: {
      items,
      unchangedAssetIds,
      unresolved: summarizeUnresolved([...ambiguous, ...output.unresolved]),
    },
  }
}

/**
 * 构造绑定冻结 AST 清单的 `assets_extract` 确定性解析器，组合 JSON 结构校验与领域语义校验。
 * @param inventory - 冻结的当前域 AST 清单摘要。
 * @param options - 可选资产类别过滤约束。
 * @returns 可直接传给 `runChainOutput` 的解析器。
 */
export function createAssetsExtractParser(
  inventory: readonly AssetInventoryEntry[],
  options: ReconcileAssetsExtractionOptions = {},
): ChainOutputParser<ReconciledAssetsExtraction> {
  return jsonOutputParser(AssetExtractionOutputSchema, value => reconcileAssetsExtraction(value, inventory, options))
}
