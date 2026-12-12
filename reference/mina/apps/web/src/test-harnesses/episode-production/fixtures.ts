import type { EpisodeAssetItem } from '@mina/contracts/modules/series/episode-asset'
import type { StoryDocument } from '@mina/contracts/modules/series/story-document'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { ChatMessage, ChatThread } from '@mina/contracts/modules/chat'
import { nodeFormSnapshotHash } from '@mina/contracts/modules/canvas/node-form-revise'
import { storyboardNodeFingerprint } from '@mina/contracts/modules/series/storyboard-video-sync'

export const now = '2026-09-09T00:00:00.000Z'
export const prompt = '【锚点】\n林枫身着浅灰色卫衣，站在古旧青石门前。冷色月光照亮右侧脸颊，深色灌木形成背景。\n\n【总览】\n镜头由庭院全景推进到人物中景，林枫缓慢转身，神情从困惑转为警觉。\n\n【节拍】\n0–4秒：缓慢推进，交代人物与石门的位置。\n4–8秒：人物转身看向画外，保持动作连贯。\n8–12秒：停在中景，目光落在远处。'
export const revisedPrompt = `${prompt}\n\n【光影】\n柔和的侧逆光勾勒轮廓，保留暗部的环境细节。`
export const node = {
  id: 'shot-node', type: 'video_generation', position: { x: 0, y: 0 },
  data: { nodeType: 'video_generation', title: '第 1 镜', mediaSlots: {}, config: {
    origin: { kind: 'shot', documentId: 'storyboard-doc', shotId: 'sh_a1b2' },
    task: { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128', prompt,
      params: { durationSeconds: 12, generateAudio: true, ratio: '4:3', resolution: '720p', returnLastFrame: false, webSearch: false } },
  } },
} satisfies WorkflowCanvasNode
export const storyboard: StoryDocument = {
  id: 'storyboard-doc', accountId: 'account', scope: { type: 'project', id: 'project' }, episodeId: 'episode',
  docType: 'storyboard', format: 'storyboard', title: '本集分镜表', version: 1, createdAt: now, updatedAt: now,
  content: `#shot 1 [sh_a1b2]\nduration: 12s\n---\n${prompt}`,
}
export const asset: EpisodeAssetItem = {
  source: 'extracted',
  asset: { id: 'asset', accountId: 'account', assetType: 'character', name: '林枫', aliases: [], refKey: 'char_linfeng',
    scope: { type: 'project', id: 'project' }, attributes: {}, createdAt: now, updatedAt: now, voices: [],
    variants: [{ id: 'variant', accountId: 'account', storyAssetId: 'asset', refKey: 'var_casual', stateKey: 'casual',
      title: '现代装', isDefault: true, sortOrder: 0, createdAt: now, updatedAt: now }],
    images: [{ id: 'image', mediaObjectId: 'media', variantId: 'variant', storyAssetId: 'asset', refKey: 'img_casual',
      isPrimary: true, sortOrder: 0, createdAt: now, updatedAt: now }],
  },
}
export const thread: ChatThread = { id: 'node-thread', workflowId: 'workflow', nodeId: 'shot-node', accountId: 'account',
  purpose: 'node_form', title: '镜头优化', status: 'active', createdAt: now, updatedAt: now }
export const messages: ChatMessage[] = [
  { id: 'question', threadId: thread.id, accountId: 'account', orderIndex: 0, role: 'user', status: 'sent',
    createdAt: now, updatedAt: now, parts: [{ type: 'text', text: '请优化画面与镜头衔接。' }] },
  { id: 'answer', threadId: thread.id, accountId: 'account', orderIndex: 1, role: 'assistant', status: 'sent',
    createdAt: now, updatedAt: now, parts: [
      { type: 'text', text: Array.from({ length: 18 }, (_, index) => `### ${index + 1}. 镜头与画面建议\n\n保持角色造型一致，以清晰的动作顺序组织镜头。强调冷色月光与背景暗部的层次，保留人物表情和场景细节。`).join('\n\n') },
      { type: 'node_form_proposal', baseHash: nodeFormSnapshotHash({ ...node.data.config.task, mediaSlots: [] }),
        storyboardRevision: { documentId: storyboard.id, workflowId: 'workflow', shotId: 'sh_a1b2', nodeId: node.id,
          baseVersion: 1, fingerprint: storyboardNodeFingerprint(node), beforeBody: prompt, body: revisedPrompt, prompt: revisedPrompt },
        summary: '补充光影层次，保留当前模型与镜头节奏。', changes: [
        { field: 'prompt', id: 'prompt-change', before: prompt, after: revisedPrompt, reason: '保留暗部细节，让人物轮廓更清晰。' },
      ] },
    ] },
]

export const normalizationMessages: ChatMessage[] = [1, 2].map((batchNumber) => ({
  id: `normalization-${batchNumber}`, threadId: 'script-thread', accountId: 'account', orderIndex: batchNumber,
  role: 'assistant', status: 'sent', createdAt: now, updatedAt: now,
  parts: [{ type: 'text', text: `第 ${batchNumber} 批剧本规范化完成，可以继续检查剧本。` }],
  runTimeline: {
    messageId: `normalization-${batchNumber}`, threadId: 'script-thread', runId: `normalize-${batchNumber}`, updatedAt: now,
    steps: [{
      data: { batchId: `batch-${batchNumber}`, chainKey: 'writing.screenplay', documentOperation: 'normalize', detailsVisible: false },
      eventSequence: 2, sequence: 1, kind: 'llm', state: 'complete', startedAt: now, finishedAt: now, stepId: 'chain.generate',
    }],
  },
}))
