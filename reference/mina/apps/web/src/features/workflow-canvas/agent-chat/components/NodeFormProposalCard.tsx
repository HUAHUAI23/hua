/** 展示、编辑和逐项应用节点表单 AI 变更，并处理陈旧提案。 */
import { useMemo, useState } from 'react'
import type { ChatNodeFormProposalPart } from '@mina/contracts/modules/chat'
import { computeTextWordDiff } from '@mina/contracts/modules/diff/text'
import {
  NodeFormChangeSchema,
  type NodeFormChange,
  type NodeFormSnapshot,
} from '@mina/contracts/modules/canvas/node-form-revise'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { Check, CircleAlert, Play, Undo2, X } from 'lucide-react'
import { toast } from 'sonner'

import { useMessages } from '../../../../app/i18n-provider'
import { useNodeFormProposalController } from './node-form-proposal-context'
import { BoundShotProposalCard } from './BoundShotProposalCard'
import { useCanvasStore } from '../../store/canvas-store'
import { shotRefOfNode } from '@mina/contracts/modules/canvas/shot-bindings'

const stable = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stable(entry)}`).join(',')}}`
}
const equal = (left: unknown, right: unknown): boolean => stable(left) === stable(right)

const currentValue = (change: NodeFormChange, snapshot: NodeFormSnapshot): unknown => {
  if (change.field === 'prompt') return snapshot.prompt
  if (change.field === 'model') return { kind: snapshot.kind, model: snapshot.model, provider: snapshot.provider }
  if (change.field === 'param') {
    return Object.hasOwn(snapshot.params, change.key)
      ? { present: true, value: snapshot.params[change.key] }
      : { present: false }
  }
  if (change.field === 'media_add') {
    const expected = change.after.present ? change.after.item : change.before.present ? change.before.item : undefined
    if (!expected) return { present: false }
    const present = snapshot.mediaSlots.some((item) =>
      item.slot === change.slot &&
      item.slotItemId === expected.slotItemId &&
      item.source.type === 'media_object' &&
      item.source.mediaObjectId === expected.mediaObjectId)
    return present ? { item: expected, present: true } : { present: false }
  }
  return snapshot.mediaSlots
    .filter((item) => item.slot === change.slot)
    .sort((left, right) => left.order - right.order)
    .map((item) => item.slotItemId)
}

const stateFor = (change: NodeFormChange, snapshot: NodeFormSnapshot) => {
  const current = currentValue(change, snapshot)
  if (equal(current, change.after)) return 'applied' as const
  if (equal(current, change.before)) return 'pending' as const
  return 'stale' as const
}

const editText = (change: NodeFormChange): string =>
  change.field === 'prompt' ? change.after : JSON.stringify(change.after, null, 2)

