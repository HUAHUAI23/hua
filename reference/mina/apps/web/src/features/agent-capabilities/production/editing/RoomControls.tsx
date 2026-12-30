import { addMaterial, cutPosition, groupMedia, type BinItem } from './studio-media'
import { timecode } from './timeline'
import { Upload, Plus, Star, LayoutGrid, List, ChevronRight, ArrowUpDown, RotateCcw } from 'lucide-react'
import { useSessionController } from '../../../agent-session/components/session-context'
import { useChatThreadRealtimeConnected } from '../../../chat-core/domain/chat-realtime'
import { StudioTasks, EditorChat } from './StudioTasks'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@mina/ui/components/button'
import {
  AudioMeasurementSchema,
  editDurationMs,
  RoomSourceSchema,
  RoomMaterialsSchema,
  RoomResponseSchema,
  type roomCommand,
  editTimeline,
  type Edit,
  type EditClip,
} from '@mina/contracts/modules/production/edit-protocol'
import type { AudioRegion } from '@mina/contracts/modules/media/composition'
import { z } from 'zod'
import { toast } from 'sonner'
import { apiClient, getApiClientHeaders } from '../../../../lib/api-client'
import { mediaObjectContentUrl } from '../../../../lib/media-url'
import { useMessages } from '../../../../app/i18n-provider'
import { getMediaUploadPolicy, uploadLargeMedia, uploadMediaObject } from '../../../workflow-canvas/api/media-mutations'
import { AudioTracks } from './AudioTracks'
import type { PlaybackClock } from './timeline'

type Room = z.infer<typeof RoomResponseSchema>
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { roomKey } from '../../../agent-session/domain/session-refresh'
import { submit, attention, roomStatus, useRoom, useRoomHistory } from './RoomLink'
// Preserve stable card heights while keeping off-screen video decoders idle.
function NearViewport({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        setVisible(entries.some((e) => e.isIntersecting))
      },
      { rootMargin: '240px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return (
    <div ref={ref} className="my-1 aspect-video w-full rounded bg-media-viewer">
      {visible && children}
    </div>
  )
}

