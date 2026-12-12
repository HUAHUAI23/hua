import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import type { PlatformPackKind, PlatformPackStatus } from '@mina/contracts/modules/admin'
import { Button } from '@mina/ui/components/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@mina/ui/components/select'

import { useI18n, useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useAuth } from '../../auth/components/auth-provider'
import { usePacks } from '../../free-chat/api/use-free-chat'
import { packName } from '../../free-chat/domain/preset-label'
import { freeChatKeys } from '../../free-chat/api/free-chat-keys'
import { getPromptPackages } from '../../agent-settings/api/agent-settings.client'
import { screenwritingClient } from '../../screenwriting/api/screenwriting.client'
import {
  adminPackKeys,
  listPlatformPacks,
  promotePlatformPack,
  resetPlatformPack,
} from '../api/admin-packs.client'
import { AdminPageShell } from './AdminPageShell'

interface Candidate {
  id: string
  name: string
}

const cardClassName = 'grid gap-4 rounded-lg border border-border bg-background p-4'
const factClassName = 'grid gap-0.5'
const factLabelClassName = 'text-xs text-muted-foreground'
const factValueClassName = 'text-sm text-foreground'

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className={factClassName}>
      <span className={factLabelClassName}>{label}</span>
      <span className={factValueClassName}>{value}</span>
    </div>
  )
}

/**
 * One pack's platform default: what it currently serves, where that came
 * from, and the two things an admin can do to it.
 *
 * Promotion takes a whole package at once, so the control is a picker
 * plus a single confirm rather than a per-scope editor: the console is
 * not where prompts are written, it is where one already-written
 * package becomes what every account without its own reads.
 */
