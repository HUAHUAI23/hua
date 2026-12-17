/**
 * Reference-integrity and structural validators for PLY fixture JSON files.
 *
 * Ensures every stage, step, episode, document, checkpoint, and expected
 * position or version path inside the table-driven fixtures resolves cleanly
 * without dangling IDs or contradictory coordinates.
 */

import type {
  FixtureCheckpointSnapshot,
  FixtureEpisodeSpec,
  FixtureMethodDefinition,
  FixturePosition,
  ProgressionFixtureSet,
  StalenessFixtureSet,
} from './schema.ts'

/** Single validation error reported against a fixture path. */
export interface FixtureValidationIssue {
  readonly path: string
  readonly message: string
}

interface MethodIndex {
  readonly stageOrder: ReadonlyMap<string, number>
  readonly stageById: ReadonlyMap<string, FixtureMethodDefinition['stages'][number]>
  readonly stepOrderByStage: ReadonlyMap<string, ReadonlyMap<string, number>>
  readonly stepByKey: ReadonlyMap<string, FixtureMethodDefinition['stages'][number]['steps'][number]>
}

const stepKey = (stageId: string, stepId: string): string => `${stageId}::${stepId}`

const positionKey = (position: FixturePosition): string =>
  `${position.stageId}:${position.stepId}:${String(position.episode)}`

const positionSeqKey = (position: FixturePosition, seq: number): string =>
  `${positionKey(position)}:${seq}`

const positionsEqual = (a: FixturePosition | null, b: FixturePosition | null): boolean => {
  if (a === null || b === null) {
    return a === b
  }
  return a.stageId === b.stageId && a.stepId === b.stepId && a.episode === b.episode
}

const buildMethodIndex = (method: FixtureMethodDefinition): MethodIndex => {
  const stageOrder = new Map<string, number>()
  const stageById = new Map<string, FixtureMethodDefinition['stages'][number]>()
  const stepOrderByStage = new Map<string, Map<string, number>>()
  const stepByKey = new Map<string, FixtureMethodDefinition['stages'][number]['steps'][number]>()

  for (let sIdx = 0; sIdx < method.stages.length; sIdx += 1) {
    const stage = method.stages[sIdx]!
    if (!stageOrder.has(stage.id)) {
      stageOrder.set(stage.id, sIdx)
      stageById.set(stage.id, stage)
    }
    const stepMap = new Map<string, number>()
    for (let tIdx = 0; tIdx < stage.steps.length; tIdx += 1) {
      const step = stage.steps[tIdx]!
      if (!stepMap.has(step.id)) {
        stepMap.set(step.id, tIdx)
        stepByKey.set(stepKey(stage.id, step.id), step)
      }
    }
    stepOrderByStage.set(stage.id, stepMap)
  }

  return { stageOrder, stageById, stepOrderByStage, stepByKey }
}

/**
 * Validates a playbook method definition against PLY §3.1 rules.
 *
 * @param method - Method definition to validate.
 * @param basePath - Diagnostic path prefix for reported issues.
 * @returns List of validation issues; empty when valid.
 */