export function RoomControls({
  shots,
  solo,
  onSolo,
  selected,
  sessionId,
  header,
  player,
  timeline,
  actions,
  version,
  edit,
  change,
  clock,
}: {
  shots: readonly { id: string; title: string; index: number; node?: string | undefined }[]
  solo: string | undefined
  onSolo: (value: string | undefined) => void
  selected: EditClip | undefined
  sessionId: string
  header: React.ReactNode
  player: React.ReactNode
  actions: React.ReactNode
  timeline: (audio: React.ReactNode, snap: boolean) => React.ReactNode
  version: number
  edit: Edit
  change: (next: Edit) => void
  clock: PlaybackClock
}) {
  const m = useMessages()
  const live = useChatThreadRealtimeConnected(useSessionController().session?.threadId)
  const prefsKey = 'mina.studio.' + sessionId
  const [prefs] = useState(() => {
    try {
      return z
        .object({
          left: z.number().min(220).max(4000),
          right: z.number().min(300).max(4000),
          bottom: z.number().min(100).max(4000),
          compact: z.boolean(),
          newest: z.boolean(),
          stars: z.array(z.string()),
        })
        .parse(JSON.parse(localStorage.getItem(prefsKey) ?? ''))
    } catch {
      return { left: 290, right: 355, bottom: 365, compact: false, newest: true, stars: [] as string[] }
    }
  })
  const [stars, setStars] = useState(prefs.stars),
    [compact, setCompact] = useState(prefs.compact),
    [newest, setNewest] = useState(prefs.newest)
  const [closed, setClosed] = useState<string[]>([])
  const [snap, setSnap] = useState(true)
  const [tab, setTab] = useState('chat')
  const [reference, setReference] = useState('')
  const [linked, setLinked] = useState(true)
  const [comparison, setComparison] = useState<string[]>([])
  const [left, setLeft] = useState(prefs.left),
    [right, setRight] = useState(prefs.right),
    [bottom, setBottom] = useState(Math.min(innerHeight * 0.56, prefs.bottom))
  const [bin, setBin] = useState(() => innerWidth >= 1000),
    [side, setSide] = useState(() => innerWidth >= 740),
    [full, setFull] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(prefsKey, JSON.stringify({ stars, compact, newest, left, right, bottom }))
      } catch {
        /* Preferences are optional. */
      }
    }, 200)
    return () => clearTimeout(timer)
  }, [stars, compact, newest, left, right, bottom, prefsKey])
  const received = useRef<Set<string> | undefined>(undefined)
  const query = useRoom(sessionId)
  const { room, history } = useRoomHistory(query.data, sessionId)
  const failed = query.isError || room === null
  const client = useQueryClient()
  const [text, setText] = useState('')
  const [base, setBase] = useState(0)

  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [durations, setDurations] = useState<Record<string, number>>({})
  const [compare, setCompare] = useState<Room['document']>()
  const [source, setSource] = useState<z.infer<typeof RoomSourceSchema>>()
  const [original, setOriginal] = useState('')
  const dirty = text !== original
  const generation = useRef(0)
  async function readSource(sourceId: string, offset = 0) {
    try {
      const result = await apiClient.api.agents.sessions[':sessionId'].editroom.$post({
        param: { sessionId },
        json: { requestId: crypto.randomUUID(), command: { action: 'source', sourceId, offset } },
      })
      setSource(RoomSourceSchema.parse(await result.json()))
    } catch {
      toast.error(m.agent_action_failed())
    }
  }
  async function run(command: z.input<typeof roomCommand>) {
    const token = ++generation.current
    setBusy(true)
    try {
      const result = await submit(sessionId, command)
      if (generation.current !== token) return
      if (command.action === 'read' && command.version) {
        setCompare(result.document)
        return
      }

      await client.cancelQueries({ queryKey: roomKey(sessionId) })
      client.setQueryData(roomKey(sessionId), result)
      if (command.action === 'write') {
        setText(result.document.text)
        setOriginal(result.document.text)
        setBase(result.document.version)
        setConflict(false)
      }
      void query.refetch()
      return true
    } catch (error) {
      if (error instanceof Error && error.message === '409') {
        if (command.action === 'write') setConflict(true)
        else toast.error(m.agent_studio_stale())
        void query.refetch()
      } else toast.error(m.agent_action_failed())
    } finally {
      if (token === generation.current) setBusy(false)
    }
  }
  useEffect(() => {
    if (!room || busy || base === room.document.version) return
    if (dirty) {
      setConflict(true)
      return
    }
    setText(room.document.text)
    setOriginal(room.document.text)
    setBase(room.document.version)
    setConflict(false)
  }, [room, busy, base, dirty])
  useEffect(() => {
    if (!room) return
    const next = new Set(room.media.map((i) => i.media))
    if (received.current && [...next].some((id) => !received.current!.has(id)))
      toast.success(m.agent_studio_new(), {
        action: {
          label: m.agent_studio_bin(),
          onClick: () => {
            setBin(true)
            setFilter('new')
          },
        },
      })
    received.current = next
  }, [room, m])
  const fresh = new Set(room?.events.filter((e) => e.action === 'footage').flatMap((e) => e.outputs?.map((o) => o.media) ?? []))
  const used = new Set([...edit.clips.map((c) => c.take.mediaObjectId), ...(edit.audioRegions ?? []).map((r) => r.mediaObjectId)])
  const drag = useRef<BinItem | null>(null)
  const [hint, setHint] = useState<{ x: number; ms: number }>()
  const lookup = new Map(
    shots.flatMap((s) => (s.node ? [[s.node, { id: s.id, title: '#' + s.index + ' ' + s.title }] as const] : [])),
  )
  const before = room?.nextMediaBefore
  const older = useInfiniteQuery({
    queryKey: ['room-materials', sessionId, before],
    initialPageParam: before ?? 0,
    enabled: false,
    queryFn: async ({ pageParam, signal }) => {
      const response = await apiClient.api.agents.sessions[':sessionId'].editroom.$post({
        param: { sessionId },
        json: { requestId: crypto.randomUUID(), command: { action: 'materials', before: pageParam } },
      }, { init: { signal } })
      if (!response.ok) throw new Error('Materials unavailable')
      return RoomMaterialsSchema.parse(await response.json())
    },
    getNextPageParam: last => last.nextMediaBefore,
    retry: 1,
  })
  const more = before && (!older.data || older.hasNextPage)
  const media = [...(older.data?.pages ?? [])].reverse().flatMap(p => p.media).concat(room?.media ?? [])
  const groups = groupMedia(
    media,
    durations,
    lookup,
    (item, title, v) =>
      (filter === 'all' ||
        item.kind === filter ||
        (filter === 'new' && fresh.has(item.media)) ||
        (filter === 'uploaded' && !item.task) ||
        (filter === 'used' && used.has(item.media)) ||
        (filter === 'unused' && !used.has(item.media)) ||
        (filter === 'star' && stars.includes(item.media))) &&
      [title, item.name, item.node, item.task, item.media, 'v' + v].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
    newest,
  )
  const [pageSize, setPageSize] = useState(24)
  useEffect(() => setPageSize(24), [filter, search, newest])
  let remaining = pageSize
  const page = groups
    .map((group) => {
      if (closed.includes(group.key)) return { ...group, shown: [] }
      const shown = group.items.slice(0, Math.max(remaining, 0))
      remaining -= group.items.length
      return { ...group, shown }
    })
    .filter((group) => group.shown.length || closed.includes(group.key))
  const { fetchNextPage, isFetching, isError } = older
  useEffect(() => {
    if (bin && more && !isFetching && !isError && (!newest || ((search.trim() || filter !== 'all') && remaining >= 0)))
      void fetchNextPage()
  }, [bin, more, isFetching, isError, newest, search, filter, remaining, fetchNextPage])
  const insert = (entry: BinItem, mode: 'audio' | 'video', ms: number, replace?: string) => {
    const next = addMaterial(edit, entry, mode, ms, replace)
    if (next === edit) {
      toast.error(m.agent_action_failed())
      return
    }
    change(next)
  }
  function dropPosition(e: React.DragEvent<HTMLElement>) {
    const ruler = e.currentTarget.querySelector<HTMLElement>('[data-time-scale]')
    if (!ruler) return { ms: 0, x: 8 }
    const bounds = ruler.getBoundingClientRect(),
      scale = Number(ruler.dataset.timeScale)
    const raw = Math.min(editDurationMs(edit), Math.max(0, Math.round((e.clientX - bounds.left) / scale)))
    const nearest = cutPosition(edit, raw).at
    const ms = drag.current?.item.kind === 'video' || (snap && !e.altKey && Math.abs(raw - nearest) * scale < 7) ? nearest : raw
    return { ms, x: bounds.left - e.currentTarget.getBoundingClientRect().left + ms * scale }
  }
  const regions = edit.audioRegions ?? []
  const update = (r: AudioRegion, patch: Partial<AudioRegion>) =>
    change({ ...edit, audioRegions: regions.map((item) => (item.id === r.id ? { ...r, ...patch } : item)) })
  const fields = {
    startMs: m.agent_room_startms(),
    sourceInMs: m.agent_room_sourceinms(),
    sourceOutMs: m.agent_room_sourceoutms(),
    gainDb: m.agent_room_gaindb(),
    fadeInMs: m.agent_room_fadeinms(),
    fadeOutMs: m.agent_room_fadeoutms(),
  }
  const brief = (
    <section className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <strong>{m.agent_room_brief()}</strong>
        <select
          className="bg-background"
          aria-label={m.agent_room_history()}
          value={compare?.version ?? room?.document.version ?? ''}
          onChange={(e) => void run({ action: 'read', version: Number(e.target.value) })}
        >
          {room?.versions.map((v) => (
            <option key={v} value={v}>
              v{v}
            </option>
          ))}
        </select>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void query.refetch()}>
          {m.agent_room_refresh()}
        </Button>
        <Button
          size="sm"
          disabled={busy || conflict || !base || !dirty || !text.trim()}
          onClick={() => void run({ action: 'write', baseVersion: base, text })}
        >
          {m.agent_room_save()}
        </Button>
      </div>
      {conflict && (
        <div role="alert">
          {m.agent_room_conflict()}
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap">{room?.document.text}</pre>
          <Button
            onClick={() => {
              setBase(room!.document.version)
              setOriginal(room!.document.text)
              setConflict(false)
            }}
          >
            {m.agent_room_replace()}
          </Button>
        </div>
      )}
      {compare && (
        <aside className="grid gap-2 rounded border p-2">
          <strong>
            {m.agent_room_history()} · v{compare.version} · {compare.by}
          </strong>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap">{compare.text}</pre>
          <Button
            variant="outline"
            onClick={() => {
              setText(compare.text)
              setCompare(undefined)
            }}
          >
            {m.agent_room_apply()}
          </Button>
          <Button variant="ghost" onClick={() => setCompare(undefined)}>
            ×
          </Button>
        </aside>
      )}
      {room?.sources?.length ? (
        <details>
          <summary>{m.agent_room_source()}</summary>
          {room.sources.map((s) => (
            <Button key={s.sourceId} variant="ghost" onClick={() => void readSource(s.sourceId)}>
              {s.name} · {s.characters}
            </Button>
          ))}
          {source && (
            <div>
              {source.mediaObjectId && !source.total && (
                <img className="max-h-48" src={mediaObjectContentUrl(source.mediaObjectId)} alt={source.name} />
              )}
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap">{source.text}</pre>
              <Button
                disabled={!source.offset}
                onClick={() => void readSource(source.sourceId, Math.max(0, source.offset - 4000))}
              >
                ←
              </Button>
              {source.offset} / {source.total}
              <Button disabled={!source.nextOffset} onClick={() => void readSource(source.sourceId, source.nextOffset)}>
                →
              </Button>
            </div>
          )}
        </details>
      ) : null}
      <Button
        variant="ghost"
        disabled={busy}
        onClick={() =>
          setText(
            (value) =>
              value +
              '\n' +
              m.agent_room_playhead() +
              ' ' +
              Math.round(clock.get()) +
              ' ms ' +
              (selected
                ? JSON.stringify({ clip: selected.id, media: selected.take.mediaObjectId, in: selected.in, out: selected.out })
                : ''),
          )
        }
      >
        {m.agent_room_context()}
      </Button>
      <textarea
        disabled={busy}
        maxLength={60000}
        aria-label={m.agent_room_brief()}
        className="min-h-56 rounded-lg border bg-background p-2"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
    </section>
  )
  const picker = useRef<HTMLInputElement>(null)
  const importing = useRef(false)
  const [progress, setProgress] = useState('')
  const [retries, setRetries] = useState<File[]>([])
  const [over, setOver] = useState(false)
  function revealImports() {
    setSearch('')
    setFilter('uploaded')
    setClosed(prev => prev.filter(key => key !== ''))
    setNewest(true)
  }
  async function importFiles(files: File[]) {
    if (!files.length || importing.current || busy) return
    importing.current = true
    setBusy(true)
    try {
      const policy = await getMediaUploadPolicy().catch(() => undefined)
      for (const [index, file] of files.entries()) {
        const onProgress = (percent: number) => setProgress(`${index + 1}/${files.length} · ${file.name} · ${percent}%`)
        onProgress(0)
        try {
          const { item } = policy && file.size > policy.maxBytes && file.type.startsWith('video/')
            ? await uploadLargeMedia(file, { kind: 'video', purpose: 'workflow_slot', onProgress })
            : await uploadMediaObject(file, { onProgress })
          await submit(sessionId, { action: 'add', mediaObjectId: item.id, name: file.name.slice(0, 512) })
          setRetries(prev => prev.filter(f => f !== file))
          revealImports()
        } catch {
          setRetries(prev => [...new Set([...prev, file])])
        }
      }
    } finally {
      importing.current = false
      setBusy(false)
      setProgress('')
      void query.refetch()
    }
  }
  const mediaBin = (
    <>
      <div className="sticky top-0 z-10 grid min-w-0 gap-2 border-b bg-sidebar pb-2 pt-2">
        <input ref={picker} className="hidden" multiple type="file" accept="audio/*,video/*,image/*"
          onChange={e => {
            void importFiles(Array.from(e.currentTarget.files ?? []))
            e.currentTarget.value = ''
          }} />
        <Button className="w-full" disabled={busy} onClick={() => picker.current?.click()}>
          <Upload />{m.agent_bin_import()}
        </Button>
        <span className="truncate text-center text-xs text-muted-foreground" role="status">{progress || m.agent_bin_drop()}</span>
      </div>
      {retries.map((file, index) => <button key={index} className="truncate rounded border p-2 text-left text-destructive"
        disabled={busy} onClick={() => void importFiles([file])}>{m.agent_bin_failed()} · {file.name}</button>)}
      {!!room?.attachments?.length && <section className="grid min-w-0 gap-1 rounded-lg border bg-background p-2">
        <strong>{m.agent_bin_chat()}</strong>
        {room.attachments.map(item => <button key={item.handle} disabled={busy} className="flex min-w-0 items-center gap-1 rounded p-1 hover:bg-muted"
          title={item.name} onClick={async () => {
            if (await run({ action: 'add', mediaObjectId: item.mediaObjectId, name: item.name.slice(0, 512) })) revealImports()
          }}>
          <span className="flex-1 truncate text-left">{item.name}</span><Plus size={14}/>{m.agent_bin_add()}
        </button>)}
      </section>}
      <div className="flex min-w-0 gap-1">
        {Object.entries({ all: m.agent_room_all(), video: m.agent_room_video(), audio: m.agent_room_audio(), image: m.agent_studio_image() })
          .map(([key, name]) => <Button className="flex-1 px-1" key={key} size="xs" variant={key === filter ? 'secondary' : 'ghost'}
            aria-pressed={key === filter} onClick={() => setFilter(key)}>{name}</Button>)}
        <select className="max-w-20 rounded border bg-background" aria-label={m.agent_bin_filter()}
          value={['new','uploaded','used','unused','star'].includes(filter) ? filter : ''} onChange={e => setFilter(e.target.value || 'all')}>
          <option value="">{m.agent_bin_filter()}</option>
          <option value="new">{m.agent_studio_new()}</option>
          <option value="uploaded">{m.agent_room_uploaded()}</option>
          <option value="used">{m.agent_studio_used()}</option>
          <option value="unused">{m.agent_studio_unused()}</option>
          <option value="star">{m.agent_studio_star()}</option>
        </select>
      </div>
      <input
        type="search"
        className="rounded border bg-background px-2 py-1"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={m.agent_room_search()}
      />
      <div className="flex items-center gap-1">
        <span className="flex-1 tabular-nums">
          {groups.reduce((n, g) => n + g.items.length, 0)} / {room?.mediaCount ?? room?.media.length ?? 0}
        </span>
        <Button size="xs" variant="ghost" title={m.agent_studio_sort()} onClick={() => setNewest(!newest)}>
          <ArrowUpDown />
          {newest ? m.agent_studio_newest() : m.agent_studio_oldest()}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          title={compact ? m.agent_studio_grid() : m.agent_studio_compact()}
          onClick={() => setCompact(!compact)}
        >
          {compact ? <LayoutGrid /> : <List />}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          title={m.agent_studio_clear()}
          onClick={() => {
            setFilter('all')
            setSearch('')
            setClosed([])
          }}
        >
          <RotateCcw />
        </Button>
      </div>
      {room && !groups.length && <p>{m.agent_studio_empty()}</p>}
      {groups.length > 1 && (
        <Button size="xs" variant="outline" onClick={() => setClosed(closed.length ? [] : groups.map((g) => g.key))}>
          {closed.length ? m.agent_studio_expand() : m.agent_studio_collapse()}
        </Button>
      )}
      {page.map((group) => (
        <section key={group.key} className="grid min-w-0 gap-1">
          <button
            type="button"
            aria-expanded={!closed.includes(group.key)}
            className="sticky top-0 z-10 flex min-w-0 items-center gap-1 bg-sidebar py-2 text-left font-semibold"
            onClick={() =>
              setClosed((prev) => (prev.includes(group.key) ? prev.filter((k) => k !== group.key) : [...prev, group.key]))
            }
          >
            <ChevronRight className={'size-4 ' + (closed.includes(group.key) ? '' : 'rotate-90')} />
            <span className="flex-1 truncate">{group.title || m.agent_room_uploaded()}</span>
            {group.items.length}/{group.total}
          </button>
          {!closed.includes(group.key) && (
            <div className={compact ? 'grid gap-1' : 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-2'}>
              {group.shown.map((entry) => {
                const { item, version, duration } = entry,
                  id = item.media,
                  chosen = reference === id,
                  starred = stars.includes(id),
                  video = item.kind === 'video'
                const ready = !item.missing && !!duration
                const metadata = (e: React.SyntheticEvent<HTMLMediaElement>) => {
                  const d = e.currentTarget.duration
                  if (Number.isFinite(d)) setDurations((prev) => (prev[id] === d ? prev : { ...prev, [id]: d }))
                }
                return (
                  <article
                    key={JSON.stringify([id, item.task, item.output])}
                    className={'min-w-0 rounded-lg border p-2 ' + (chosen ? 'border-primary bg-muted' : 'bg-background')}
                    draggable={ready}
                    onDragStart={(e) => {
                      drag.current = entry
                      e.dataTransfer.effectAllowed = 'copy'
                      e.dataTransfer.setData('application/x-mina-media', id)
                    }}
                    onDragEnd={() => {
                      drag.current = null
                      setHint(undefined)
                    }}
                    onClick={() => setReference(id)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      setReference(id)
                      if (!video) return
                      if (innerWidth < 950) setBin(false)
                      setSide(true)
                      setTab('tasks')
                    }}
                  >
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        className="min-w-0 flex-1 truncate text-left font-medium"
                        title={id}
                        onClick={() => setReference(id)}
                      >
                        {item.name || ('V' + version + ' · ' + (item.task ?? id))}
                      </button>
                      <span className="tabular-nums">{duration > 0 ? timecode(duration) : ''}</span>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-pressed={starred}
                        title={m.agent_studio_star()}
                        onClick={(e) => {
                          e.stopPropagation()
                          setStars((prev) => (starred ? prev.filter((s) => s !== id) : [...prev, id]))
                        }}
                      >
                        <Star className={starred ? 'fill-current text-primary' : ''} />
                      </Button>
                    </div>
                    {used.has(id) && <small className="mr-2">{m.agent_studio_used()}</small>}
                    {fresh.has(id) && <small className="text-primary">{m.agent_studio_new()}</small>}
                    {item.missing ? (
                      <span>{m.agent_room_missing()}</span>
                    ) : (
                      (!compact || chosen) && (
                        <>
                          {video && (
                            <NearViewport>
                              <video
                                controls
                                playsInline
                                preload={duration > 0 ? 'none' : 'metadata'}
                                className="h-full w-full rounded object-contain"
                                onLoadedMetadata={metadata}
                                src={mediaObjectContentUrl(id)}
                              />
                            </NearViewport>
                          )}
                          {item.kind === 'audio' && (
                            <audio
                              controls
                              preload={duration > 0 ? 'none' : 'metadata'}
                              className="my-1 h-8 w-full"
                              onLoadedMetadata={metadata}
                              src={mediaObjectContentUrl(id)}
                            />
                          )}
                          {item.kind === 'image' && (
                            <img loading="lazy" alt={id} className="w-full rounded" src={mediaObjectContentUrl(id)} />
                          )}
                          {(video || item.kind === 'audio') && (
                            <div className="flex flex-wrap gap-1">
                              {video && (
                                <>
                                  <Button
                                    size="xs"
                                    disabled={!ready}
                                    onClick={() => insert(entry, 'video', editDurationMs(edit))}
                                  >
                                    + {m.agent_edit_title()}
                                  </Button>
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    disabled={!ready}
                                    onClick={() => insert(entry, 'video', clock.get())}
                                  >
                                    {m.agent_studio_insert_here()}
                                  </Button>
                                  {selected && (
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      disabled={!ready}
                                      onClick={() => insert(entry, 'video', 0, selected.id)}
                                    >
                                      {m.agent_studio_replace()}
                                    </Button>
                                  )}
                                  <Button
                                    size="xs"
                                    variant={comparison.includes(id) ? 'default' : 'ghost'}
                                    onClick={() =>
                                      setComparison((prev) =>
                                        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev.slice(-1), id],
                                      )
                                    }
                                  >
                                    {m.agent_studio_compare()}
                                  </Button>
                                </>
                              )}
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={!ready}
                                onClick={() => insert(entry, 'audio', clock.get())}
                              >
                                + {m.agent_room_track()}
                              </Button>
                            </div>
                          )}
                        </>
                      )
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </section>
      ))}
      {more && remaining >= 0 && (
        <Button size="sm" variant="outline" disabled={isFetching} onClick={() => void fetchNextPage()}>
          {isError ? m.agent_action_failed() : m.agent_edit_load_more()}
        </Button>
      )}
      {remaining < 0 && (
        <Button size="sm" variant="outline" onClick={() => setPageSize((n) => n + 24)}>
          {m.agent_edit_load_more()} · {-remaining}
        </Button>
      )}
    </>
  )
  const audio = (
    <AudioTracks
      snap={snap}
      waveform={(r) => <RegionWaveform region={r} sessionId={sessionId} compact />}
      durations={{
        ...Object.fromEntries(Object.entries(durations).map(([id, d]) => [id, Math.round(d * 1000)])),
        ...Object.fromEntries(
          media.filter((item) => item.duration).map((item) => [item.media, Math.round(item.duration! * 1000)]),
        ),
      }}
      edit={edit}
      change={change}
      clock={clock}
    />
  )
  const mixer = (
    <>
      {' '}
      {selected && selected.audio === 'keep' && (selected.speed ?? 1) === 1 && (
        <Button
          variant="outline"
          onClick={() => {
            const index = edit.clips.findIndex((c) => c.id === selected.id)
            change({
              ...edit,
              clips: edit.clips.map((c) => (c.id === selected.id ? { ...c, audio: 'mute' } : c)),
              audioRegions: [
                ...regions,
                {
                  id: crypto.randomUUID(),
                  mediaObjectId: selected.take.mediaObjectId,
                  trackId: String(regions.length + 1),
                  startMs: editTimeline(edit)[index]!.start,
                  sourceInMs: selected.in,
                  sourceOutMs: selected.out,
                  gainDb: 0,
                  fadeInMs: 0,
                  fadeOutMs: 0,
                  mute: false,
                },
              ],
            })
          }}
        >
          {m.agent_room_detach()}
        </Button>
      )}
      {regions.map((r) => (
        <fieldset className="grid min-w-0 grid-cols-2 gap-2 rounded-lg border p-2" key={r.id}>
          <legend>
            {m.agent_room_track()} {r.trackId}
          </legend>
          <RegionWaveform sessionId={sessionId} region={r} />
          {r.startMs + r.sourceOutMs - r.sourceInMs > editDurationMs(edit) && (
            <p className="col-span-full text-destructive">
              {m.agent_room_overrun()} · {editDurationMs(edit)} ms
            </p>
          )}
          {selected && (
            <Button
              variant="outline"
              aria-pressed={r.linkedClipId === selected.id}
              onClick={() => {
                const { linkedClipId, ...region } = r
                change({
                  ...edit,
                  audioRegions: regions.map((item) =>
                    item.id === r.id ? (linkedClipId === selected.id ? region : { ...r, linkedClipId: selected.id }) : item,
                  ),
                })
              }}
            >
              {r.linkedClipId === selected.id ? '✓ ' : ''}
              {m.agent_room_linked()}
            </Button>
          )}
          <Button
            variant="outline"
            onClick={() =>
              change({
                ...edit,
                audioRegions: [...regions, { ...r, id: crypto.randomUUID(), startMs: r.startMs + r.sourceOutMs - r.sourceInMs }],
              })
            }
          >
            {m.agent_room_copy()}
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              change({
                ...edit,
                audioRegions: regions.map((item) => (item.trackId === r.trackId ? { ...item, mute: !r.mute } : item)),
              })
            }
          >
            {m.agent_room_trackmute()}
          </Button>
          <Button
            size="sm"
            variant={solo === r.trackId ? 'default' : 'outline'}
            aria-pressed={solo === r.trackId}
            onClick={() => onSolo(solo === r.trackId ? undefined : r.trackId)}
          >
            {m.agent_room_solo()}
          </Button>
          <label className="grid gap-1 text-xs">
            {m.agent_room_track()}
            <input
              className="min-w-0 rounded border bg-background p-1"
              value={r.trackId}
              onChange={(event) => update(r, { trackId: event.target.value })}
            />
          </label>
          {(Object.keys(fields) as Array<keyof typeof fields>).map((k) => (
            <label className="grid min-w-0 gap-1 text-xs" key={k}>
              {fields[k]}
              <input
                type="number"
                className="min-w-0 rounded border bg-background p-1"
                value={r[k]}
                onChange={(e) => update(r, { [k]: Number(e.target.value) })}
              />
            </label>
          ))}
          <Button variant="outline" aria-pressed={r.mute} onClick={() => update(r, { mute: !r.mute })}>
            {r.mute ? '✓ ' : ''}
            {m.agent_room_mute()}
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              const startMs = Math.round(clock.get()),
                point = startMs - r.startMs + r.sourceInMs
              if (point <= r.sourceInMs || point >= r.sourceOutMs) return
              change({
                ...edit,
                audioRegions: regions.flatMap((item) =>
                  item.id !== r.id
                    ? [item]
                    : [
                        { ...r, sourceOutMs: point, fadeOutMs: 0, fadeInMs: Math.min(r.fadeInMs, point - r.sourceInMs) },
                        {
                          ...r,
                          id: crypto.randomUUID(),
                          sourceInMs: point,
                          startMs,
                          fadeInMs: 0,
                          fadeOutMs: Math.min(r.fadeOutMs, r.sourceOutMs - point),
                        },
                      ],
                ),
              })
            }}
          >
            {m.agent_room_split()}
          </Button>
          <Button variant="ghost" onClick={() => change({ ...edit, audioRegions: regions.filter((item) => item.id !== r.id) })}>
            {m.agent_room_remove()}
          </Button>
        </fieldset>
      ))}
    </>
  )
  function resize(which: string) {
    return (
      <div
        role="separator"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          if (which === 'left') setLeft(Math.max(220, Math.min(innerWidth * 0.42, e.clientX)))
          if (which === 'right') setRight(Math.max(300, Math.min(innerWidth * 0.48, innerWidth - e.clientX)))
          if (which === 'bottom') setBottom(Math.max(145, Math.min(innerHeight * 0.65, innerHeight - e.clientY)))
        }}
        className={
          'shrink-0 touch-none bg-border hover:bg-primary ' +
          (which === 'bottom' ? 'h-1 cursor-row-resize' : 'w-1 cursor-col-resize')
        }
      />
    )
  }
  const pending = room ? attention(room) : 0
  return (
    <>
      {failed && (
        <Button variant="outline" onClick={() => void query.refetch()}>
          {m.agent_action_failed()} · {m.agent_edit_retry()}
        </Button>
      )}
      <header className="flex shrink-0 items-center gap-2 overflow-x-auto border-b px-3 py-2">
        {room && (
          <Link className="shrink-0 text-sm" to="/agents/s/$sessionId" params={{ sessionId: room.parentId }}>
            ← {m.agent_studio_parent()}
          </Link>
        )}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setFull(false)
            if (!bin && innerWidth < 950) setSide(false)
            setBin(!bin)
          }}
        >
          {m.agent_studio_bin()} {room?.mediaCount ?? room?.media.length}
        </Button>
        {room && (
          <small className="shrink-0" role="status">
            {room.paused ? m.agent_status_paused() : room.exporting ? m.agent_studio_exporting() : roomStatus(m, room.workStatus)}
          </small>
        )}
        <Button variant={snap ? 'secondary' : 'ghost'} size="xs" aria-pressed={snap} onClick={() => setSnap(!snap)}>
          {m.agent_studio_snap()}
        </Button>
        <small role="status" className="shrink-0 text-xs text-muted-foreground">
          {live ? m.agent_studio_live() : m.agent_studio_offline()}
        </small>
        <Button
          variant="ghost"
          size="icon-sm"
          title={m.agent_studio_reset()}
          onClick={() => {
            setLeft(290)
            setRight(355)
            setBottom(Math.min(innerHeight * 0.56, 365))
            setFull(false)
            setBin(innerWidth >= 1000)
            setSide(innerWidth >= 740)
          }}
        >
          <RotateCcw />
        </Button>
        <div className="min-w-40 flex-1">{header}</div>
        {actions}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setFull(false)
            if (!side && innerWidth < 950) setBin(false)
            setSide(!side)
          }}
        >
          {m.agent_studio_chat()} {pending || ''}
        </Button>
      </header>
      <main className="flex min-h-0 flex-1">
        {bin && !full && (
          <>
            <aside
              style={{ width: left, maxWidth: 'min(95vw, max(260px, 42vw))' }}
              className={'grid shrink-0 grid-cols-1 content-start gap-2 overflow-auto bg-sidebar px-3 pb-3 text-xs ' + (over ? 'ring-2 ring-inset ring-primary' : '')}
              onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
              onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false) }}
              onDrop={e => {
                setOver(false)
                if (!e.dataTransfer.files.length) return
                e.preventDefault()
                void importFiles(Array.from(e.dataTransfer.files))
              }}
            >
              {mediaBin}
            </aside>
            {resize('left')}
          </>
        )}
        <section
          className={
            'relative min-w-0 flex-1 overflow-auto p-2 [container-type:size] ' +
            (full ? '[&_.aspect-video]:max-h-[85dvh]' : '[&_.aspect-video]:max-h-[calc(100cqh-7rem)]')
          }
        >
          <Button
            size="xs"
            className="absolute right-3 top-3 z-10"
            variant="secondary"
            title={m.agent_studio_maximize()}
            onClick={() => setFull(!full)}
          >
            ⛶
          </Button>
          {comparison.length === 2 ? (
            <div className="grid h-full grid-cols-2 items-center gap-1">
              {comparison.map((id) => (
                <video
                  key={id}
                  className="w-full"
                  controls
                  muted={id === comparison[1]}
                  src={mediaObjectContentUrl(id)}
                  onPlay={(e) => {
                    if (!linked) return
                    for (const peer of e.currentTarget.parentElement!.querySelectorAll('video'))
                      if (peer !== e.currentTarget && peer.paused) {
                        peer.currentTime = e.currentTarget.currentTime
                        void peer.play().catch(() => setLinked(false))
                      }
                  }}
                  onPause={(e) => {
                    if (linked)
                      for (const peer of e.currentTarget.parentElement!.querySelectorAll('video'))
                        if (peer !== e.currentTarget && !peer.paused) peer.pause()
                  }}
                  onSeeking={(e) => {
                    if (linked)
                      for (const peer of e.currentTarget.parentElement!.querySelectorAll('video'))
                        if (
                          peer !== e.currentTarget &&
                          Math.abs(peer.currentTime - e.currentTarget.currentTime) > 0.08 &&
                          peer.duration >= e.currentTarget.currentTime
                        )
                          peer.currentTime = e.currentTarget.currentTime
                  }}
                />
              ))}
              <Button variant={linked ? 'secondary' : 'ghost'} aria-pressed={linked} onClick={() => setLinked(!linked)}>
                {m.agent_studio_linked()}
              </Button>
              <Button onClick={() => setComparison([])}>{m.common_cancel()}</Button>
            </div>
          ) : (
            player
          )}
        </section>
        {side && !full && (
          <>
            {resize('right')}
            <aside
              style={{ width: right, maxWidth: 'min(100vw, max(300px, 48vw))' }}
              className="flex min-h-0 shrink-0 flex-col bg-sidebar"
            >
              <nav className="flex shrink-0 gap-1 overflow-auto border-b p-1">
                {Object.entries({
                  chat: m.agent_studio_chat(),
                  requirements: m.agent_room_brief(),
                  tasks: m.agent_studio_tasks() + (pending ? ' ' + pending : ''),
                  mix: m.agent_studio_mix(),
                }).map(([id, label]) => (
                  <Button key={id} size="xs" variant={tab === id ? 'default' : 'ghost'} onClick={() => setTab(id)}>
                    {label}
                  </Button>
                ))}
              </nav>
              <div className={tab === 'chat' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
                <EditorChat clock={clock} selected={selected} version={version} reference={reference} />
              </div>
              <div className={tab === 'requirements' ? 'overflow-auto' : 'hidden'}>{brief}</div>
              <div className={tab === 'tasks' ? 'overflow-auto' : 'hidden'}>
                {room && (
                  <StudioTasks
                    room={room}
                    edit={edit}
                    reference={reference}
                    run={run}
                    selected={selected}
                    version={version}
                    busy={busy}
                  />
                )}
              </div>
              {tab === 'tasks' && history}
              {tab === 'mix' && <div className="grid content-start gap-2 overflow-auto p-2 text-xs">{mixer}</div>}
            </aside>
          </>
        )}
      </main>
      {!full && (
        <>
          {resize('bottom')}
          <section
            style={{ height: bottom, maxHeight: '65dvh' }}
            className="relative shrink-0 overflow-auto p-2"
            onDragOver={(e) => {
              if (!drag.current) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
              setHint(dropPosition(e))
              const view = e.currentTarget.querySelector<HTMLElement>('[data-track-scroll]')
              if (view) {
                const bounds = view.getBoundingClientRect()
                if (e.clientX < bounds.left + 35) view.scrollLeft -= 24
                else if (e.clientX > bounds.right - 35) view.scrollLeft += 24
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHint(undefined)
            }}
            onDrop={(e) => {
              if (!drag.current) return
              e.preventDefault()
              insert(drag.current, drag.current.item.kind === 'audio' ? 'audio' : 'video', dropPosition(e).ms)
              drag.current = null
              setHint(undefined)
            }}
          >
            {hint && (
              <div className="pointer-events-none absolute inset-y-0 z-30 w-0.5 bg-primary" style={{ left: hint.x }}>
                <span className="rounded bg-primary p-1 text-xs text-primary-foreground">{timecode(hint.ms)}</span>
              </div>
            )}
            {timeline(audio, snap)}
          </section>
        </>
      )}
    </>
  )
}

