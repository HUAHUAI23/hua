import { roomStatus } from './RoomLink'
import { useRef, useState } from 'react'
import { Button } from '@mina/ui/components/button'
import {
  type EditingRoom,
  type EditClip,
  type Edit,
  type PickupRecord,
  type RoomCommand,
  editTimeline,
} from '@mina/contracts/modules/production/edit-protocol'
import { useMessages } from '../../../../app/i18n-provider'
import { mediaObjectContentUrl } from '../../../../lib/media-url'
import { SessionProvider, useSessionController } from '../../../agent-session/components/session-context'
import { SessionTranscript } from '../../../agent-session/components/SessionTranscript'
import { SessionComposer } from '../../../agent-session/components/SessionComposer'
import { DecisionDock } from '../../../agent-session/components/DecisionDock'
import { GateCard } from '../../../agent-session/components/TranscriptCards'
import { timecode, type PlaybackClock } from './timeline'

export function EditorChat({
  clock,
  selected,
  version,
  reference,
}: {
  clock: PlaybackClock
  selected: EditClip | undefined
  version: number
  reference: string
}) {
  const c = useSessionController(),
    m = useMessages()
  const imageInput = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const gates = c.session?.gates.filter((g) => g.status === 'open') ?? []
  const running = !!c.generating || c.session?.status === 'running'
  const resume = ['blocked', 'stalled', 'failed'].includes(c.session?.workStatus ?? '')
  const paused = c.session?.status === 'paused'
  return (
    <>
      <SessionTranscript />
      <div className="grid min-w-0 gap-1 border-t p-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="flex-1 truncate">
            v{version} · {selected?.id ?? reference}
          </span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void c.update(resume ? { resume: true } : { paused: !paused })}
          >
            {paused || resume ? m.agent_session_resume() : m.agent_session_pause()}
          </Button>
        </div>
        <DecisionDock gates={gates} onAttachImage={() => imageInput.current?.click()} />
        <SessionComposer
          imageInput={imageInput}
          threadId={c.session?.threadId}
          running={running && !gates.length}
          text={text}
          onTextChange={setText}
          placeholder={m.agent_edit_ask_placeholder()}
          selection={c.selection}
          onRemoveSelection={c.unpoint}
          onSubmit={(input) =>
            c.send({
              ...input,
              text:
                input.text +
                '\n[' + m.agent_timeline_context() + ' · v' + version + ' · ' + timecode(clock.get()) +
                (selected ? ' · ' + selected.id + ' · ' + selected.take.mediaObjectId : '') +
                (reference ? ' · ' + reference : '') + ']',
            })
          }
          onStop={running ? () => c.stop(false) : undefined}
        />
      </div>
    </>
  )
}

