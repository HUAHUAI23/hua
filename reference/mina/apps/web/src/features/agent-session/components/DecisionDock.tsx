import type { AgentGate } from '@mina/contracts/modules/agent-kernel'
import { useMessages } from '../../../app/i18n-provider'
import { GateCard } from './TranscriptCards'

/** Open decisions stay docked above the composer inside the conversation pane,
 * keeping one set of controls in view without blocking the conversation or workspace. */
export function DecisionDock({ gates, onAttachImage }: { gates: AgentGate[]; onAttachImage: () => void }) {
  const m = useMessages()
  if (!gates.length) return null
  return <section aria-label={m.agent_gates_waiting({ count: gates.length })} className="grid max-h-[45vh] gap-2 overflow-y-auto">
    {gates.map(gate => <GateCard key={gate.id} gateId={gate.id} placement="dock" onAttachImage={onAttachImage} />)}
  </section>
}