function RegionWaveform({ region, sessionId, compact }: { compact?: boolean; region: AudioRegion; sessionId: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const m = useMessages()
  const mediaObjectId = region.mediaObjectId
  const { data, isError: failed } = useQuery({
    queryKey: ['room-waveform', sessionId, mediaObjectId, 1],
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
    queryFn: async ({ signal }): Promise<{ samples?: AudioBuffer; measurement?: z.infer<typeof AudioMeasurementSchema> }> => {
      const response = await apiClient.api.agents.sessions[':sessionId'].editroom.$post({
        param: { sessionId },
        json: { requestId: crypto.randomUUID(), command: { action: 'audio', mediaObjectId } },
      }, { init: { signal } })
      if (response.ok) return { measurement: AudioMeasurementSchema.parse(await response.json()) }
      if (response.status < 500) throw new Error('Audio unavailable')
      const res = await fetch(mediaObjectContentUrl(mediaObjectId), {
        credentials: 'include', headers: getApiClientHeaders(), signal,
      })
      const maxBytes = 64 * 1024 * 1024
      if (!res.ok || !res.body || Number(res.headers.get('content-length')) > maxBytes) {
        await res.body?.cancel()
        throw new Error('Audio unavailable')
      }
      const reader = res.body.getReader()
      const chunks: Uint8Array<ArrayBuffer>[] = []
      let size = 0
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxBytes) {
          await reader.cancel()
          throw new Error('Audio too large')
        }
        chunks.push(value)
      }
      signal.throwIfAborted()
      const context = new OfflineAudioContext(1, 1, 8000)
      return { samples: await context.decodeAudioData(await new Blob(chunks).arrayBuffer()) }
    },
  })
  const { samples, measurement } = data ?? {}
  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    const values = measurement?.waveform ?? samples?.getChannelData(0)
    if (!values || !el || !ctx) return
    const scale = measurement ? values.length / measurement.durationMs : samples!.sampleRate / 1000
    const start = Math.floor(region.sourceInMs * scale)
    const end = Math.min(values.length, Math.ceil(region.sourceOutMs * scale))
    ctx.clearRect(0, 0, el.width, el.height)
    ctx.fillStyle = getComputedStyle(el).color
    for (let x = 0; x < el.width; x += 2) {
      const from = start + Math.floor(((end - start) * x) / el.width)
      const to = start + Math.floor(((end - start) * (x + 2)) / el.width)
      let peak = 0
      for (let i = from; i < Math.max(from + 1, to); i++) peak = Math.max(peak, Math.abs(values[i] ?? 0))
      const h = Math.min(el.height, Math.max(1, peak * el.height * 10 ** (region.gainDb / 20)))
      ctx.fillRect(x, (el.height - h) / 2, 1, h)
    }
  }, [samples, region, measurement])
  return failed ? (
    <span className="col-span-full text-muted-foreground">{m.agent_edit_preview_failed()}</span>
  ) : (
    <>
      {!compact && measurement && (
        <span className="col-span-full text-xs tabular-nums">
          {m.agent_room_level()} {measurement.peakDb?.toFixed(1) ?? '−∞'} dBFS · {measurement.durationMs} ms
        </span>
      )}
      <canvas
        ref={canvas}
        width={800}
        height={72}
        aria-label={m.agent_room_track()}
        className="col-span-full h-14 w-full rounded bg-muted text-primary"
      />
    </>
  )
}

export function AudioPreview({
  region: r,
  time,
  playing,
  rate,
}: {
  region: AudioRegion
  time: number
  playing: boolean
  rate: number
}) {
  const ref = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const audio = ref.current
    if (!audio) return
    const elapsed = time - r.startMs,
      left = r.sourceOutMs - r.sourceInMs - elapsed
    if (!playing || elapsed < 0 || left <= 0 || r.mute) {
      audio.pause()
      return
    }
    const at = (elapsed + r.sourceInMs) / 1000
    if (audio.paused || Math.abs(audio.currentTime - at) > 0.13) audio.currentTime = at
    audio.playbackRate = rate
    audio.volume = Math.min(
      1,
      10 ** (r.gainDb / 20) * Math.min(1, r.fadeInMs ? elapsed / r.fadeInMs : 1, r.fadeOutMs ? left / r.fadeOutMs : 1),
    )
    if (audio.paused) void audio.play().catch(() => undefined)
  }, [time, playing, rate, r])
  return <audio ref={ref} preload="metadata" src={mediaObjectContentUrl(r.mediaObjectId)} />
}
