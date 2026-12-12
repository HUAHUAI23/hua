import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Library, PanelLeft, Plus, Upload } from 'lucide-react'
import { FreeChatPackExportSchema, type FreeChatPack, type FreeChatPackExport } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@mina/ui/components/empty'
import { Sheet, SheetContent, SheetTitle } from '@mina/ui/components/sheet'
import { Spinner } from '@mina/ui/components/spinner'
import { toast } from 'sonner'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { freeChatClient } from '../../api/free-chat-client'
import { freeChatKeys } from '../../api/free-chat-keys'
import { usePacks } from '../../api/use-free-chat'
import { packName } from '../../domain/preset-label'
import { lastChatPath } from '../FreeChatLayout'
import { ImportPackDialog } from './ImportPackDialog'
import { SystemPresetPanel } from './SystemPresetPanel'
import { PresetEditor } from './PresetEditor'
import { PresetRail } from './PresetRail'

export const downloadJson = (name: string, value: unknown) => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }))
  Object.assign(document.createElement('a'), { href: url, download: `${name}.json` }).click()
  URL.revokeObjectURL(url)
}

/**
 * The prompt library (docs/design/free-chat/04 §4.8): a full-screen page with every preset on the
 * left and the selected one's editor on the right. Every edit makes a new revision; lanes keep the
 * one they started with.
 */
export function PresetLibraryPage() {
  const m = useMessages()
  const client = useQueryClient()
  const navigate = useNavigate()
  const packs = usePacks()
  const [presetId, setPresetId] = useState<string>()
  const flushEditor = useRef<(() => Promise<boolean>) | undefined>(undefined)
  const registerFlush = useCallback((flush: (() => Promise<boolean>) | undefined) => { flushEditor.current = flush }, [])
  const transitioning = useRef(false)
  const [importing, setImporting] = useState<FreeChatPackExport>()
  const [drawer, setDrawer] = useState(false)
  const list = packs.data ?? []
  const all = useMemo(() => list.flatMap(pack => pack.presets.map(preset => ({ preset, pack }))), [list])
  const selected = all.find(item => item.preset.id === presetId) ?? all[0]
  const selectedId = selected?.preset.id
  // Remember the fallback selection so refiling a prompt cannot switch to the next list row.
  useEffect(() => { if (selectedId !== presetId) setPresetId(selectedId) }, [selectedId, presetId])

  // Switching waits for the latest draft; a failed save keeps the editor and its input intact.
  const guard = (next: () => void | Promise<unknown>) => {
    if (transitioning.current) return
    transitioning.current = true
    void (async () => { if (!flushEditor.current || await flushEditor.current()) await next() })()
      .catch(error => toast.error(getErrorMessage(error, m.free_chat_action_failed())))
      .finally(() => { transitioning.current = false })
  }
  const refresh = () => client.invalidateQueries({ queryKey: freeChatKeys.packs() })
  const select = (id: string) => guard(() => { setPresetId(id); setDrawer(false) })

  const exportPack = (target: FreeChatPack) => guard(async () => {
    const data = await freeChatClient.packs.export(target.id)
    const name = packName(target, m)
    downloadJson(name, { ...data, pack: { ...data.pack, name } })
  })
  const pickFile = () => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'application/json,.json' })
    input.onchange = () => {
      const file = input.files?.[0]
      if (!file) return
      void file.text().then(text => {
        const parsed = FreeChatPackExportSchema.safeParse(JSON.parse(text))
        if (!parsed.success) throw new Error(m.free_chat_import_invalid())
        // A file without a group name takes its own name.
        setImporting({ ...parsed.data, pack: { ...parsed.data.pack, name: parsed.data.pack.name || file.name.replace(/\.json$/i, '').slice(0, 80) } })
      }).catch(error => toast.error(error instanceof SyntaxError ? m.free_chat_import_invalid() : getErrorMessage(error, m.free_chat_import_invalid())))
    }
    input.click()
  }
  const createPreset = (packId?: string) => guard(() => {
    const target = packId ?? (selected?.pack.source === 'user' ? selected.pack.id : undefined) ?? list.find(pack => pack.isDefault)?.id ?? list[0]?.id
    if (!target) return
    return freeChatClient.presets.create(target, { name: m.free_chat_preset_new_name() })
      .then(async preset => { await refresh(); setPresetId(preset.id); setDrawer(false) })
      .catch(error => toast.error(getErrorMessage(error, m.free_chat_action_failed())))
  })

  const rail = (className?: string) => <PresetRail packs={list} loading={packs.isLoading} selectedId={selected?.preset.id} onSelect={select}
    beforeChange={() => flushEditor.current?.() ?? Promise.resolve(true)} onBack={() => guard(() => navigate({ href: lastChatPath() }))} onImport={() => guard(pickFile)} onCreatePreset={createPreset} onExport={exportPack} onChanged={refresh} {...(className ? { className } : {})} />

  return <div className="grid h-dvh min-h-0 overflow-hidden bg-background text-foreground lg:grid-cols-[16rem_minmax(0,1fr)]">
    {rail('max-lg:hidden')}
    <main className="flex min-h-0 min-w-0 flex-col">
      <div className="flex h-12 flex-none items-center gap-2 px-3 lg:hidden">
        <Button aria-label={m.free_chat_presets_list()} size="icon" variant="ghost" className="text-muted-foreground" onClick={() => setDrawer(true)}><PanelLeft /></Button>
        <span className="text-sm font-semibold">{m.free_chat_presets_nav()}</span>
      </div>
      <div className="min-h-0 flex-1">
        {packs.isLoading ? <div className="grid h-full place-items-center"><Spinner className="size-4 text-muted-foreground" /></div>
          : !all.length ? <div className="grid h-full place-items-center p-6">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon"><Library /></EmptyMedia>
                <EmptyTitle>{m.free_chat_library_empty_title()}</EmptyTitle>
                <EmptyDescription>{m.free_chat_library_empty_hint()}</EmptyDescription>
              </EmptyHeader>
              <EmptyContent className="flex-row justify-center gap-2">
                <Button onClick={() => createPreset()}><Plus />{m.free_chat_preset_new()}</Button>
                <Button variant="outline" onClick={() => guard(pickFile)}><Upload />{m.free_chat_import()}</Button>
              </EmptyContent>
            </Empty>
          </div>
          : selected?.pack.source === 'system' ? <SystemPresetPanel key={selected.preset.id} preset={selected.preset} />
          : selected ? <PresetEditor key={selected.preset.id} presetId={selected.preset.id} registerFlush={registerFlush} /> : null}
      </div>
    </main>
    <Sheet open={drawer} onOpenChange={setDrawer}>
      <SheetContent side="left" showCloseButton={false} className="w-80 gap-0 p-0 lg:hidden">
        <SheetTitle className="sr-only">{m.free_chat_presets_list()}</SheetTitle>
        {rail('h-full border-r-0')}
      </SheetContent>
    </Sheet>
    {importing ? <ImportPackDialog data={importing} onClose={() => setImporting(undefined)}
      onImported={async created => { await refresh(); setImporting(undefined); setPresetId(created.presets[0]?.id) }} /> : null}
  </div>
}
