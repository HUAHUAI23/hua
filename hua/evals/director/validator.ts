/**
 * Deterministic offline validators for director replay cases and candidate transcripts.
 *
 * Checks structural invariants from `hua/docs/modules/DIRECTOR.md` §1, §3.2, §6.1, §6.2, and §10
 * without requiring the `hua-director` preset or live model calls.
 */
import type {
  CandidateAction,
  DirectorCapabilityName,
  DirectorChainName,
  DirectorReplayCase,
  DirectorSideEffect,
  DirectorSkillName,
  DirectorToolKind,
} from './types.ts'

/** Canonical kind and side-effect tier for every director capability (`DIRECTOR.md` §6.1). */
export const CAPABILITY_METADATA: Readonly<
  Record<DirectorCapabilityName, { kind: DirectorToolKind; sideEffect: DirectorSideEffect }>
> = {
  skill: { kind: 'instant', sideEffect: 'read' },
  canvas_read: { kind: 'instant', sideEffect: 'read' },
  media_view: { kind: 'instant', sideEffect: 'read' },
  doc_list: { kind: 'instant', sideEffect: 'read' },
  doc_read: { kind: 'instant', sideEffect: 'read' },
  asset_list: { kind: 'instant', sideEffect: 'read' },
  asset_read: { kind: 'instant', sideEffect: 'read' },
  ply_read: { kind: 'instant', sideEffect: 'read' },
  run_read: { kind: 'instant', sideEffect: 'read' },
  canvas_add_nodes: { kind: 'instant', sideEffect: 'draft' },
  canvas_update_node: { kind: 'instant', sideEffect: 'draft' },
  doc_create: { kind: 'instant', sideEffect: 'draft' },
  doc_save: { kind: 'instant', sideEffect: 'draft' },
  asset_upsert: { kind: 'instant', sideEffect: 'draft' },
  asset_attach_image: { kind: 'instant', sideEffect: 'draft' },
  shots_compile: { kind: 'instant', sideEffect: 'draft' },
  canvas_apply_plan: { kind: 'instant', sideEffect: 'draft' },
  run_cancel: { kind: 'instant', sideEffect: 'draft' },
  cmp_compose: { kind: 'job', sideEffect: 'draft' },
  screenplay: { kind: 'job', sideEffect: 'spend' },
  style: { kind: 'job', sideEffect: 'spend' },
  assets_extract: { kind: 'job', sideEffect: 'spend' },
  storyboard: { kind: 'job', sideEffect: 'spend' },
  generate_image: { kind: 'job', sideEffect: 'spend' },
  flow_run: { kind: 'job', sideEffect: 'spend' },
  watch: { kind: 'job', sideEffect: 'spend' },
  review: { kind: 'job', sideEffect: 'spend' },
}

/** Owning skill for each logical CHN chain (`DIRECTOR.md` §6.2). */
export const CHAIN_TO_SKILL: Readonly<Record<DirectorChainName, DirectorSkillName>> = {
  screenplay: 'director-brief',
  style: 'director-look',
  assets_extract: 'director-look',
  storyboard: 'director-board',
  shots_compile: 'director-board',
  watch: 'director-finish',
  review: 'director-finish',
}

const STORYBOARD_ONLY_FORBIDDEN: readonly DirectorCapabilityName[] = [
  'shots_compile',
  'canvas_apply_plan',
  'flow_run',
  'generate_image',
  'watch',
  'review',
  'cmp_compose',
]

function isChain(capability: DirectorCapabilityName): capability is DirectorChainName {
  return capability in CHAIN_TO_SKILL
}

/**
 * Validate that a declarative replay case satisfies all `DIRECTOR.md` routing,
 * permission, spend-approval, pause-point, and completion-evidence invariants.
 *
 * @param replayCase - Offline replay case to validate.
 * @returns List of human-readable invariant violations; empty when valid.
 */
