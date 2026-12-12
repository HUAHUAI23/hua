import * as uiMessages from '@mina/i18n/messages'
/** Author material and available references; actual reads follow each step's selection. */
import { useState } from 'react'
import { useMutation,useQuery,useQueryClient } from '@tanstack/react-query'
import { BookOpen,FileText,Lock,MessageSquareText,Users } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Script,ScriptDocumentSummary } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription } from '@mina/ui/components/dialog'
import { ScriptEditor } from '../../../components/ScriptEditor'
import { editorLabels } from '../../../lib/editor-labels'
import { useMessages } from '../../../app/i18n-provider'
import { screenwritingClient } from '../api/screenwriting.client'
import { screenwritingKeys } from '../api/keys'
import { getErrorMessage } from '../../../lib/http'

/** Available reference and how to include it in a step. */
function ReferenceRow({ icon, meta, title }: { icon: ReactNode; meta?: string; title: string }) {
  return (
    <li className="flex gap-2.5 px-3 py-2.5">
      <span aria-hidden="true" className="mt-0.5 flex-none text-muted-foreground [&>svg]:size-4">{icon}</span>
      <span className="min-w-0">
        <span className="block text-caption leading-5">{title}</span>
        {meta ? <span className="mt-0.5 block text-xs text-muted-foreground">{meta}</span> : null}
      </span>
    </li>
  )
}

