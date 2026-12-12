import type { CapabilityPack } from '../agent-kernel/public/capability'
import { createProductionPack } from './production/pack'
import type { ProductionPorts } from './production/ports'

/**
 * Capability packs (docs/design/agent-plaza/08): what the platform can do for an agent, grouped
 * by domain. A pack depends on the kernel's tool contract and on ports of its own, never on a
 * production module and never on an agent.
 */
export const createCapabilityPacks = (ports: { production: ProductionPorts }): CapabilityPack[] => [createProductionPack(ports.production)]

export type { ProductionPorts } from './production/ports'