const withEditedAfter = (change: NodeFormChange, text: string): NodeFormChange | undefined => {
  try {
    const after = change.field === 'prompt' ? text : JSON.parse(text)
    const parsed = NodeFormChangeSchema.safeParse({ ...change, after })
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

const promptTokens = (before: string, after: string) => {
  return computeTextWordDiff(before, after, { maxInputChars: 40_000, timeoutMs: 100 })
}

const reverseChange = (change: NodeFormChange): NodeFormChange => {
  if (change.field === 'model') {
    return { ...change, after: change.before, before: change.after, resetParamKeys: [] }
  }
  return { ...change, after: change.before, before: change.after } as NodeFormChange
}

function PromptDiff({ after, before }: { after: string; before: string }) {
  const tokens = useMemo(() => promptTokens(before, after), [after, before])
  if (!tokens) {
    return <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">{after}</pre>
  }
  return (
    <div className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs leading-5">
      {tokens.map((token, index) => {
        const key = `${index}:${token.value.slice(0, 12)}`
        if (token.added) {
          return <ins className="rounded-sm bg-success/15 text-success underline" key={key}>{token.value}</ins>
        }
        if (token.removed) {
          return <del className="bg-destructive/10 text-destructive line-through" key={key}>{token.value}</del>
        }
        return <span key={key}>{token.value}</span>
      })}
    </div>
  )
}

export function NodeFormProposalCard({ part }: { part: ChatNodeFormProposalPart }) {
  return part.storyboardRevision ? <BoundShotProposalCard part={part} /> : <FormProposalCard part={part} />
}

function FormProposalCard({ part }: { part: ChatNodeFormProposalPart }) {
  const m = useMessages()
  const controller = useNodeFormProposalController()
  const node = useCanvasStore(state => state.nodes.find(entry => entry.id === controller?.snapshot.nodeId))
  const bound = useCanvasStore(state => node?.data.nodeType === 'video_generation' && shotRefOfNode(state.shotBindings, node.id)?.role === 'video')
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set())
  const [editing, setEditing] = useState<string | undefined>(undefined)
  const [edits, setEdits] = useState<Record<string, string>>({})
  const changes = part.changes.map((change) => {
    const edited = edits[change.id]
    return edited === undefined ? change : withEditedAfter(change, edited) ?? change
  })
  const invalidEditIds = new Set(Object.entries(edits)
    .filter(([id, text]) => {
      const original = part.changes.find((change) => change.id === id)
      return original ? !withEditedAfter(original, text) : false
    })
    .map(([id]) => id))
  const state = (change: NodeFormChange) => controller && !(bound && change.field === 'prompt') ? stateFor(change, controller.snapshot) : 'stale'
  const groupFor = (change: NodeFormChange) => change.groupId
    ? changes.filter((candidate) => candidate.groupId === change.groupId)
    : [change]
  const groupIsSafe = (change: NodeFormChange) => groupFor(change).every((candidate) =>
    state(candidate) !== 'stale' && !dismissed.has(candidate.id) && !invalidEditIds.has(candidate.id))
  const pending = changes.filter((change) =>
    state(change) === 'pending' && !dismissed.has(change.id) && groupIsSafe(change))
  const dismissable = changes.filter((change) => state(change) === 'pending' && !dismissed.has(change.id))
  const accept = (change: NodeFormChange) => {
    if (!controller) return
    const group = groupFor(change)
    if (!groupIsSafe(change)) return
    const safe = group.filter((candidate) => state(candidate) === 'pending' && !dismissed.has(candidate.id))
    if (safe.length > 0) {
      if (controller.applyChanges(safe)) toast.success(m.node_form_ai_applied_toast({ count: safe.length }))
    }
  }
  const revert = (change: NodeFormChange) => {
    if (!controller) return
    const group = groupFor(change)
    if (!group.every((candidate) => state(candidate) === 'applied')) return
    controller.applyChanges(group.map(reverseChange))
  }
  const fieldLabel = (field: NodeFormChange['field']) => {
    if (field === 'prompt') return m.node_form_ai_field_prompt()
    if (field === 'model') return m.node_form_ai_field_model()
    if (field === 'param') return m.node_form_ai_field_param()
    return m.node_form_ai_field_media()
  }
  const stateLabel = (value: 'applied' | 'pending' | 'stale') => {
    if (value === 'applied') return m.node_form_ai_state_applied()
    if (value === 'pending') return m.node_form_ai_state_pending()
    return m.node_form_ai_state_stale()
  }
  return (
    <section
      aria-label={m.node_form_ai_proposal_label()}
      className="grid w-full gap-2 rounded-md border border-border bg-surface-container-low p-3 text-xs"
      role="group"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="grid gap-0.5">
          <strong className="text-sm font-semibold text-foreground">{part.summary}</strong>
          <span className="text-muted-foreground">{m.node_form_ai_proposal_count({ count: part.changes.length })}</span>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1">
          <Button
            disabled={dismissable.length === 0}
            onClick={() => setDismissed((current) => new Set([...current, ...dismissable.map((change) => change.id)]))}
            size="xs"
            type="button"
            variant="outline"
          >
            <X aria-hidden="true" />{m.node_form_ai_dismiss_all()}
          </Button>
          <Button
            disabled={!controller || pending.length === 0}
            onClick={() => {
              if (!controller || pending.length === 0) return
              if (controller.applyChanges(pending)) toast.success(m.node_form_ai_applied_toast({ count: pending.length }))
            }}
            size="xs"
            type="button"
          >
            <Check aria-hidden="true" />{m.node_form_ai_accept_all()}
          </Button>
          {controller?.run ? (
            <Button
              disabled={pending.length === 0}
              onClick={() => {
                if (!controller.run || pending.length === 0) return
                // Accepting writes the node; running is the person's own second step, here in one click.
                if (!controller.applyChanges(pending)) return
                toast.success(m.node_form_ai_applied_toast({ count: pending.length }))
                controller.run()
              }}
              size="xs"
              type="button"
              variant="outline"
            >
              <Play aria-hidden="true" />{m.node_form_ai_accept_and_run()}
            </Button>
          ) : null}
        </div>
      </div>
      <div className="grid gap-2">
        {changes.map((change) => {
          const changeState = state(change)
          const isDismissed = dismissed.has(change.id)
          const edit = edits[change.id] ?? editText(change)
          const validEdit = withEditedAfter(change, edit)
          const editable = change.field !== 'media' && change.field !== 'media_add'
          return (
            <article
              aria-label={`${fieldLabel(change.field)}, ${isDismissed ? m.node_form_ai_dismissed() : stateLabel(changeState)}`}
              className="grid gap-2 rounded-sm border border-border/80 bg-background p-2"
              key={change.id}
            >
              <div className="flex items-center gap-2">
                <span className="font-medium text-foreground">{fieldLabel(change.field)}</span>
                <span className="ml-auto flex items-center gap-1 text-micro text-muted-foreground">
                  {changeState === 'applied' ? <Check className="size-3" /> : changeState === 'stale' ? <CircleAlert className="size-3" /> : <Undo2 className="size-3" />}
                  {isDismissed ? m.node_form_ai_dismissed() : stateLabel(changeState)}
                </span>
              </div>
              <p className="text-muted-foreground">{change.reason}</p>
              {changeState === 'stale' ? (
                <div className="grid gap-1 rounded-sm bg-warning/10 px-2 py-1.5 text-warning-foreground">
                  <p>{m.node_form_ai_stale_hint()}</p>
                  <Button
                    className="justify-self-start"
                    disabled={!controller || controller.regenerating}
                    onClick={() => controller?.regenerate()}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    {m.node_form_ai_regenerate()}
                  </Button>
                </div>
              ) : null}
              {change.field === 'prompt' && editing !== change.id ? (
                <PromptDiff after={change.after} before={change.before} />
              ) : editing === change.id ? (
                <div className="grid gap-1">
                  <Textarea
                    className="max-h-44 min-h-24 font-mono text-xs"
                    onChange={(event) => setEdits((current) => ({ ...current, [change.id]: event.target.value }))}
                    value={edit}
                  />
                  {!validEdit ? <span className="text-destructive">{m.node_form_ai_edit_invalid()}</span> : null}
                </div>
              ) : (
                <div className="grid max-h-40 gap-1 overflow-auto font-mono text-micro">
                  <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-2 rounded-sm bg-destructive/5 p-2 text-destructive">
                    <span>{m.node_form_ai_before()}</span>
                    <pre className="whitespace-pre-wrap break-all">{JSON.stringify(change.before, null, 2)}</pre>
                  </div>
                  <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-2 rounded-sm bg-success/10 p-2 text-success">
                    <span>{m.node_form_ai_after()}</span>
                    <pre className="whitespace-pre-wrap break-all">{editText(change)}</pre>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1">
                {changeState === 'applied' ? (
                  <Button disabled={!controller} onClick={() => revert(change)} size="xs" type="button" variant="outline">
                    <Undo2 aria-hidden="true" />{m.node_form_ai_revert()}
                  </Button>
                ) : (
                  <Button
                    disabled={!controller || changeState !== 'pending' || isDismissed || !validEdit}
                    onClick={() => accept(validEdit ?? change)}
                    size="xs"
                    type="button"
                  >
                    {m.node_form_ai_accept()}
                  </Button>
                )}
                {editable ? (
                  <Button
                    disabled={changeState !== 'pending' || isDismissed}
                    onClick={() => setEditing(editing === change.id ? undefined : change.id)}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    {editing === change.id ? m.node_form_ai_edit_done() : m.node_form_ai_edit()}
                  </Button>
                ) : null}
                <Button
                  disabled={changeState !== 'pending'}
                  onClick={() => setDismissed((current) => new Set(current).add(change.id))}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  <X aria-hidden="true" />{m.node_form_ai_dismiss()}
                </Button>
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}
