/** Typed routes of free chat (docs/design/free-chat), merged into the web client's `AppType`. */
import type { z } from 'zod'
import type * as C from '@mina/contracts/modules/chat'
import type * as F from '@mina/contracts/modules/free-chat'

type Json<I, O, S extends number = 200> = { input: I; output: O; outputFormat: 'json'; status: S }
type Body<S extends z.ZodType> = { json: z.input<S> }
type Item<T> = { item: T }
type Ok = { ok: true }
type Conversation = { param: { conversationId: string } }
type Message = { param: { conversationId: string; messageId: string } }
type Lane = { param: { conversationId: string; laneId: string } }
type Output = { param: { conversationId: string; outputId: string } }
type Pack = { param: { packId: string } }
type Preset = { param: { presetId: string } }
type Project = { param: { projectId: string } }

export type FreeChatClientSchema = {
  '/api/free-chat/conversations': {
    $get: Json<{ query?: { cursor?: string; limit?: string; q?: string; projectId?: string } }, F.FreeChatConversationListResponse>
    $post: Json<Body<typeof F.CreateFreeChatConversationSchema>, z.infer<typeof F.FreeChatCreateResponseSchema>, 201>
  }
  '/api/free-chat/conversations/:conversationId': {
    $get: Json<Conversation, Item<F.FreeChatConversation>>
    $patch: Json<Conversation & Body<typeof F.UpdateFreeChatConversationSchema>, Item<F.FreeChatConversation>>
    $delete: Json<Conversation, Ok>
  }
  '/api/free-chat/conversations/:conversationId/restore': { $post: Json<Conversation, Item<F.FreeChatConversation>> }
  '/api/free-chat/conversations/:conversationId/outline': { $get: Json<Conversation & { query?: { laneId?: string } }, F.FreeChatOutline> }
  '/api/free-chat/conversations/:conversationId/messages': { $post: Json<Conversation & Body<typeof F.SendFreeChatMessageSchema>, Item<C.ChatMessage>, 201> }
  '/api/free-chat/conversations/:conversationId/messages/:messageId/regenerate': { $post: Json<Message & Body<typeof F.RegenerateFreeChatMessageSchema>, Item<C.ChatMessage>> }
  '/api/free-chat/conversations/:conversationId/messages/:messageId/edit': { $post: Json<Message & Body<typeof F.EditFreeChatMessageSchema>, Item<C.ChatMessage>> }
  '/api/free-chat/conversations/:conversationId/messages/:messageId/version': { $put: Json<Message & Body<typeof F.SelectFreeChatVersionSchema>, C.ChatMessageListResponse> }
  '/api/free-chat/conversations/:conversationId/messages/:messageId/versions': { $get: Json<Message, z.infer<typeof F.FreeChatMessageVersionListResponseSchema>> }
  '/api/free-chat/conversations/:conversationId/lanes': { $post: Json<Conversation & Body<typeof F.CreateFreeChatLaneSchema>, Item<F.FreeChatLane>, 201> }
  '/api/free-chat/conversations/:conversationId/lanes/carry-preview': { $post: Json<Conversation & Body<typeof F.CarryPreviewRequestSchema>, Item<F.CarryPreview>> }
  '/api/free-chat/conversations/:conversationId/lanes/:laneId': { $patch: Json<Lane & Body<typeof F.UpdateFreeChatLaneSchema>, Item<F.FreeChatLane>> }
  '/api/free-chat/conversations/:conversationId/lanes/:laneId/activate': { $post: Json<Lane, Ok> }
  '/api/free-chat/conversations/:conversationId/lanes/:laneId/carry': { $get: Json<Lane, z.infer<typeof F.FreeChatLaneCarryDetailResponseSchema>> }
  '/api/free-chat/conversations/:conversationId/lanes/:laneId/summary': { $put: Json<Lane & Body<typeof F.LaneSummaryEditSchema>, Item<F.FreeChatLane>> }
  '/api/free-chat/conversations/:conversationId/lanes/:laneId/summary/regenerate': { $post: Json<Lane & Body<typeof F.LaneSummaryRegenerateSchema>, Ok> }
  '/api/free-chat/conversations/:conversationId/lanes/:laneId/summary/skip': { $post: Json<Lane, Item<F.FreeChatLane>> }
  '/api/free-chat/conversations/:conversationId/lanes/:laneId/compactions': { $get: Json<Lane, z.infer<typeof F.LaneCompactionListResponseSchema>> }
  '/api/free-chat/conversations/:conversationId/lanes/:laneId/compactions/:seq': { $get: Json<{ param: { conversationId: string; laneId: string; seq: string } }, Item<F.LaneCompaction>> }
  '/api/free-chat/conversations/:conversationId/lanes/:laneId/compactions/latest': { $put: Json<Lane & Body<typeof F.EditLaneCompactionSchema>, Item<F.LaneCompaction>> }
  '/api/free-chat/conversations/:conversationId/lanes/:laneId/compactions/latest/revert': { $post: Json<Lane, Ok> }
  '/api/free-chat/conversations/:conversationId/lanes/:laneId/compact': { $post: Json<Lane, Ok, 202> }
  '/api/free-chat/conversations/:conversationId/outputs': {
    $get: Json<Conversation, z.infer<typeof F.FreeChatOutputListResponseSchema>>
    $post: Json<Conversation & Body<typeof F.CollectFreeChatOutputSchema>, Item<F.FreeChatOutput>, 201>
  }
  '/api/free-chat/conversations/:conversationId/outputs/:outputId': {
    $get: Json<Output, Item<F.FreeChatOutput>>
    $patch: Json<Output & Body<typeof F.UpdateFreeChatOutputSchema>, Item<F.FreeChatOutput>>
    $delete: Json<Output, Ok>
  }
  '/api/free-chat/conversations/:conversationId/outputs/:outputId/revisions': { $get: Json<Output, z.infer<typeof F.FreeChatOutputRevisionListResponseSchema>> }
  '/api/free-chat/conversations/:conversationId/outputs/:outputId/revisions/:revision': { $get: Json<{ param: { conversationId: string; outputId: string; revision: string } }, Item<F.FreeChatOutputRevision>> }
  '/api/free-chat/outputs': { $get: Json<{ query?: { q?: string; exclude?: string; project?: string; limit?: string } }, z.infer<typeof F.FreeChatAccountOutputListResponseSchema>> }
  '/api/free-chat/projects': {
    $get: Json<{}, z.infer<typeof F.FreeChatProjectListResponseSchema>>
    $post: Json<Body<typeof F.CreateFreeChatProjectSchema>, Item<F.FreeChatProject>, 201>
  }
  '/api/free-chat/projects/:projectId': {
    $get: Json<Project, Item<F.FreeChatProject>>
    $patch: Json<Project & Body<typeof F.UpdateFreeChatProjectSchema>, Item<F.FreeChatProject>>
    $delete: Json<Project, Ok>
  }
  '/api/free-chat/outputs/:outputId': { $get: Json<{ param: { outputId: string } }, Item<F.FreeChatAccountOutputDetail>> }
  '/api/free-chat/packs': {
    $get: Json<{}, z.infer<typeof F.FreeChatPackListResponseSchema>>
    $post: Json<Body<typeof F.CreateFreeChatPackSchema>, Item<F.FreeChatPack>, 201>
  }
  '/api/free-chat/packs/order': { $put: Json<Body<typeof F.ReorderSchema>, Ok> }
  '/api/free-chat/packs/import/preview': { $post: Json<Body<typeof F.ImportFreeChatPackSchema>, Item<F.FreeChatPackImportPreview>> }
  '/api/free-chat/packs/import': { $post: Json<Body<typeof F.ImportFreeChatPackSchema>, Item<F.FreeChatPack>, 201> }
  '/api/free-chat/packs/:packId': {
    $patch: Json<Pack & Body<typeof F.UpdateFreeChatPackSchema>, Item<F.FreeChatPack>>
    $delete: Json<Pack, Ok>
  }
  '/api/free-chat/packs/:packId/export': { $get: Json<Pack, { data: F.FreeChatPackExport }> }
  '/api/free-chat/packs/:packId/presets/order': { $put: Json<Pack & Body<typeof F.ReorderSchema>, Ok> }
  '/api/free-chat/packs/:packId/presets': { $post: Json<Pack & Body<typeof F.CreateFreeChatPresetSchema>, Item<F.FreeChatPreset>, 201> }
  '/api/free-chat/presets/:presetId': {
    $get: Json<Preset, Item<F.FreeChatPreset>>
    $patch: Json<Preset & Body<typeof F.UpdateFreeChatPresetSchema>, Item<F.FreeChatPreset>>
    $delete: Json<Preset, Ok>
  }
  '/api/free-chat/presets/:presetId/duplicate': { $post: Json<Preset & Body<typeof F.DuplicateFreeChatPresetSchema>, Item<F.FreeChatPreset>, 201> }
  '/api/free-chat/settings': {
    $get: Json<{}, Item<F.FreeChatSettings>>
    $put: Json<Body<typeof F.UpdateFreeChatSettingsSchema>, Item<F.FreeChatSettings>>
  }
}
