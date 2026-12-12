import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { CanvasSection } from '@mina/contracts/modules/canvas'
import type { ChatAttachmentPolicy } from './chat-attachments'

/**
 * What the conversation panel is embedded in. The three surfaces differ
 * only in presentation and input constraints — every one of them sends
 * an ordinary chat message through the same chain runtime.
 */
export interface AgentChatSurface {
  kind: 'canvas' | 'stage' | 'section' | 'node'
  /** section: the only chain this panel runs; no picker is shown. */
  chainKey?: ChainKey
  /** Operations started in this surface remain visible even when they use another chain. */
  transcriptChainKeys?: readonly ChainKey[]
  attachments: ChatAttachmentPolicy
  /** Canvas nodes each message from this surface refers to (the canvas assistant's selection). */
  canvasNodeIds?: readonly string[]
  showChainPicker: boolean
  showThreadHistory: boolean
}

export const canvasSurface = (): AgentChatSurface => ({
  attachments: 'any', kind: 'canvas', showChainPicker: true, showThreadHistory: true,
})

/**
 * A workbench stage. Given a chain, its transcript is scoped to that
 * chain's own turns: an episode thread carries every stage of the
 * pipeline, and a stage that shows all of them buries its own work.
 */
export const stageSurface = (chainKey?: ChainKey): AgentChatSurface => ({
  attachments: 'any',
  ...(chainKey ? { chainKey } : {}),
  kind: 'stage',
  showChainPicker: false,
  showThreadHistory: false,
})

/**
 * A section panel runs one chain and projects its plans onto the canvas
 * section it belongs to. Where a plan lands is derived from the plan's
 * own chain and episode, so the panel carries no node id.
 */
export const sectionSurface = (kind: CanvasSection['kind'], chainOverride?: ChainKey): AgentChatSurface =>
  kind === 'episode_assets'
    ? {
        attachments: 'images',
        chainKey: chainOverride ?? 'assets.extract',
        kind: 'section',
        // Messages are routed per request, so curation turns belong to the same conversation.
        transcriptChainKeys: ['assets.extract', 'assets.curation'],
        showChainPicker: false,
        showThreadHistory: false,
      }
    : {
        attachments: 'images',
        chainKey: 'production.storyboard_to_video',
        transcriptChainKeys: ['production.storyboard_to_video', 'writing.storyboard'],
        kind: 'section',
        showChainPicker: false,
        showThreadHistory: false,
      }
