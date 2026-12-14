import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@hua/sample-notes/remote'
import sampleNotesRemote from '@hua/sample-notes/remote'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import { NoteCard } from './NoteCard.tsx'
import { NotesPanel } from './notes-panel.tsx'
import { en, zh } from './strings.ts'

export const inject = ['locale', 'remote', 'sidebarRightTabs', 'slots']

const TOOL_NAMES = ['sample_note_add', 'sample_note_list', 'sample_note_remove'] as const

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    sampleNotes: keyof typeof zh
  }
}
/** Register the Session notes panel and replayable Agent tool cards. */
export async function apply(ctx: Context): Promise<void> {
  await ctx.remote.$mount(sampleNotesRemote)
  ctx.effect(() => ctx.locale.register('sampleNotes', { en, zh }), 'sample-notes: copy')
  const t = ctx.locale.bind('sampleNotes')
  const definition = {
    id: '@hua/sample-notes',
    kind: 'sample-notes',
    priority: 'builtin' as const,
    title: () => t('panel.title'),
    guide: [{ id: 'notes', order: 30, title: () => t('panel.title'), description: () => t('panel.guideDescription') }],
  }
  ctx.effect(() => ctx.sidebarRightTabs.register(definition), 'sample-notes: panel type')
  ctx.inject(['remote.sampleNotes'], (scope) => {
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register(
      {
        name: 'sidebar.right.pane.tab', key: definition.id, locale: 'sampleNotes',
        inject: (sessionId) => ({ list: () => scope.remote.sampleNotes.list(sessionId) }),
      },
      NotesPanel,
    )), 'sample-notes: panel slot')
  })
  for (const name of TOOL_NAMES) {
    ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
      { name: 'tool.call.toolview', key: name, locale: 'sampleNotes' },
      NoteCard,
    )), `sample-notes: ${name} card`)
  }
}
