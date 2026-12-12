import type {
  BlockedReference,
  CompileAdjustment,
  CompileAdjustmentCode,
  CompileIssue,
  CompileReport,
} from '@mina/contracts/modules/agent/plan-graph'

type PrimitiveParam = string | number | boolean

export const createCompileReport = (): CompileReport => ({
  adjustments: [],
  blockedRefs: [],
  issues: [],
})

export const addAdjustment = (
  report: CompileReport,
  code: CompileAdjustmentCode,
  params: Record<string, PrimitiveParam> = {},
): void => {
  report.adjustments.push({ code, params } satisfies CompileAdjustment)
}

export const addIssue = (
  report: CompileReport,
  issue: CompileIssue,
): void => {
  report.issues.push(issue)
}

export const addBlockedRef = (
  report: CompileReport,
  blockedRef: BlockedReference,
): void => {
  // A shot's keyframe and its video can both need the same missing image; report it once.
  if (report.blockedRefs.some(existing => existing.refKey === blockedRef.refKey && existing.label === blockedRef.label
    && existing.expectedKind === blockedRef.expectedKind)) return
  report.blockedRefs.push(blockedRef)
}
