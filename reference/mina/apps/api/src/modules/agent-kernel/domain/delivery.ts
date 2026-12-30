import type { AgentArtifactRef, AgentDeliveryCheck } from '@mina/contracts/modules/agent-kernel'
import type { MinaDbTransaction } from '../../../db/client'
import type { SessionRecord } from '../agent-kernel.repository'
import type { CapabilityPack, SessionRef } from '../public/capability'

/** Interpret a declaration once, with one workspace observation per pack. */
export async function inspectDelivery(packs: readonly CapabilityPack[], current: SessionRecord, session: SessionRef,
  written: Array<string | AgentArtifactRef>, checkedAt: string) {
  const checks: AgentDeliveryCheck[] = []
  const validators: Array<(tx: MinaDbTransaction) => Promise<boolean>> = []
  const invalid: string[] = []
  const observed = await Promise.all(packs.map(async pack => {
    const reference = current.workspaces[pack.key]?.ref
    const facts = written.length ? await pack.facts?.read(reference, { session }).catch(() => null) : undefined
    return { pack, reference, facts }
  }))
  const resolve = async (input: string | AgentArtifactRef): Promise<AgentArtifactRef | undefined> => {
    if (typeof input !== 'string') return input
    if (input.includes(':')) {
      const [pack, kind, ...suffix] = input.split(':')
      return pack && kind && !suffix.length ? { pack, kind } : undefined
    }
    if (input.length > 200) return undefined
    const named: AgentArtifactRef[] = []
    for (const { pack, reference, facts } of observed) {
      const kind = await pack.artifactKind?.(reference, session, input)
      if (kind) named.push({ pack: pack.key, kind, id: input })
      else if (facts?.artifacts.some(a => a.kind === input && a.exists)) named.push({ pack: pack.key, kind: input })
    }
    return named.length === 1 ? named[0] : undefined
  }
  for (const input of written) {
    let declared: AgentArtifactRef | undefined
    try { declared = await resolve(input) } catch {
      invalid.push('The workspace could not be read. Retry after refreshing.')
      continue
    }
    const owner = observed.find(o => o.pack.key === declared?.pack)
    if (!declared || !owner || !owner.pack.artifacts.some(a => a.kind === declared?.kind) ||
      declared.id === '' || declared.hash === '') {
      invalid.push(typeof input === 'string' ? input : `${input.pack}:${input.kind}`)
      continue
    }
    const { pack, facts, reference } = owner
    const artifactRef = `${declared.pack}:${declared.kind}`
    const check = (state: AgentDeliveryCheck['state'], basis: string, actual?: AgentArtifactRef) =>
      checks.push({ declared: declared!, state, checkedAt, basis: basis.slice(0, 600), ...(actual ? { actual } : {}) })
    try {
      if (facts === null) { check('unavailable', 'Workspace read failed. Retry after refreshing.'); continue }
      if (!facts?.artifacts.some(a => a.kind === declared?.kind && a.exists) ||
        declared.id && await pack.artifactKind?.(reference, session, declared.id) !== declared.kind) {
        check('missing', 'No matching artifact in this workspace.')
        continue
      }
      const proof = await pack.verifyCompletion?.(reference, session, { goal: current.workGoal ?? '', artifactRef, declared })
      const actual = proof?.actual
      if (proof && !proof.valid) {
        check(proof.state ?? 'stale', proof.reason ?? 'The artifact is not current.', actual)
      } else if ((declared.version !== undefined && actual?.version !== declared.version) ||
        (declared.hash !== undefined && actual?.hash !== declared.hash)) {
        check('stale', 'The specified version or digest cannot be matched to the current artifact.', actual)
      } else if (actual && proof?.validate && actual.pack === declared.pack && actual.kind === declared.kind) {
        check('current', proof.reason ?? 'Current workspace version checked at delivery.', actual)
        validators.push(proof.validate)
      } else {
        check('unsupported', proof?.reason ?? 'Found in the workspace. Current version could not be verified.', actual)
      }
    } catch {
      check('unavailable', 'The verifier could not read the result. Retry after refreshing.')
    }
  }
  const available = observed.flatMap(({ pack, facts }) => facts?.artifacts.filter(a => a.exists).map(a => `${pack.key}:${a.kind}`) ?? [])
  const errors = checks.filter(c => !['current', 'unsupported'].includes(c.state)).map(c => `${c.declared.pack}:${c.declared.kind} (${c.basis})`)
  const rejected = [...invalid, ...errors]
  return {
    checks, verified: checks.length > 0 && checks.every(c => c.state === 'current') && !rejected.length,
    artifactRefs: [...new Set(checks.map(c => `${c.declared.pack}:${c.declared.kind}`))],
    ...(rejected.length ? { reason: `Cannot deliver: ${rejected.join(', ')}. Use exact pack:kind, a unique id or a structured version. No suffixes. Artifacts, the ones that exist now: ${available.join(', ') || 'none'}.` } : {}),
    validate: async (tx: MinaDbTransaction) => {
      for (const validate of validators) if (!await validate(tx)) return false
      return true
    },
  }
}
