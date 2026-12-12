/** Typed routes of the help assistant, merged into the web client's `AppType`. Streaming sends are read with fetch. */
import type { z } from 'zod'
import type * as H from '@mina/contracts/modules/product-help'

type Json<I, O, S extends number = 200> = { input: I; output: O; outputFormat: 'json'; status: S }
type Done<I> = Json<I, { success: true }>
type Item<T> = { item: T }
type Conversation = { param: { conversationId: string } }
type Message = { param: { messageId: string } }
type Article = { param: { articleId: string } }

export type ProductHelpClientSchema = {
  '/api/help/bootstrap': { $get: Json<{ query: z.input<typeof H.HelpBootstrapQuerySchema> }, H.HelpBootstrap> }
  '/api/help/conversations': { $get: Json<{}, { items: H.HelpConversation[] }> }
  '/api/help/conversations/:conversationId': {
    $get: Json<Conversation, H.HelpConversationDetail>
    $patch: Json<Conversation & { json: z.input<typeof H.UpdateHelpConversationSchema> }, Item<H.HelpConversation>>
    $delete: Done<Conversation>
  }
  '/api/help/messages/:messageId/cancel': { $post: Done<Message> }
  '/api/help/messages/:messageId/feedback': { $put: Done<Message & { json: z.input<typeof H.HelpFeedbackSchema> }> }
  '/api/help/articles/:key': { $get: Json<{ param: { key: string }; query: z.input<typeof H.HelpArticleQuerySchema> }, Item<H.HelpArticleView>> }

  '/api/admin/help/articles': {
    $get: Json<{}, { items: H.AdminHelpArticle[] }>
    $post: Json<{ json: z.input<typeof H.CreateHelpArticleSchema> }, Item<H.AdminHelpArticle>, 201>
  }
  '/api/admin/help/articles/:articleId/revisions': { $put: Json<Article & { json: z.input<typeof H.SaveHelpArticleRevisionSchema> }, Item<H.AdminHelpArticle>> }
  '/api/admin/help/articles/:articleId/archived': { $put: Json<Article & { json: { archived: boolean } }, Item<H.AdminHelpArticle>> }
  '/api/admin/help/releases': {
    $get: Json<{}, H.AdminHelpReleasesView>
    $post: Json<{ json: z.input<typeof H.PublishHelpReleaseSchema> }, H.AdminHelpReleasesView>
  }
  '/api/admin/help/releases/:releaseId/activate': { $post: Json<{ param: { releaseId: string }; json: z.input<typeof H.PublishHelpReleaseSchema> }, H.AdminHelpReleasesView> }
  '/api/admin/help/index': { $get: Json<{}, H.AdminHelpVectorView> }
  '/api/admin/help/index/retry': { $post: Json<{ json: { releaseId: string; spaceId: string } }, H.AdminHelpVectorView> }
  '/api/admin/help/feedback': { $get: Json<{ query: { rating?: 'up' | 'down' } }, H.AdminHelpFeedbackView> }
  '/api/admin/help/settings': {
    $get: Json<{}, H.AdminHelpSettings>
    $put: Json<{ json: z.input<typeof H.SaveHelpSettingsSchema> }, H.AdminHelpSettings>
  }
  '/api/admin/help/vector/models': { $get: Json<{}, { items: string[] }> }
  '/api/admin/help/vector': { $put: Json<{ json: z.input<typeof H.SaveHelpVectorSettingsSchema> }, H.AdminHelpVectorView> }
}
