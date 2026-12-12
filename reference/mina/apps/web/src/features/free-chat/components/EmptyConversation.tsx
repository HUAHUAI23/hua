import { useEffect, useRef, useState } from 'react'
import { FolderClosed } from 'lucide-react'

import { useMessages } from '../../../app/i18n-provider'
import { LanguageModelSwitcher } from '../../language-models/components/LanguageModelSwitcher'
import { usePacks, useProjects, useStartConversation } from '../api/use-free-chat'
import { RailControls } from './ConversationHeader'
import { FreeChatComposer, type ComposerSubmission } from './FreeChatComposer'
import { useFreeChatLayout } from './FreeChatLayout'
import { PresetPicker } from './PresetPicker'
import { ProjectPicker } from './projects/ProjectPicker'

const NEW_DRAFT = 'new'

/**
 * Start with writing. Optional prompt and project choices stay in the composer toolbar.
 */
export function EmptyConversation({ initialPresetId, initialPackId, initialProjectId }: { initialPresetId?: string | undefined; initialPackId?: string | undefined; initialProjectId?: string | undefined }) {
  const m = useMessages()
  const { sidebarOpen, toggleSidebar } = useFreeChatLayout()
  const packs = usePacks()
  const projects = useProjects()
  const start = useStartConversation()
  const [presetId, setPresetId] = useState<string | null>(initialPresetId ?? null)
  const [packId, setPackId] = useState<string | null>(initialPackId ?? null)
  const [projectId, setProjectId] = useState<string | null>(initialProjectId ?? null)
  const [model, setModel] = useState<string | null>(null)
  const initialized = useRef(false)
  const packList = packs.data ?? []
  const presets = packList.find(pack => pack.id === packId)?.presets ?? []
  const preset = presets.find(item => item.id === presetId)
  const project = projects.data?.find(item => item.id === projectId)

  // Pick a useful starting point once the pack list arrives. A deliberate “No prompt” choice
  // must remain empty, so initialization is kept separate from stale-selection repair.
  useEffect(() => {
    if (initialized.current || !packList.length) return
    const requestedPreset = packList.flatMap(pack => pack.presets).find(item => item.id === initialPresetId)
    const nextPackId = requestedPreset?.packId ?? (initialPackId && packList.some(pack => pack.id === initialPackId) ? initialPackId : undefined)
      ?? (packList.find(pack => pack.source === 'system') ?? packList.find(pack => pack.isDefault) ?? packList[0])?.id ?? null
    setPackId(nextPackId)
    // The pack is a useful default scope; the prompt itself stays optional so the user can
    // either start free-form or choose a role from the composer.
    setPresetId(requestedPreset?.id ?? null)
    initialized.current = true
  }, [initialPackId, initialPresetId, packList])

  useEffect(() => {
    if (!initialized.current || !packList.length || !packId) return
    const current = packList.find(pack => pack.id === packId)
    if (!current) {
      const fallback = packList.find(pack => pack.source === 'system') ?? packList.find(pack => pack.isDefault) ?? packList[0]
      setPackId(fallback?.id ?? null)
      setPresetId(null)
    } else if (presetId && !current.presets.some(item => item.id === presetId)) {
      setPresetId(null)
    }
  }, [packId, packList, presetId])

  const submit = ({ text, references }: ComposerSubmission) =>
    start({ packId, presetId, model, ...(projectId ? { projectId } : {}), text, outputIds: references.map(reference => reference.outputId) })

  return <div className="flex h-full min-h-0 flex-col">
    <div className="flex h-12 flex-none items-center gap-2 px-3">
      <RailControls sidebarOpen={sidebarOpen} onToggle={toggleSidebar} />
      {project ? <span className="flex min-w-0 items-center gap-2 px-2 text-sm text-foreground-secondary"><FolderClosed aria-hidden="true" className="size-4 flex-none text-muted-foreground" /><span className="truncate">{project.name}</span></span> : null}
    </div>
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">
      <div className="mx-auto my-auto grid w-full max-w-3xl gap-8 pt-6 pb-16">
        <div className="grid gap-2 text-center">
          <h1 className="text-xl font-semibold tracking-tight">{preset ? m.free_chat_empty_title_preset({ preset: preset.name }) : m.free_chat_empty_title()}</h1>
          <p className="text-sm text-muted-foreground">{preset?.summary || m.free_chat_empty_hint()}</p>
        </div>
        <FreeChatComposer draftKey={initialProjectId ? `project:${initialProjectId}` : NEW_DRAFT} threadId={undefined} {...(projectId ? { projectId } : {})} outputs={[]} running={false} autoFocus roomy allowAttachments={false}
          placeholder={project ? m.free_chat_project_placeholder({ project: project.name }) : m.free_chat_placeholder()} onSubmit={submit}
          leading={<>
            <ProjectPicker value={projectId} onChange={setProjectId} />
            <PresetPicker packs={packList} value={presetId} onChange={(next, nextPack) => { setPresetId(next); if (nextPack) setPackId(nextPack) }} />
            <div className="max-sm:hidden"><LanguageModelSwitcher use="canvas" value={model ?? undefined} onChange={next => setModel(next)} /></div>
          </>} />
      </div>
    </div>
  </div>
}
