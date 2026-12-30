import { editingFactsText } from '@mina/contracts/modules/production/editing-facts'
import { dependencyLines, type AgentTool, type CapabilityPack } from '../../agent-kernel/public/capability'

/** A separate editor tool surface over the same episode, review ledger and delivery receipts. */
export function createEditingPack(studio: CapabilityPack, editing: AgentTool[], room: AgentTool[]): CapabilityPack {
  const tools = [
    ...studio.tools.filter(tool => ['read_workspace', 'read_document', 'render_final_cut'].includes(tool.name)),
    ...editing,
    ...room.filter(tool => !['handoff_editroom', 'ask_pickup_question', 'return_pickup'].includes(tool.name)),
  ].map(tool => {
    if (tool.name !== 'write_edit' && tool.name !== 'render_final_cut') return tool
    // An editor can cut uploaded media and earlier takes even while a pickup is rendering.
    return {
      ...tool,
      ...(tool.name === 'render_final_cut' ? {
        description: (locale: Parameters<AgentTool['description']>[0]) => locale === 'zh-Hans'
          ? '导出当前已定稿的剪辑版本，包括独立音轨。' : 'Export the current finalized timeline including its audio mix.',
      } : {}),
      requires: tool.requires.filter(k => k !== 'shots'),
      reviewInputs: (tool.reviewInputs ?? []).filter(k => k !== 'shots'),
    }
  })
  return {
    ...studio, name: 'editing', tools,
    domainNote: (locale, _settings, offered) => [
      editingFactsText(locale),
      'Read the room for current takes and requirements. Import chat media with import_attachment using its original handle. Measure sound with measure_audio. For native audio analysis use watch with take=audio mediaObjectId and rangeMs up to 120 seconds per call. A waveform-only result cannot establish what was heard. Pickups are for new or revised video shots only. Never request a pickup for an upload, audio, or export problem. Finalize the current timeline before exporting.',
      ...dependencyLines(tools.filter(tool => !offered || offered.has(tool.name))),
    ].join('\n'),
  }
}