export function ScriptMaterialsPanel({ script, documents, previousTypes, busy, zh, episodeUpstream }: {
  script: Script; documents: ScriptDocumentSummary[]; previousTypes: string[]; busy: boolean; zh: boolean
  /** The stage writes episodes that earlier episode stages also wrote. */
  episodeUpstream: boolean
}) {
  const client = useQueryClient(), m = useMessages()
  const [open, setOpen] = useState(false), [text, setText] = useState(''), [revision, setRevision] = useState(script.updatedAt)
  const cast = useQuery({ queryKey: ['screenwriting', script.id, 'cast'], queryFn: () => screenwritingClient.cast.list(script.id), enabled: open })
  const adopted = documents.filter(document => !document.episodeId && previousTypes.includes(document.docType) && document.finalizedVersion)
  const characterCount = cast.data?.items.filter(item => item.status === 'accepted' || (item.status === 'candidate' && !item.uncertainty && !item.sourceChanged)).length ?? 0
  const save = useMutation({ mutationFn: () => screenwritingClient.scripts.update(script.id, { initialInput: text, expectedUpdatedAt: revision }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: screenwritingKeys.overview(script.id) }); setOpen(false) } })
  const readOnly = busy || save.isPending
  const unchanged = text === (script.initialInput ?? '')
  const characters = text.trim().length

  return <>
    <Button size="sm" variant="ghost" onClick={() => { setText(script.initialInput ?? ''); setRevision(script.updatedAt); save.reset(); setOpen(true) }}><BookOpen className="size-4" />{uiMessages.ui_story_sources({}, { locale: zh ? "zh-Hans" : "en" })}</Button>
    <Dialog open={open} onOpenChange={value => { if (!save.isPending) setOpen(value) }}>
      <DialogContent className="flex h-[min(44rem,88dvh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
        <DialogHeader className="shrink-0 border-b border-border p-5 pr-12">
          <DialogTitle>{uiMessages.ui_story_sources({}, { locale: zh ? "zh-Hans" : "en" })}</DialogTitle>
          <DialogDescription>{uiMessages.ui_keep_source_material_background_and_lasting_preferences_here_steps({}, { locale: zh ? "zh-Hans" : "en" })}</DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 overflow-y-auto md:grid-cols-[minmax(0,1fr)_18rem] md:overflow-hidden">
          <section className="flex min-h-[18rem] min-w-0 flex-col md:min-h-0">
            <div className="flex flex-none items-center gap-3 border-b border-border px-5 py-2.5">
              <span className="text-sm font-medium">{uiMessages.ui_your_source_material({}, { locale: zh ? "zh-Hans" : "en" })}</span>
              <span className="ml-auto flex-none text-xs tabular-nums text-muted-foreground">
                {characters ? (uiMessages.ui_characters({ value1: characters.toLocaleString() }, { locale: zh ? "zh-Hans" : "en" })) : (uiMessages.ui_empty({}, { locale: zh ? "zh-Hans" : "en" }))}
              </span>
            </div>
            {readOnly ? (
              <p className="flex flex-none items-center gap-2 border-b border-border bg-muted px-5 py-2 text-xs text-muted-foreground" role="status">
                <Lock aria-hidden="true" className="size-3.5 flex-none" />
                {uiMessages.ui_writing_is_in_progress_so_these_sources_are_read({}, { locale: zh ? "zh-Hans" : "en" })}
              </p>
            ) : null}
            {!characters ? (
              <p className="flex-none border-b border-border px-5 py-2 text-xs leading-5 text-muted-foreground">
                {uiMessages.ui_good_things_to_keep_here_source_or_adapted_material({}, { locale: zh ? "zh-Hans" : "en" })}
              </p>
            ) : null}
            <div className="min-h-0 flex-1">
              <ScriptEditor
                format="free"
                content={text}
                onChange={setText}
                readOnly={readOnly}
                readOnlyHint={uiMessages.ui_editable_after_generation({}, { locale: zh ? "zh-Hans" : "en" })}
                placeholder={uiMessages.ui_for_example_an_excerpt_of_the_source_the_period({}, { locale: zh ? "zh-Hans" : "en" })}
                labels={editorLabels(m)}
                ariaLabel={uiMessages.ui_story_source_content({}, { locale: zh ? "zh-Hans" : "en" })}
              />
            </div>
          </section>

          <aside className="flex min-h-0 flex-col border-t border-border bg-sidebar md:overflow-hidden md:border-l md:border-t-0">
            <div className="flex-none border-b border-border px-3 py-3">
              <h3 className="text-sm font-medium">{uiMessages.ui_available_creative_material({}, { locale: zh ? "zh-Hans" : "en" })}</h3>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">{uiMessages.ui_each_step_reads_only_selected_references_earlier_results_are({}, { locale: zh ? "zh-Hans" : "en" })}</p>
            </div>
            <ul className="min-h-0 divide-y divide-border md:overflow-y-auto">
              {adopted.map(document => (
                <ReferenceRow icon={<FileText />} key={document.id} title={document.title}
                  meta={uiMessages.ui_adopted_version_v({ value1: document.finalizedVersion ?? document.version }, { locale: zh ? "zh-Hans" : "en" })} />
              ))}
              {!adopted.length ? (
                <li className="px-3 py-2.5 text-xs leading-5 text-muted-foreground">
                  {uiMessages.ui_no_earlier_adopted_work_yet_start_from_your_source({}, { locale: zh ? "zh-Hans" : "en" })}
                </li>
              ) : null}
              <ReferenceRow icon={<Users />} title={uiMessages.ui_character_references({ value1: characterCount }, { locale: zh ? "zh-Hans" : "en" })}
                meta={uiMessages.ui_cards_are_for_browsing_add_details_the_ai_should({}, { locale: zh ? "zh-Hans" : "en" })} />
              <ReferenceRow icon={<MessageSquareText />} title={uiMessages.ui_the_current_draft_and_your_request({}, { locale: zh ? "zh-Hans" : "en" })}
                meta={uiMessages.ui_includes_only_this_step_s_text_and_your_current({}, { locale: zh ? "zh-Hans" : "en" })} />
              {episodeUpstream ? (
                <ReferenceRow icon={<FileText />} title={uiMessages.ui_the_episode_s_earlier_adopted_results({}, { locale: zh ? "zh-Hans" : "en" })}
                  meta={uiMessages.ui_when_selected_reads_the_confirmed_version_and_leaves_the({}, { locale: zh ? "zh-Hans" : "en" })} />
              ) : null}
            </ul>
          </aside>
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
          {save.error
            ? <p role="alert" className="mr-auto text-caption text-destructive">{getErrorMessage(save.error, uiMessages.ui_save_failed_reopen_if_the_material_changed_elsewhere({}, { locale: zh ? "zh-Hans" : "en" }))}</p>
            : <span className="mr-auto text-xs text-muted-foreground">
              {busy ? (uiMessages.ui_editable_after_the_current_generation_finishes({}, { locale: zh ? "zh-Hans" : "en" }))
                : unchanged ? (uiMessages.ui_edit_to_enable_saving_changes_apply_from_your_next({}, { locale: zh ? "zh-Hans" : "en" }))
                  : (uiMessages.ui_saved_sources_inform_your_next_generation({}, { locale: zh ? "zh-Hans" : "en" }))}
            </span>}
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={save.isPending}>{uiMessages.admin_user_detail_close({}, { locale: zh ? "zh-Hans" : "en" })}</Button>
          <Button disabled={readOnly || unchanged} onClick={() => save.mutate()}>{uiMessages.ui_save_sources({}, { locale: zh ? "zh-Hans" : "en" })}</Button>
        </footer>
      </DialogContent>
    </Dialog>
  </>
}