function PackCard({
  candidates,
  isLoadingCandidates,
  status,
  title,
  description,
}: {
  candidates: Candidate[]
  isLoadingCandidates: boolean
  status: PlatformPackStatus
  title: string
  description: string
}) {
  const m = useMessages()
  const { locale } = useI18n()
  const client = useQueryClient()
  const [sourceId, setSourceId] = useState('')
  const invalidate = () => Promise.all([client.invalidateQueries({ queryKey: adminPackKeys.all }), client.invalidateQueries({ queryKey: freeChatKeys.packs() })])

  const promote = useMutation({
    mutationFn: (kind: PlatformPackKind) => promotePlatformPack(kind, sourceId),
    onError: (error) => toast.error(getErrorMessage(error)),
    onSuccess: () => {
      setSourceId('')
      void invalidate()
      toast.success(m.admin_packs_promoted())
    },
  })
  const reset = useMutation({
    mutationFn: (kind: PlatformPackKind) => resetPlatformPack(kind),
    onError: (error) => toast.error(getErrorMessage(error)),
    onSuccess: () => {
      void invalidate()
      toast.success(m.admin_packs_reset_done())
    },
  })
  const working = promote.isPending || reset.isPending

  return (
    <section className={cardClassName}>
      <div className="grid gap-1">
        <h2 className="m-0 text-sm font-semibold text-foreground">{title}</h2>
        <p className="m-0 text-xs leading-5 text-muted-foreground">{description}</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Fact
          label={m.admin_packs_state()}
          value={status.isOverridden ? m.admin_packs_state_promoted() : m.admin_packs_state_shipped()}
        />
        {status.isOverridden ? (
          <>
            <Fact label={m.admin_packs_source()} value={status.sourceName ?? '—'} />
            <Fact
              label={m.admin_packs_promoted_at()}
              value={status.promotedAt
                ? new Date(status.promotedAt).toLocaleString(locale === 'zh-Hans' ? 'zh-CN' : 'en-US')
                : '—'}
            />
            {status.kind !== 'free_chat' ? <Fact
              label={m.admin_packs_locales()}
              value={status.locales.length > 0 ? status.locales.join(' · ') : '—'}
            /> : null}
            <Fact label={status.kind === 'free_chat' ? m.free_chat_lane_preset() : m.admin_packs_modules()} value={String(status.moduleCount)} />
          </>
        ) : null}
      </div>

      {status.kind !== 'free_chat' && status.isOverridden && status.locales.length === 1 ? (
        // A method authored in one language says nothing about how the
        // other one should run, so the console says which is covered
        // rather than implying the promotion was platform-wide.
        <p className="m-0 rounded-md border border-border-subtle bg-muted/40 px-3 py-2 text-xs leading-5 text-muted-foreground">
          {m.admin_packs_partial_locale({ locale: status.locales[0] ?? '' })}
        </p>
      ) : null}

      <div className="flex flex-wrap items-end gap-2">
        <Select onValueChange={setSourceId} value={sourceId}>
          <SelectTrigger
            aria-label={m.admin_packs_source_label()}
            className="h-8 w-64"
            disabled={working || isLoadingCandidates || candidates.length === 0}
            size="sm"
          >
            <SelectValue placeholder={
              candidates.length === 0 ? m.admin_packs_no_candidates() : m.admin_packs_source_label()
            } />
          </SelectTrigger>
          <SelectContent>
            {candidates.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                <span className="truncate">{candidate.name}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button disabled={working || !sourceId} onClick={() => promote.mutate(status.kind)} size="sm">
          {m.admin_packs_promote()}
        </Button>
        <div className="ms-auto grid justify-items-end gap-1">
          <Button
            disabled={working || !status.isOverridden}
            onClick={() => reset.mutate(status.kind)}
            size="sm"
            variant="ghost"
          >
            <RotateCcw aria-hidden="true" />
            {m.admin_packs_reset()}
          </Button>
          {/* The label names the destination; this says what is given up
            * to get there, which is the part an admin needs before
            * pressing it rather than after. */}
          {status.isOverridden ? (
            <span className="max-w-xs text-end text-xs leading-5 text-muted-foreground">
              {m.admin_packs_reset_hint()}
            </span>
          ) : null}
        </div>
      </div>
    </section>
  )
}

/**
 * The platform's own prompt defaults. Built-in packs ship compiled with the
 * release and resolve from it; what an admin sets here is a layer on
 * top, and reset removes the layer rather than restoring a backup.
 */
export function AdminPacksPanel() {
  const m = useMessages()
  const { user } = useAuth()
  const freeChatPacks = usePacks()
  const packs = useQuery({ queryFn: listPlatformPacks, queryKey: adminPackKeys.all })
  const promptPackages = useQuery({
    queryFn: getPromptPackages,
    queryKey: ['admin', 'packs', 'prompt-candidates'],
    select: (response) => response.items.filter((item) => !item.isSystem).map((item) => ({ id: item.id, name: item.name })),
  })
  const playbooks = useQuery({
    queryFn: screenwritingClient.playbooks.list,
    queryKey: ['admin', 'packs', 'method-candidates'],
    select: (response) => response.items.filter((item) => !item.isSystem).map((item) => ({ id: item.id, name: item.name })),
  })

  const status = (kind: PlatformPackKind): PlatformPackStatus =>
    packs.data?.items.find((item) => item.kind === kind)
    ?? { isOverridden: false, kind, locales: [], moduleCount: 0 }

  return (
    <AdminPageShell access="operate" description={m.admin_packs_description()} title={m.admin_packs_title()}>
      <div className="grid gap-4">
        {user?.role === 'admin' ? <PackCard
          candidates={(freeChatPacks.data ?? []).filter(pack => pack.source === 'user').map(pack => ({ id: pack.id, name: packName(pack, m) }))}
          description={m.admin_packs_free_chat_description()}
          isLoadingCandidates={freeChatPacks.isLoading}
          status={status('free_chat')}
          title={m.admin_packs_free_chat_title()}
        /> : null}
        <PackCard
          candidates={promptPackages.data ?? []}
          description={m.admin_packs_agent_description()}
          isLoadingCandidates={promptPackages.isLoading}
          status={status('agent_prompt')}
          title={m.admin_packs_agent_title()}
        />
        <PackCard
          candidates={playbooks.data ?? []}
          description={m.admin_packs_script_description()}
          isLoadingCandidates={playbooks.isLoading}
          status={status('script_method')}
          title={m.admin_packs_script_title()}
        />
      </div>
    </AdminPageShell>
  )
}
