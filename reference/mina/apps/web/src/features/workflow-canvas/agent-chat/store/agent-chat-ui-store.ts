import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { MediaObject } from '@mina/contracts/modules/media/media-object'
import type { DocumentTarget } from '@mina/contracts/modules/series/story-document'
import type { RunIntent } from '@mina/contracts/modules/chat'
import type { ExtractedDocument } from '@mina/contracts/modules/media/document-text'
import { create } from 'zustand'

export interface AgentChatDraftAttachment {
  error?: string | undefined
  file?: File | undefined
  fileName: string
  id: string
  mediaObject?: MediaObject | undefined
  mimeType: string
  size: number
  extracted?: ExtractedDocument | undefined
  status: 'uploading' | 'parsing' | 'ready' | 'error'
}

/**
 * What the composer is currently writing into. The series workbench
 * sets this per stage so a typed instruction lands exactly where the
 * stage's button would land it — one path, whether the user presses
 * the CTA or writes their own words. The canvas leaves it unset.
 */
export interface AgentChatStageBinding {
  chainKey: ChainKey
  documentTarget?: DocumentTarget | undefined
  runIntent?: RunIntent | undefined
}

export interface AgentStageArtifactRef {
  documentId?: string
  batchId?: string
  fromVersion?: number
  toVersion?: number
  view?: 'changes' | 'history' | 'document'
  hunkId?: string
  messageId: string
  partIndex: number
  proposalId?: string
}

interface AgentChatUiState {
  openShotNode: ((nodeId: string) => void) | undefined
  assetsPanelOpen: boolean
  chainKey: ChainKey
  composerOpen: boolean
  stageBinding: AgentChatStageBinding | undefined
  draftAttachments: AgentChatDraftAttachment[]
  draftText: string
  messageCardOpen: boolean
  /**
   * How a transcript artifact card opens its document. The series
   * workbench installs it; the canvas leaves it unset and renders
   * document parts inline as before.
   */
  openStageArtifact: ((artifact: AgentStageArtifactRef) => void) | undefined
  settingsPanelOpen: boolean
}

interface AgentChatUiActions {
  setOpenShotNode(open: ((nodeId: string) => void) | undefined): void
  addDraftAttachment(attachment: AgentChatDraftAttachment): void
  setChainKey(chainKey: ChainKey): void
  setOpenStageArtifact(open: ((artifact: AgentStageArtifactRef) => void) | undefined): void
  setStageBinding(binding: AgentChatStageBinding | undefined): void
  clearDraft(): void
  closeAll(): void
  closeComposer(): void
  openChat(): void
  removeDraftAttachment(id: string): void
  setAssetsPanelOpen(open: boolean): void
  setDraftText(value: string): void
  setSettingsPanelOpen(open: boolean): void
  updateDraftAttachment(id: string, patch: Partial<AgentChatDraftAttachment>): void
}

type AgentChatUiStore = AgentChatUiState & AgentChatUiActions

export const useAgentChatUiStore = create<AgentChatUiStore>((set) => ({
  openShotNode: undefined,
  setOpenShotNode: openShotNode => set({ openShotNode }),
  assetsPanelOpen: false,
  chainKey: 'conversation.general',
  composerOpen: false,
  settingsPanelOpen: false,
  draftAttachments: [],
  draftText: '',
  messageCardOpen: false,
  openStageArtifact: undefined,
  stageBinding: undefined,
  addDraftAttachment: (attachment) =>
    set((state) => ({
      draftAttachments: [...state.draftAttachments, attachment],
    })),
  clearDraft: () => set({ draftAttachments: [], draftText: '' }),
  closeAll: () => set({ assetsPanelOpen: false, composerOpen: false, messageCardOpen: false }),
  closeComposer: () => set({ composerOpen: false }),
  openChat: () => set({ composerOpen: false, messageCardOpen: true }),
  removeDraftAttachment: (id) =>
    set((state) => ({
      draftAttachments: state.draftAttachments.filter((attachment) => attachment.id !== id),
    })),
  setAssetsPanelOpen: (assetsPanelOpen) => set({ assetsPanelOpen }),
  setChainKey: (chainKey) => set({ chainKey }),
  setOpenStageArtifact: (openStageArtifact) => set({ openStageArtifact }),
  // Adopting a stage also moves the picker onto its chain, so the
  // composer shows the user which chain their message will run.
  setStageBinding: (stageBinding) => set(
    stageBinding ? { chainKey: stageBinding.chainKey, stageBinding } : { stageBinding: undefined },
  ),
  setDraftText: (draftText) => set({ draftText }),
  setSettingsPanelOpen: (settingsPanelOpen) => set({ settingsPanelOpen }),
  updateDraftAttachment: (id, patch) =>
    set((state) => ({
      draftAttachments: state.draftAttachments.map((attachment) =>
        attachment.id === id ? { ...attachment, ...patch } : attachment
      ),
    })),
}))
