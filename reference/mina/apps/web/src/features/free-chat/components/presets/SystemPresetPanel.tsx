import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { LockKeyhole, MessageSquarePlus } from 'lucide-react'
import type { FreeChatPresetSummary } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Spinner } from '@mina/ui/components/spinner'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { freeChatClient } from '../../api/free-chat-client'
import { freeChatKeys } from '../../api/free-chat-keys'

/** The public card remains usable without ever fetching the protected prompt body. */
export function SystemPresetPanel({ preset }: { preset: FreeChatPresetSummary }) {
  const m = useMessages()
  const navigate = useNavigate()
  const detail = useQuery({ queryKey: [...freeChatKeys.preset(preset.id), 'system', preset.revision],
    queryFn: () => freeChatClient.presets.get(preset.id), enabled: !preset.hidden })
  return <section className="mx-auto flex h-full min-h-0 w-full max-w-5xl flex-col gap-5 px-4 py-6 sm:px-8 lg:py-8">
    <div className="flex flex-none flex-wrap items-start justify-between gap-3">
      <div className="grid min-w-0 gap-2">
        <h2 className="text-xl leading-8 font-semibold tracking-tight">{preset.name}</h2>
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><LockKeyhole className="size-4" />{m.free_chat_system_readonly()}</p>
      </div>
      <Button onClick={() => void navigate({ to: '/chat', search: { preset: preset.id } })}><MessageSquarePlus />{m.free_chat_preset_try()}</Button>
    </div>
    {preset.summary ? <p className="text-sm text-foreground-secondary">{preset.summary}</p> : null}
    {preset.hidden ? <p className="rounded-md border border-border bg-sidebar p-4 text-sm leading-6 text-muted-foreground">{m.free_chat_system_private()}</p>
      : detail.isError ? <div role="alert" className="grid justify-items-start gap-3 text-sm text-muted-foreground">
        <p>{getErrorMessage(detail.error, m.free_chat_action_failed())}</p><Button variant="outline" onClick={() => void detail.refetch()}>{m.free_chat_retry()}</Button>
      </div> : !detail.data ? <Spinner className="size-4 text-muted-foreground" />
      : <pre className="min-h-0 flex-1 overflow-y-auto rounded-md bg-sidebar px-4 py-3 font-sans text-sm leading-7 whitespace-pre-wrap wrap-anywhere">{detail.data.systemPrompt}</pre>}
  </section>
}