export function validateMethodDefinition(
  method: FixtureMethodDefinition,
  basePath: string,
): FixtureValidationIssue[] {
  const issues: FixtureValidationIssue[] = []
  if (method.stages.length === 0) {
    issues.push({ path: `${basePath}.stages`, message: 'Method must declare at least one stage.' })
    return issues
  }

  const seenStages = new Set<string>()
  const index = buildMethodIndex(method)

  for (let sIdx = 0; sIdx < method.stages.length; sIdx += 1) {
    const stage = method.stages[sIdx]!
    const stagePath = `${basePath}.stages[${sIdx}](${stage.id})`
    if (seenStages.has(stage.id)) {
      issues.push({ path: stagePath, message: `Duplicate stage id "${stage.id}".` })
    }
    seenStages.add(stage.id)

    if (stage.steps.length === 0) {
      issues.push({ path: `${stagePath}.steps`, message: `Stage "${stage.id}" must declare at least one step.` })
    }

    const seenSteps = new Set<string>()
    for (let tIdx = 0; tIdx < stage.steps.length; tIdx += 1) {
      const step = stage.steps[tIdx]!
      const stepPath = `${stagePath}.steps[${tIdx}](${step.id})`
      if (seenSteps.has(step.id)) {
        issues.push({ path: stepPath, message: `Duplicate step id "${step.id}" in stage "${stage.id}".` })
      }
      seenSteps.add(step.id)

      if (!stage.episodic && step.scope === 'episode') {
        issues.push({
          path: stepPath,
          message: `Non-episodic stage "${stage.id}" cannot contain episodic step "${step.id}".`,
        })
      }

      for (let cIdx = 0; cIdx < step.context.length; cIdx += 1) {
        const ref = step.context[cIdx]!
        const refPath = `${stepPath}.context[${cIdx}]`
        if (ref.kind === 'step') {
          const targetStageOrder = index.stageOrder.get(ref.stageId)
          const targetStepOrder = index.stepOrderByStage.get(ref.stageId)?.get(ref.stepId)
          if (targetStageOrder === undefined || targetStepOrder === undefined) {
            issues.push({
              path: refPath,
              message: `Dangling step reference "${ref.stageId}/${ref.stepId}".`,
            })
          } else if (
            targetStageOrder > sIdx
            || (targetStageOrder === sIdx && targetStepOrder >= tIdx)
          ) {
            issues.push({
              path: refPath,
              message: `Forward or self step dependency "${ref.stageId}/${ref.stepId}" is forbidden.`,
            })
          }
        } else if (ref.kind === 'follows_delivery') {
          if (!stage.episodic || stage.episodic.follows !== ref.stageId) {
            issues.push({
              path: refPath,
              message: `Context follows_delivery "${ref.stageId}" does not match stage.episodic.follows.`,
            })
          }
        } else if (ref.kind === 'continuity') {
          if (!stage.episodic) {
            issues.push({
              path: refPath,
              message: `Non-episodic stage "${stage.id}" cannot use continuity context.`,
            })
          } else if (ref.count !== stage.episodic.continuity) {
            issues.push({
              path: refPath,
              message: `Continuity context count ${ref.count} does not match stage continuity ${stage.episodic.continuity}.`,
            })
          }
        }
      }
    }

    if (stage.episodic) {
      const { batchSize, resumeStep, follows, continuity } = stage.episodic
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 20) {
        issues.push({
          path: `${stagePath}.episodic.batchSize`,
          message: `batchSize must be an integer in 1..20, got ${batchSize}.`,
        })
      }
      if (!Number.isInteger(continuity) || continuity < 0 || continuity > 5) {
        issues.push({
          path: `${stagePath}.episodic.continuity`,
          message: `continuity must be an integer in 0..5, got ${continuity}.`,
        })
      }
      const resumeStepDef = index.stepByKey.get(stepKey(stage.id, resumeStep))
      if (!resumeStepDef) {
        issues.push({
          path: `${stagePath}.episodic.resumeStep`,
          message: `Dangling resumeStep "${resumeStep}" in stage "${stage.id}".`,
        })
      } else if (resumeStepDef.scope !== 'episode') {
        issues.push({
          path: `${stagePath}.episodic.resumeStep`,
          message: `resumeStep "${resumeStep}" in stage "${stage.id}" must have episode scope.`,
        })
      }
      if (follows !== undefined) {
        const followedOrder = index.stageOrder.get(follows)
        const followedStage = index.stageById.get(follows)
        if (followedOrder === undefined || !followedStage) {
          issues.push({
            path: `${stagePath}.episodic.follows`,
            message: `Dangling follows stage "${follows}".`,
          })
        } else if (followedOrder >= sIdx) {
          issues.push({
            path: `${stagePath}.episodic.follows`,
            message: `follows stage "${follows}" must precede stage "${stage.id}".`,
          })
        } else if (!followedStage.episodic) {
          issues.push({
            path: `${stagePath}.episodic.follows`,
            message: `follows stage "${follows}" must be episodic.`,
          })
        }
      }
    }
  }

  const deliveryStep = index.stepByKey.get(stepKey(method.delivery.stageId, method.delivery.stepId))
  if (!deliveryStep) {
    issues.push({
      path: `${basePath}.delivery`,
      message: `Dangling delivery position "${method.delivery.stageId}/${method.delivery.stepId}".`,
    })
  }

  return issues
}