type Props = {
  room: EditingRoom
  edit: Edit
  selected: EditClip | undefined
  version: number
  reference: string
  busy: boolean
  run: (command: RoomCommand) => Promise<boolean | undefined | void>
}
type Kind = Exclude<NonNullable<PickupRecord['type']>, 'audio' | 'upload'>
function ProductionGate({ id }: { id: string }) {
  const c = useSessionController()
  return c.gate(id)?.status === 'open' ? <GateCard gateId={id} placement="dock" /> : null
}
export function StudioTasks({ room, edit, selected, version, reference, busy, run }: Props) {
  const m = useMessages()
  const [request, setRequest] = useState('')
  const [kind, setKind] = useState<Kind>('insert')
  const [notes, note] = useState<Record<string, string>>({})
  const [drafts, draft] = useState<Record<string, string>>({})
  const [checked, check] = useState<Record<string, number>>({})
  const [replies, reply] = useState<Record<string, string>>({})
  const types = {
    regenerate: m.agent_studio_regenerate(),
    insert: m.agent_studio_insert(),
    closeup: m.agent_studio_closeup(),
    environment: m.agent_studio_environment(),
    extend: m.agent_studio_extend(),
  }
  const states = {
    pending: m.agent_studio_pending(),
    confirmed: m.agent_studio_approved(),
    returned: m.agent_studio_returned(),
    declined: m.agent_studio_declined(),
    cancelled: m.agent_studio_cancelled(),
  }
  const decision = (p: PickupRecord) => ({ requestId: p.id, revision: p.revision, note: notes[p.id] })
  const index = edit.clips.findIndex((c) => c.id === selected?.id),
    pos = editTimeline(edit)[index]
  const current = room.pickups.filter(
    (p) =>
      p.state === 'pending' &&
      p.requirementsVersion === room.document.version &&
      checked[p.id] === p.revision &&
      (drafts[p.id + ':' + p.revision] ?? p.request) === p.request,
  )
  return (
    <div className="grid min-w-0 gap-3 p-3 text-sm">
      <p className="m-0 text-xs leading-5 text-muted-foreground">{m.agent_pickup_help()}</p>
      <select className="rounded border bg-background p-1" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
        {Object.entries(types).map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </select>
      {(selected || reference) && (
        <span className="break-all text-xs">
          {m.agent_room_source()} · {[reference, selected?.take.mediaObjectId].filter(Boolean).join(' · ')}
        </span>
      )}
      <textarea
        className="rounded border bg-background p-2"
        placeholder={m.agent_studio_request()}
        maxLength={4000}
        value={request}
        onChange={(e) => setRequest(e.target.value)}
      />
      <Button
        disabled={busy || !request.trim()}
        onClick={() =>
          void run({
            action: 'pickup',
            request,
            type: kind,
            shotId: selected?.shotId ?? undefined,
            references: [...new Set([reference, selected?.take.mediaObjectId].filter((id): id is string => !!id))],
            timeline:
              pos && selected
                ? {
                    version,
                    clipId: selected.id,
                    previous: edit.clips[index - 1]?.id,
                    next: edit.clips[index + 1]?.id,
                    startMs: Math.round(pos.start),
                    endMs: Math.round(pos.start + pos.span),
                    sourceInMs: selected.in,
                    sourceOutMs: selected.out,
                  }
                : undefined,
          }).then((ok) => {
            if (ok) setRequest('')
          })
        }
      >
        {m.agent_studio_created()}
      </Button>
      <span className="text-xs text-muted-foreground">{m.agent_studio_cost()}</span>
      {current.length > 0 && (
        <Button disabled={busy} onClick={() => void run({ action: 'confirm', items: current.map(decision) })}>
          {m.agent_studio_confirm()} ({current.length})
        </Button>
      )}
      {[...room.pickups].reverse().map((p) => {
        if (p.type === 'upload' || p.type === 'audio') return <section key={p.id} className="rounded border p-2 text-muted-foreground">{p.title ?? p.request} · {states[p.state]}<p>{m.agent_pickup_help()}</p></section>
        const footage = { ...p, type: p.type }
        const pending = p.state === 'pending',
          stale = p.requirementsVersion !== room.document.version
        const details = drafts[p.id + ':' + p.revision] ?? p.request
        const changed = details !== p.request
        const response = room.events.find((e) => e.action === 'return' && e.requestId === p.id)
        const outputs = room.events.filter((e) => e.action === 'footage' && e.requestId === p.id).flatMap((e) => e.outputs ?? [])
        const refs = [...new Set([...(p.references ?? []), ...outputs.flatMap((o) => (o.media ? [o.media] : []))])]
        return (
          <section className="grid min-w-0 gap-2 rounded-lg border p-2" key={p.id}>
            <strong>
              {pending && (
                <input
                  type="checkbox"
                  aria-label={m.agent_studio_pick()}
                  disabled={changed || stale}
                  checked={current.includes(p)}
                  onChange={(e) => check({ ...checked, [p.id]: e.target.checked ? p.revision : 0 })}
                />
              )}{' '}
              {p.title ?? types[p.type ?? 'insert']} · {states[p.state]}
            </strong>
            <span className="text-xs text-muted-foreground">
              {m.agent_room_brief()} v{p.requirementsVersion} · #{p.revision} {p.shotId}{' '}
              {p.timeline && (
                <>
                  {' '}
                  · v{p.timeline.version} {timecode(p.timeline.startMs)} – {timecode(p.timeline.endMs)}
                  <br />
                  {[p.timeline.previous, p.timeline.clipId, p.timeline.next].filter(Boolean).join(' → ')}
                </>
              )}
            </span>
            {refs.map((id) => {
              const item = room.media.find((r) => r.media === id)
              return item?.kind === 'video' ? (
                <video key={id} controls className="max-h-40 w-full" preload="metadata" src={mediaObjectContentUrl(id)} />
              ) : item?.kind === 'audio' ? (
                <audio controls key={id} className="w-full" src={mediaObjectContentUrl(id)} />
              ) : (
                <span key={id} className="break-all">
                  {id}
                </span>
              )
            })}
            {p.reason && (
              <span>
                {m.agent_studio_reason()} · {p.reason}
              </span>
            )}
            {p.alternative && (
              <span>
                {m.agent_studio_alternative()} · {p.alternative}
              </span>
            )}
            {pending ? (
              <>
                <textarea
                  className="rounded border bg-background p-2"
                  value={details}
                  maxLength={4000}
                  onChange={(e) => draft({ ...drafts, [p.id + ':' + p.revision]: e.target.value })}
                />
                <input
                  className="rounded border bg-background p-2"
                  placeholder={m.agent_studio_note()}
                  maxLength={2000}
                  value={notes[p.id] ?? ''}
                  onChange={(e) => note({ ...notes, [p.id]: e.target.value })}
                />
                {stale && <span role="alert">{m.agent_studio_stale()}</span>}
                <div className="flex flex-wrap gap-1">
                  {changed || stale ? (
                    <Button
                      size="sm"
                      disabled={busy || !details.trim()}
                      onClick={() => void run({ ...footage, request: details, action: 'revise', requestId: p.id })}
                    >
                      {m.agent_studio_edit()}
                    </Button>
                  ) : (
                    <Button size="sm" disabled={busy} onClick={() => void run({ action: 'confirm', items: [decision(p)] })}>
                      {m.agent_studio_confirm()}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void run({ action: 'decline', ...decision(p) })}
                  >
                    {m.agent_studio_decline()}
                  </Button>
                </div>
              </>
            ) : (
              <span className="whitespace-pre-wrap">
                {p.request} {p.note}
              </span>
            )}
            {p.question && (
              <span>
                {p.question} {p.reply}
              </span>
            )}
            {p.state === 'confirmed' && p.question && !p.reply && (
              <>
                <textarea
                  className="rounded border bg-background p-1"
                  value={replies[p.id] ?? ''}
                  onChange={(e) => reply({ ...replies, [p.id]: e.target.value })}
                />
                <Button
                  disabled={busy || !replies[p.id]?.trim()}
                  onClick={() => void run({ action: 'reply', requestId: p.id, revision: p.revision, text: replies[p.id]! })}
                >
                  {m.agent_studio_reply()}
                </Button>
              </>
            )}
            {p.batches.map((b) => (
              <div key={b.id}>
                {roomStatus(m, b.status)} · {b.done}/{b.total} · {m.agent_studio_failed()} {b.failed}
                <progress className="w-full" value={b.done} max={b.total || 1} />
              </div>
            ))}
            {response && (
              <span>
                {response.outcome && roomStatus(m, response.outcome)} {response.result}
              </span>
            )}
            {p.state === 'confirmed' &&
              p.plans.map((plan) =>
                plan.gate ? (
                  <SessionProvider key={plan.gate} id={room.parentId}>
                    <ProductionGate id={plan.gate} />
                  </SessionProvider>
                ) : (
                  <span key={plan.id}>{roomStatus(m, plan.status)}</span>
                ),
              )}
            {!pending && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void run(
                    p.state === 'confirmed' ? { action: 'cancel', requestId: p.id } : { ...footage, action: 'pickup', prior: p.id },
                  )
                }
              >
                {p.state === 'confirmed' ? m.agent_room_cancel() : m.agent_room_retry()}
              </Button>
            )}
          </section>
        )
      })}
    </div>
  )
}