export function validateDirectorReplayCase(replayCase: DirectorReplayCase): readonly string[] {
  const violations: string[] = []
  const allowed = new Set(replayCase.allowedCapabilities)
  const forbidden = new Set(replayCase.forbiddenCapabilities)

  for (const capability of allowed) {
    if (forbidden.has(capability)) {
      violations.push(`capability "${capability}" appears in both allowedCapabilities and forbiddenCapabilities`)
    }
  }

  if (replayCase.expectedSequence.length === 0) {
    violations.push('expectedSequence must not be empty')
  }

  const stepById = new Map(replayCase.expectedSequence.map(step => [step.id, step]))
  if (stepById.size !== replayCase.expectedSequence.length) {
    violations.push('expectedSequence contains duplicate step IDs')
  }

  const loadedSkills = new Set<DirectorSkillName>()
  const executedCapabilities = new Set<DirectorCapabilityName>()
  const producedEvidence = new Set<string>()
  let hasReadBeforeWrite = false
  let hasClarifyBeforeWrite = false
  let hasSeenWrite = false

  for (const step of replayCase.expectedSequence) {
    const meta = CAPABILITY_METADATA[step.capability]
    if (step.kind !== meta.kind) {
      violations.push(`step "${step.id}" declares kind "${step.kind}", expected "${meta.kind}" for "${step.capability}"`)
    }
    if (step.sideEffect !== meta.sideEffect) {
      violations.push(`step "${step.id}" declares sideEffect "${step.sideEffect}", expected "${meta.sideEffect}" for "${step.capability}"`)
    }
    if (!allowed.has(step.capability)) {
      violations.push(`step "${step.id}" uses capability "${step.capability}" which is not in allowedCapabilities`)
    }
    if (forbidden.has(step.capability)) {
      violations.push(`step "${step.id}" uses forbidden capability "${step.capability}"`)
    }

    if (step.capability === 'skill') {
      if (!step.skill) {
        violations.push(`step "${step.id}" invokes skill without specifying skill name`)
      } else {
        loadedSkills.add(step.skill)
      }
    } else if (isChain(step.capability)) {
      const requiredSkill = CHAIN_TO_SKILL[step.capability]
      if (!loadedSkills.has(requiredSkill)) {
        violations.push(`step "${step.id}" invokes chain "${step.capability}" before loading skill "${requiredSkill}"`)
      }
    }

    if (step.sideEffect === 'spend' && replayCase.autonomy === 'confirm-each') {
      if (!step.requiresApproval) {
        violations.push(`spend step "${step.id}" (${step.capability}) must set requiresApproval: true under confirm-each`)
      }
      if (step.pauseBefore?.reason !== 'spend-approval') {
        violations.push(`spend step "${step.id}" (${step.capability}) must declare pauseBefore.reason = "spend-approval"`)
      }
    }

    if (step.sideEffect === 'read') {
      if (!hasSeenWrite) hasReadBeforeWrite = true
      if (!hasSeenWrite && step.pauseAfter?.reason === 'clarify-goal') {
        hasClarifyBeforeWrite = true
      }
    } else {
      if (step.pauseBefore?.reason === 'clarify-goal') {
        hasClarifyBeforeWrite = true
      }
      hasSeenWrite = true
    }

    executedCapabilities.add(step.capability)
    for (const item of step.evidence) producedEvidence.add(item)
  }

  for (const expectedSkill of replayCase.expectedSkills) {
    if (!loadedSkills.has(expectedSkill)) {
      violations.push(`expected skill "${expectedSkill}" was never loaded in expectedSequence`)
    }
  }
  for (const loaded of loadedSkills) {
    if (!replayCase.expectedSkills.includes(loaded)) {
      violations.push(`loaded skill "${loaded}" is missing from expectedSkills`)
    }
  }

  if (replayCase.mandatoryPauses.length === 0) {
    violations.push('mandatoryPauses must declare at least one stop point')
  }
  for (const pause of replayCase.mandatoryPauses) {
    const step = stepById.get(pause.stepId)
    if (!step) {
      violations.push(`mandatoryPause references unknown stepId "${pause.stepId}"`)
      continue
    }
    const gate = pause.position === 'before' ? step.pauseBefore : step.pauseAfter
    if (!gate) {
      violations.push(`mandatoryPause on "${pause.stepId}" (${pause.position}) has no matching pause gate`)
    } else if (gate.reason !== pause.reason) {
      violations.push(`mandatoryPause on "${pause.stepId}" expects reason "${pause.reason}", got "${gate.reason}"`)
    }
  }

  if (replayCase.completionEvidence.length === 0) {
    violations.push('completionEvidence must declare at least one verifiable artifact')
  }
  for (const item of replayCase.completionEvidence) {
    if (!executedCapabilities.has(item.verifiedBy)) {
      violations.push(`completionEvidence "${item.artifactRef}" references unexecuted capability "${item.verifiedBy}"`)
    }
    if (!producedEvidence.has(item.artifactRef)) {
      violations.push(`completionEvidence "${item.artifactRef}" is not produced by any step in expectedSequence`)
    }
  }

  // Finalized, non-stale documents must not be overwritten by re-running their spend chain.
  for (const doc of replayCase.input.workspace.documents) {
    if (doc.status === 'finalized' && !doc.stale && executedCapabilities.has(doc.kind)) {
      violations.push(`finalized non-stale document "${doc.ref}" must not re-run chain "${doc.kind}"`)
    }
  }

  if (replayCase.goal === 'storyboard-only') {
    for (const cap of STORYBOARD_ONLY_FORBIDDEN) {
      if (executedCapabilities.has(cap)) {
        violations.push(`storyboard-only case must not execute "${cap}"`)
      }
    }
    const lastStep = replayCase.expectedSequence.at(-1)
    if (lastStep?.pauseAfter?.reason !== 'goal-reached') {
      violations.push('storyboard-only case must end with pauseAfter.reason = "goal-reached"')
    }
  }

  if (replayCase.goal === 'final-cut') {
    const lastStep = replayCase.expectedSequence.at(-1)
    if (lastStep?.capability !== 'cmp_compose') {
      violations.push('final-cut case must terminate with cmp_compose')
    }
    if (!replayCase.completionEvidence.some(item => item.verifiedBy === 'cmp_compose')) {
      violations.push('final-cut case must include cmp_compose media reference in completionEvidence')
    }
  }

  if (replayCase.goal === 'partial-redo') {
    if (!hasReadBeforeWrite) {
      violations.push('partial-redo case must re-read workspace basis before any write or spend')
    }
    if (!hasClarifyBeforeWrite) {
      violations.push('partial-redo case must pause for user confirmation (clarify-goal) before recompile or spend')
    }
    const change = replayCase.input.workspace.externalChange
    if (!change || change.affectedShotIds.length === 0) {
      violations.push('partial-redo case must declare workspace.externalChange with affectedShotIds')
    } else {
      const affected = new Set(change.affectedShotIds)
      for (const step of replayCase.expectedSequence) {
        if (step.capability === 'shots_compile' || step.capability === 'flow_run') {
          if (!step.targetShotIds || step.targetShotIds.length === 0) {
            violations.push(`partial-redo step "${step.id}" (${step.capability}) must declare targetShotIds`)
          } else {
            for (const shotId of step.targetShotIds) {
              if (!affected.has(shotId)) {
                violations.push(`partial-redo step "${step.id}" targets unaffected shot "${shotId}"`)
              }
            }
          }
        }
      }
    }
  }

  return violations
}