const validateEpisodes = (
  episodes: readonly FixtureEpisodeSpec[],
  basePath: string,
): { issues: FixtureValidationIssue[]; episodeSet: ReadonlySet<number> } => {
  const issues: FixtureValidationIssue[] = []
  const episodeSet = new Set<number>()
  if (episodes.length === 0) {
    issues.push({ path: `${basePath}.episodes`, message: 'Script must declare at least 1 episode.' })
    return { issues, episodeSet }
  }
  for (let idx = 0; idx < episodes.length; idx += 1) {
    const expectedNo = idx + 1
    const ep = episodes[idx]!
    if (ep.episode !== expectedNo) {
      issues.push({
        path: `${basePath}.episodes[${idx}]`,
        message: `Episodes must be numbered contiguously from 1; expected ${expectedNo}, got ${ep.episode}.`,
      })
    }
    if (ep.title.trim().length === 0) {
      issues.push({ path: `${basePath}.episodes[${idx}].title`, message: 'Episode title must be non-empty.' })
    }
    episodeSet.add(ep.episode)
  }
  return { issues, episodeSet }
}

const validatePosition = (
  position: FixturePosition,
  index: MethodIndex,
  episodeSet: ReadonlySet<number>,
  path: string,
): FixtureValidationIssue[] => {
  const step = index.stepByKey.get(stepKey(position.stageId, position.stepId))
  if (!step) {
    return [{ path, message: `Position references unknown step "${position.stageId}/${position.stepId}".` }]
  }
  if (step.scope === 'series' && position.episode !== null) {
    return [{
      path,
      message: `Series step "${position.stageId}/${position.stepId}" must use episode: null, got ${position.episode}.`,
    }]
  }
  if (step.scope === 'episode') {
    if (position.episode === null || !episodeSet.has(position.episode)) {
      return [{
        path,
        message: `Episodic step "${position.stageId}/${position.stepId}" has out-of-range episode ${String(position.episode)}.`,
      }]
    }
  }
  return []
}

/**
 * Validates every case and internal reference in `progression.fixtures.json`.
 *
 * @param fixtureSet - Parsed progression fixture dataset.
 * @returns List of validation issues; empty when all references are intact.
 */