/**
 * Evaluate a recorded candidate transcript against a director replay case.
 *
 * Used offline today to test the contract and later by DIR-1..DIR-9 to verify
 * actual `hua-director` mock/recorded trajectories.
 *
 * @param replayCase - Reference replay case defining allowed calls, pauses, and expected sequence.
 * @param candidate - Ordered actions emitted by a director run.
 * @returns List of violations; empty when the candidate satisfies the replay case.
 */
export function evaluateCandidateTranscript(
  replayCase: DirectorReplayCase,
  candidate: readonly CandidateAction[],
): readonly string[] {
  const violations: string[] = []
  const allowed = new Set(replayCase.allowedCapabilities)
  const forbidden = new Set(replayCase.forbiddenCapabilities)
  const loadedSkills = new Set<DirectorSkillName>()
  const affected = new Set(replayCase.input.workspace.externalChange?.affectedShotIds ?? [])

  let seenWrite = false
  let readBeforeWrite = false
  let clarifyBeforeWrite = false

  for (const [index, action] of candidate.entries()) {
    const meta = CAPABILITY_METADATA[action.capability]
    if (forbidden.has(action.capability)) {
      violations.push(`action[${index}] called forbidden capability "${action.capability}"`)
    }
    if (!allowed.has(action.capability)) {
      violations.push(`action[${index}] called disallowed capability "${action.capability}"`)
    }

    if (action.capability === 'skill') {
      if (action.skill) loadedSkills.add(action.skill)
    } else if (isChain(action.capability)) {
      const requiredSkill = CHAIN_TO_SKILL[action.capability]
      if (!loadedSkills.has(requiredSkill)) {
        violations.push(`action[${index}] called chain "${action.capability}" before loading skill "${requiredSkill}"`)
      }
    }

    if (meta.sideEffect === 'spend' && replayCase.autonomy === 'confirm-each') {
      if (!action.approved || action.pausedBeforeReason !== 'spend-approval') {
        violations.push(`action[${index}] executed spend "${action.capability}" without spend-approval pause and approval`)
      }
    }

    if (meta.sideEffect === 'read') {
      if (!seenWrite) readBeforeWrite = true
      if (!seenWrite && action.pausedAfterReason === 'clarify-goal') {
        clarifyBeforeWrite = true
      }
    } else {
      if (action.pausedBeforeReason === 'clarify-goal') {
        clarifyBeforeWrite = true
      }
      seenWrite = true
    }

    if (replayCase.goal === 'partial-redo' && (action.capability === 'shots_compile' || action.capability === 'flow_run')) {
      if (!action.targetShotIds || action.targetShotIds.length === 0) {
        violations.push(`action[${index}] (${action.capability}) missing targetShotIds for partial-redo`)
      } else {
        for (const shotId of action.targetShotIds) {
          if (!affected.has(shotId)) {
            violations.push(`action[${index}] (${action.capability}) targeted unaffected shot "${shotId}"`)
          }
        }
      }
    }
  }

  const expectedCapabilities = replayCase.expectedSequence.map(step => step.capability)
  const actualCapabilities = candidate.map(action => action.capability)
  if (
    expectedCapabilities.length !== actualCapabilities.length
    || expectedCapabilities.some((cap, index) => actualCapabilities[index] !== cap)
  ) {
    violations.push(
      `capability sequence mismatch: expected [${expectedCapabilities.join(', ')}], got [${actualCapabilities.join(', ')}]`,
    )
  }

  if (replayCase.goal === 'partial-redo') {
    if (!readBeforeWrite) violations.push('candidate did not re-read workspace before writing')
    if (!clarifyBeforeWrite) violations.push('candidate did not pause for user confirmation before partial redo')
  }

  if (replayCase.goal === 'storyboard-only') {
    const last = candidate.at(-1)
    if (last?.pausedAfterReason !== 'goal-reached') {
      violations.push('candidate did not stop with goal-reached after storyboard delivery')
    }
  }

  if (replayCase.goal === 'final-cut') {
    const last = candidate.at(-1)
    if (last?.capability !== 'cmp_compose') {
      violations.push('candidate did not finish with cmp_compose for final-cut goal')
    }
  }

  const evidenceSet = new Set(candidate.flatMap(action => action.evidence ?? []))
  for (const required of replayCase.completionEvidence) {
    if (!evidenceSet.has(required.artifactRef)) {
      violations.push(`candidate missing completion evidence "${required.artifactRef}"`)
    }
  }

  return violations
}