export function validateProgressionFixtureSet(fixtureSet: ProgressionFixtureSet): FixtureValidationIssue[] {
  const issues: FixtureValidationIssue[] = []
  const caseIds = new Set<string>()

  for (let cIdx = 0; cIdx < fixtureSet.cases.length; cIdx += 1) {
    const item = fixtureSet.cases[cIdx]!
    const casePath = `cases[${cIdx}](${item.id})`
    if (caseIds.has(item.id)) {
      issues.push({ path: casePath, message: `Duplicate progression case id "${item.id}".` })
    }
    caseIds.add(item.id)

    issues.push(...validateMethodDefinition(item.method, `${casePath}.method`))
    const { issues: epIssues, episodeSet } = validateEpisodes(item.episodes, casePath)
    issues.push(...epIssues)
    const index = buildMethodIndex(item.method)

    if (item.expectedBatches) {
      let expectedStart = 1
      for (let bIdx = 0; bIdx < item.expectedBatches.length; bIdx += 1) {
        const batch = item.expectedBatches[bIdx]!
        if (batch.index !== bIdx + 1 || batch.from !== expectedStart || batch.to < batch.from) {
          issues.push({
            path: `${casePath}.expectedBatches[${bIdx}]`,
            message: `Batch range [${batch.from}..${batch.to}] is not contiguous from ${expectedStart}.`,
          })
        }
        expectedStart = batch.to + 1
      }
      if (item.episodes.length > 0 && expectedStart - 1 !== item.episodes.length) {
        issues.push({
          path: `${casePath}.expectedBatches`,
          message: `Expected batches end at ${expectedStart - 1}, but script has ${item.episodes.length} episodes.`,
        })
      }
    }

    for (let oIdx = 0; oIdx < item.observations.length; oIdx += 1) {
      const obs = item.observations[oIdx]!
      const obsPath = `${casePath}.observations[${oIdx}](${obs.label})`
      for (let aIdx = 0; aIdx < obs.adopted.length; aIdx += 1) {
        const rec = obs.adopted[aIdx]!
        issues.push(...validatePosition(rec.position, index, episodeSet, `${obsPath}.adopted[${aIdx}].position`))
        if (!Number.isInteger(rec.seq) || rec.seq < 1) {
          issues.push({ path: `${obsPath}.adopted[${aIdx}].seq`, message: `seq must be >= 1, got ${rec.seq}.` })
        }
        if (!Number.isInteger(rec.version) || rec.version < 1) {
          issues.push({ path: `${obsPath}.adopted[${aIdx}].version`, message: `version must be >= 1, got ${rec.version}.` })
        }
      }
      for (let pIdx = 0; pIdx < (obs.pending ?? []).length; pIdx += 1) {
        const pend = obs.pending![pIdx]!
        issues.push(...validatePosition(pend.position, index, episodeSet, `${obsPath}.pending[${pIdx}].position`))
      }
      if (obs.focusPosition) {
        issues.push(...validatePosition(obs.focusPosition, index, episodeSet, `${obsPath}.focusPosition`))
      }
      if (obs.expectedNextPosition) {
        issues.push(...validatePosition(obs.expectedNextPosition, index, episodeSet, `${obsPath}.expectedNextPosition`))
      }
      for (let wIdx = 0; wIdx < (obs.expectedWaiting ?? []).length; wIdx += 1) {
        const wait = obs.expectedWaiting![wIdx]!
        issues.push(
          ...validatePosition(wait.requiredPosition, index, episodeSet, `${obsPath}.expectedWaiting[${wIdx}].requiredPosition`),
        )
      }
      for (const epNo of obs.expectedContinuityEpisodes ?? []) {
        if (!episodeSet.has(epNo)) {
          issues.push({
            path: `${obsPath}.expectedContinuityEpisodes`,
            message: `Continuity episode ${epNo} does not exist in script episodes.`,
          })
        }
      }
    }
  }

  const validationIds = new Set<string>()
  for (let vIdx = 0; vIdx < fixtureSet.methodValidationCases.length; vIdx += 1) {
    const item = fixtureSet.methodValidationCases[vIdx]!
    const vPath = `methodValidationCases[${vIdx}](${item.id})`
    if (validationIds.has(item.id)) {
      issues.push({ path: vPath, message: `Duplicate method validation case id "${item.id}".` })
    }
    validationIds.add(item.id)
    const methodIssues = validateMethodDefinition(item.method, `${vPath}.method`)
    if (item.expectedValid && methodIssues.length > 0) {
      issues.push({
        path: vPath,
        message: `Expected valid method but validator reported: ${methodIssues.map(i => i.message).join('; ')}`,
      })
    }
    if (!item.expectedValid && methodIssues.length === 0) {
      issues.push({
        path: vPath,
        message: 'Expected invalid method but validator reported no issues.',
      })
    }
  }

  return issues
}

/**
 * Validates every case, phase, checkpoint, and version path in `staleness.fixtures.json`.
 *
 * @param fixtureSet - Parsed staleness fixture dataset.
 * @returns List of validation issues; empty when all references are intact.
 */
export function validateStalenessFixtureSet(fixtureSet: StalenessFixtureSet): FixtureValidationIssue[] {
  const issues: FixtureValidationIssue[] = []
  const caseIds = new Set<string>()

  for (let cIdx = 0; cIdx < fixtureSet.cases.length; cIdx += 1) {
    const item = fixtureSet.cases[cIdx]!
    const casePath = `cases[${cIdx}](${item.id})`
    if (caseIds.has(item.id)) {
      issues.push({ path: casePath, message: `Duplicate staleness case id "${item.id}".` })
    }
    caseIds.add(item.id)

    issues.push(...validateMethodDefinition(item.method, `${casePath}.method`))
    const { issues: epIssues, episodeSet } = validateEpisodes(item.episodes, casePath)
    issues.push(...epIssues)
    const index = buildMethodIndex(item.method)

    for (let pIdx = 0; pIdx < item.phases.length; pIdx += 1) {
      const phase = item.phases[pIdx]!
      const phasePath = `${casePath}.phases[${pIdx}](${phase.id})`
      const docById = new Map(phase.documents.map(doc => [doc.documentId, doc]))
      const checkpointById = new Map<string, FixtureCheckpointSnapshot>()
      const checkpointByPosSeq = new Map<string, FixtureCheckpointSnapshot>()
      const latestCheckpointByPos = new Map<string, FixtureCheckpointSnapshot>()

      const expectedMissingDocs = new Set<string>()
      const expectedMissingSources = new Set<string>()
      for (const target of phase.expectedTargets) {
        for (const vp of target.versionPaths) {
          for (const hop of vp) {
            if (hop.reason === 'missing_document') {
              expectedMissingDocs.add(hop.documentId)
              if (hop.position) {
                expectedMissingSources.add(`${positionKey(hop.position)}::${hop.documentId}`)
              }
            }
          }
        }
      }

      for (let dIdx = 0; dIdx < phase.documents.length; dIdx += 1) {
        const doc = phase.documents[dIdx]!
        if (!Number.isInteger(doc.currentVersion) || doc.currentVersion < 1) {
          issues.push({
            path: `${phasePath}.documents[${dIdx}](${doc.documentId})`,
            message: `Document currentVersion must be >= 1, got ${doc.currentVersion}.`,
          })
        }
      }

      for (let kIdx = 0; kIdx < phase.checkpoints.length; kIdx += 1) {
        const cp = phase.checkpoints[kIdx]!
        const cpPath = `${phasePath}.checkpoints[${kIdx}](${cp.id})`
        if (checkpointById.has(cp.id)) {
          issues.push({ path: cpPath, message: `Duplicate checkpoint id "${cp.id}".` })
        }
        checkpointById.set(cp.id, cp)

        issues.push(...validatePosition(cp.position, index, episodeSet, `${cpPath}.position`))
        if (!Number.isInteger(cp.seq) || cp.seq < 1) {
          issues.push({ path: `${cpPath}.seq`, message: `Checkpoint seq must be >= 1, got ${cp.seq}.` })
        }
        if (!Number.isInteger(cp.version) || cp.version < 1) {
          issues.push({ path: `${cpPath}.version`, message: `Checkpoint version must be >= 1, got ${cp.version}.` })
        }
        const posKey = positionKey(cp.position)
        const posSeqKey = positionSeqKey(cp.position, cp.seq)
        if (checkpointByPosSeq.has(posSeqKey)) {
          issues.push({ path: cpPath, message: `Duplicate (position, seq) tuple "${posSeqKey}".` })
        }
        checkpointByPosSeq.set(posSeqKey, cp)

        const prevLatest = latestCheckpointByPos.get(posKey)
        if (!prevLatest || cp.seq > prevLatest.seq) {
          latestCheckpointByPos.set(posKey, cp)
        }

        if (!docById.has(cp.documentId)) {
          issues.push({
            path: `${cpPath}.documentId`,
            message: `Checkpoint references unknown document "${cp.documentId}".`,
          })
        }
        for (let iIdx = 0; iIdx < cp.inputs.length; iIdx += 1) {
          const inp = cp.inputs[iIdx]!
          if (inp.sourcePosition) {
            issues.push(
              ...validatePosition(inp.sourcePosition, index, episodeSet, `${cpPath}.inputs[${iIdx}].sourcePosition`),
            )
          }
          if (!Number.isInteger(inp.version) || inp.version < 1) {
            issues.push({
              path: `${cpPath}.inputs[${iIdx}].version`,
              message: `Input version must be >= 1, got ${inp.version}.`,
            })
          }
        }
      }

      for (let kIdx = 0; kIdx < phase.checkpoints.length; kIdx += 1) {
        const cp = phase.checkpoints[kIdx]!
        const cpPath = `${phasePath}.checkpoints[${kIdx}](${cp.id})`
        if (cp.parentId !== null) {
          const parent = checkpointById.get(cp.parentId)
          if (!parent) {
            issues.push({
              path: `${cpPath}.parentId`,
              message: `Checkpoint parentId "${cp.parentId}" does not exist in phase.`,
            })
          } else {
            if (!positionsEqual(parent.position, cp.position)) {
              issues.push({
                path: `${cpPath}.parentId`,
                message: `Checkpoint parentId "${cp.parentId}" is at a different position (${positionKey(parent.position)} vs ${positionKey(cp.position)}).`,
              })
            }
            if (parent.seq >= cp.seq) {
              issues.push({
                path: `${cpPath}.parentId`,
                message: `Checkpoint parentId "${cp.parentId}" (seq=${parent.seq}) must precede seq=${cp.seq}.`,
              })
            }
          }
        }

        for (let iIdx = 0; iIdx < cp.inputs.length; iIdx += 1) {
          const inp = cp.inputs[iIdx]!
          const inpPath = `${cpPath}.inputs[${iIdx}]`
          const allowMissingDoc = expectedMissingDocs.has(inp.documentId)
          if (!docById.has(inp.documentId) && !allowMissingDoc) {
            issues.push({
              path: `${inpPath}.documentId`,
              message: `Checkpoint input references unknown document "${inp.documentId}".`,
            })
          }

          if (inp.sourcePosition !== null) {
            if (inp.sourceSeq === undefined || !Number.isInteger(inp.sourceSeq) || inp.sourceSeq < 1) {
              issues.push({
                path: `${inpPath}.sourceSeq`,
                message: `Checkpoint input with sourcePosition must declare integer sourceSeq >= 1, got ${String(inp.sourceSeq)}.`,
              })
            } else {
              const sourceKey = positionSeqKey(inp.sourcePosition, inp.sourceSeq)
              const sourceCp = checkpointByPosSeq.get(sourceKey)
              const allowMissingSource = expectedMissingSources.has(
                `${positionKey(inp.sourcePosition)}::${inp.documentId}`,
              )
              if (!sourceCp) {
                if (!allowMissingSource) {
                  issues.push({
                    path: inpPath,
                    message: `Checkpoint input references missing source checkpoint "${sourceKey}".`,
                  })
                }
              } else if (sourceCp.documentId !== inp.documentId || sourceCp.version !== inp.version) {
                issues.push({
                  path: inpPath,
                  message: `Checkpoint input ${inp.documentId}@v${inp.version} does not match source checkpoint "${sourceCp.id}" (${sourceCp.documentId}@v${sourceCp.version}).`,
                })
              }
            }
          } else if (inp.sourceSeq !== undefined) {
            issues.push({
              path: `${inpPath}.sourceSeq`,
              message: `Source-less input "${inp.documentId}" must not declare sourceSeq.`,
            })
          }
        }
      }

      for (let tIdx = 0; tIdx < phase.expectedTargets.length; tIdx += 1) {
        const target = phase.expectedTargets[tIdx]!
        const targetPath = `${phasePath}.expectedTargets[${tIdx}]`
        issues.push(...validatePosition(target.position, index, episodeSet, `${targetPath}.position`))
        const targetDoc = docById.get(target.documentId)
        if (!targetDoc) {
          issues.push({
            path: `${targetPath}.documentId`,
            message: `Expected target references unknown document "${target.documentId}".`,
          })
        } else {
          const expectedCurrentDocVersion = targetDoc.deleted ? null : targetDoc.currentVersion
          if (target.currentDocVersion !== expectedCurrentDocVersion) {
            issues.push({
              path: `${targetPath}.currentDocVersion`,
              message: `Expected target currentDocVersion=${String(target.currentDocVersion)} does not match document "${target.documentId}" currentVersion=${String(expectedCurrentDocVersion)}.`,
            })
          }
        }

        const latestCp = latestCheckpointByPos.get(positionKey(target.position))
        if (!latestCp) {
          issues.push({
            path: `${targetPath}.position`,
            message: `Expected target has no adopted checkpoint at "${positionKey(target.position)}".`,
          })
        } else {
          if (latestCp.documentId !== target.documentId || latestCp.version !== target.adoptedVersion) {
            issues.push({
              path: targetPath,
              message: `Expected target ${target.documentId}@v${target.adoptedVersion} does not match latest checkpoint "${latestCp.id}" (${latestCp.documentId}@v${latestCp.version}).`,
            })
          }
          if (target.directBasisDocumentIds !== undefined) {
            const actualBasis = new Set(latestCp.inputs.map(inp => inp.documentId))
            const expectedBasis = new Set(target.directBasisDocumentIds)
            const hasDuplicates = expectedBasis.size !== target.directBasisDocumentIds.length
            const matchesSet = actualBasis.size === expectedBasis.size
              && [...expectedBasis].every(docId => actualBasis.has(docId))
            if (hasDuplicates || !matchesSet) {
              issues.push({
                path: `${targetPath}.directBasisDocumentIds`,
                message: `Expected directBasisDocumentIds [${target.directBasisDocumentIds.join(', ')}] does not match checkpoint "${latestCp.id}" inputs [${[...actualBasis].join(', ')}].`,
              })
            }
          }
        }

        if (target.earliestRedoPosition) {
          issues.push(
            ...validatePosition(target.earliestRedoPosition, index, episodeSet, `${targetPath}.earliestRedoPosition`),
          )
        }
        if (target.stale && target.handoffAllowed) {
          issues.push({
            path: targetPath,
            message: 'A stale target must not allow handoff.',
          })
        }
        if (!target.stale && !target.handoffAllowed && !target.blockedReason) {
          issues.push({
            path: targetPath,
            message: 'A blocked non-stale target must specify blockedReason.',
          })
        }
        for (let vpIdx = 0; vpIdx < target.versionPaths.length; vpIdx += 1) {
          const vp = target.versionPaths[vpIdx]!
          if (vp.length === 0) {
            issues.push({ path: `${targetPath}.versionPaths[${vpIdx}]`, message: 'Version path must not be empty.' })
            continue
          }
          let currentCp: FixtureCheckpointSnapshot | undefined = latestCp
          for (let hIdx = 0; hIdx < vp.length; hIdx += 1) {
            const hop = vp[hIdx]!
            const hopPath = `${targetPath}.versionPaths[${vpIdx}][${hIdx}]`
            if (hop.position) {
              issues.push(
                ...validatePosition(
                  hop.position,
                  index,
                  episodeSet,
                  `${hopPath}.position`,
                ),
              )
            }
            const hopDoc = docById.get(hop.documentId)
            const liveDocVersion = hopDoc && !hopDoc.deleted ? hopDoc.currentVersion : null
            if (hop.reason === 'missing_document') {
              if (liveDocVersion !== null) {
                issues.push({
                  path: hopPath,
                  message: `Version hop with reason "missing_document" references existing document "${hop.documentId}"@v${liveDocVersion}.`,
                })
              }
              if (hop.currentVersion !== null) {
                issues.push({
                  path: `${hopPath}.currentVersion`,
                  message: `Version hop with reason "missing_document" must use currentVersion: null, got ${String(hop.currentVersion)}.`,
                })
              }
            } else {
              if (liveDocVersion === null) {
                issues.push({
                  path: `${hopPath}.documentId`,
                  message: `Version hop references unknown or deleted document "${hop.documentId}".`,
                })
              } else if (hop.currentVersion !== liveDocVersion) {
                issues.push({
                  path: `${hopPath}.currentVersion`,
                  message: `Version hop currentVersion=${String(hop.currentVersion)} does not match document "${hop.documentId}" currentVersion=${liveDocVersion}.`,
                })
              }
            }

            if (hop.reason === 'version_changed' || hop.reason === 'unconfirmed_draft') {
              if (hop.currentVersion === null || hop.currentVersion === hop.expectedVersion) {
                issues.push({
                  path: hopPath,
                  message: `Version hop "${hop.documentId}" with reason "${hop.reason}" must have differing expectedVersion (${hop.expectedVersion}) and currentVersion (${String(hop.currentVersion)}).`,
                })
              }
            } else if (hop.reason === 'upstream_stale' || hop.reason === 'cycle_detected') {
              if (hop.currentVersion !== hop.expectedVersion) {
                issues.push({
                  path: hopPath,
                  message: `Version hop "${hop.documentId}" with reason "${hop.reason}" expects currentVersion (${String(hop.currentVersion)}) to equal expectedVersion (${hop.expectedVersion}).`,
                })
              }
            }

            if (hop.reason === 'upstream_stale' && hIdx === vp.length - 1) {
              issues.push({
                path: hopPath,
                message: 'Version hop with reason "upstream_stale" must not terminate a version path.',
              })
            }

            if (!currentCp) {
              continue
            }

            if (hIdx === 0 && hop.reason === 'unconfirmed_draft') {
              if (
                !positionsEqual(hop.position, currentCp.position)
                || hop.documentId !== currentCp.documentId
                || hop.expectedVersion !== currentCp.version
              ) {
                issues.push({
                  path: hopPath,
                  message: `Unconfirmed draft hop does not match target checkpoint "${currentCp.id}" (${currentCp.documentId}@v${currentCp.version}).`,
                })
              }
              currentCp = undefined
              continue
            }

            const matchedInput = currentCp.inputs.find(
              inp => inp.documentId === hop.documentId && positionsEqual(inp.sourcePosition, hop.position),
            )
            if (!matchedInput) {
              issues.push({
                path: hopPath,
                message: `Version hop "${hop.documentId}" does not match any input of checkpoint "${currentCp.id}".`,
              })
              currentCp = undefined
              continue
            }
            if (hop.expectedVersion !== matchedInput.version) {
              issues.push({
                path: `${hopPath}.expectedVersion`,
                message: `Version hop "${hop.documentId}" expectedVersion=${hop.expectedVersion} does not match checkpoint "${currentCp.id}" input version=${matchedInput.version}.`,
              })
            }

            if (hIdx < vp.length - 1) {
              if (matchedInput.sourcePosition === null || matchedInput.sourceSeq === undefined) {
                issues.push({
                  path: hopPath,
                  message: `Non-terminal version hop "${hop.documentId}" cannot traverse source-less input of checkpoint "${currentCp.id}".`,
                })
                currentCp = undefined
              } else {
                const nextKey = positionSeqKey(matchedInput.sourcePosition, matchedInput.sourceSeq)
                const nextCp = checkpointByPosSeq.get(nextKey)
                if (!nextCp) {
                  issues.push({
                    path: hopPath,
                    message: `Non-terminal version hop "${hop.documentId}" cannot resolve source checkpoint "${nextKey}".`,
                  })
                }
                currentCp = nextCp
              }
            }
          }
        }
      }

      for (let hIdx = 0; hIdx < (phase.preservedHistoryChecks ?? []).length; hIdx += 1) {
        const check = phase.preservedHistoryChecks![hIdx]!
        const checkPath = `${phasePath}.preservedHistoryChecks[${hIdx}]`
        const cp = checkpointById.get(check.checkpointId)
        if (!cp) {
          issues.push({ path: checkPath, message: `Preserved history check references unknown checkpoint "${check.checkpointId}".` })
          continue
        }
        if (cp.documentId !== check.documentId || cp.version !== check.version) {
          issues.push({
            path: checkPath,
            message: `Checkpoint "${check.checkpointId}" has ${cp.documentId}@v${cp.version}, expected ${check.documentId}@v${check.version}.`,
          })
        }
        const actualInputs = new Map(cp.inputs.map(inp => [inp.documentId, inp.version]))
        for (const [docId, expectedVer] of Object.entries(check.expectedInputVersions)) {
          if (actualInputs.get(docId) !== expectedVer) {
            issues.push({
              path: checkPath,
              message: `Checkpoint "${check.checkpointId}" input "${docId}" expected v${expectedVer}, got ${String(actualInputs.get(docId))}.`,
            })
          }
        }
      }
    }
  }

  return issues
}
