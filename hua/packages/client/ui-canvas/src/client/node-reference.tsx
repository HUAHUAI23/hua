/**
 * Stable canvas node reference grammar, harness `ui-input-trigger` codec source,
 * and `ui-conversation` user-text rule/chip renderer for Session log reconstruction.
 */
import type { ReactNode } from 'react'
import type {
  ReferenceInsert,
  UserTextNodeProps,
  UserTextRule,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InputTriggerSource } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import css from './surface.module.css'

/** Registered `ui-input-trigger` source name owning canvas node references. */
export const CANVAS_NODE_REFERENCE_SOURCE = 'canvasNode'

/** Registered `ui-conversation` user-text rule and slot key for canvas node mentions. */
export const CANVAS_NODE_USER_TEXT_RULE_ID = 'canvasNode'

/** Parsed fields carried by one `@[Title](node:<nodeId>)` mention. */
export interface CanvasNodeReferenceData {
  readonly nodeId: string
  readonly title: string
}

/** Input needed to build a stable canvas node mention or composer chip. */
export interface CanvasNodeMentionTarget {
  readonly nodeId: string
  readonly title?: string | undefined
}

/** Match result returned when scanning message text for canvas node mentions. */
export interface CanvasNodeMentionMatch extends CanvasNodeReferenceData {
  readonly raw: string
  readonly start: number
  readonly end: number
}

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface UserTextDataMap {
    canvasNode: CanvasNodeReferenceData
  }
}

const SINGLE_MENTION_RE = /^@\[([^\]]+)\]\(node:([^\s)]+)\)$/u
const INLINE_MENTION_PATTERN = /(?<!\S)@\[([^\]]+)\]\(node:([^\s)]+)\)/gu

/**
 * Normalize a node title into a single-line bracket-safe label for stable mentions.
 * Falls back to `nodeId` when the title is empty after trimming.
 */
export function normalizeCanvasNodeTitle(title: string | undefined, nodeId: string): string {
  const cleaned = (title ?? '')
    .replace(/\s+/gu, ' ')
    .replaceAll('[', '(')
    .replaceAll(']', ')')
    .trim()
  return cleaned.length > 0 ? cleaned : nodeId
}

/**
 * Format a stable plain-text canvas node mention containing both readable title and `nodeId`.
 * The serialized token persists verbatim in the Session log and is matched by {@link canvasNodeReferenceRule}.
 */
export function formatCanvasNodeMention(target: CanvasNodeMentionTarget): string {
  const title = normalizeCanvasNodeTitle(target.title, target.nodeId)
  return `@[${title}](node:${target.nodeId})`
}

/** Parse one standalone `@[Title](node:<nodeId>)` token into its structured fields. */
export function parseCanvasNodeMention(token: string): CanvasNodeReferenceData | undefined {
  const match = SINGLE_MENTION_RE.exec(token.trim())
  if (!match) return undefined
  const title = match[1]
  const nodeId = match[2]
  if (!title || !nodeId) return undefined
  return { title, nodeId }
}

/** Extract all stable canvas node mentions from a user message or Session log entry. */
export function extractCanvasNodeMentions(text: string): readonly CanvasNodeMentionMatch[] {
  const matcher = new RegExp(INLINE_MENTION_PATTERN.source, INLINE_MENTION_PATTERN.flags)
  const matches: CanvasNodeMentionMatch[] = []
  for (let match = matcher.exec(text); match !== null; match = matcher.exec(text)) {
    const raw = match[0]
    const title = match[1]
    const nodeId = match[2]
    if (!title || !nodeId) continue
    matches.push({
      raw,
      title,
      nodeId,
      start: match.index,
      end: match.index + raw.length,
    })
  }
  return matches
}

/** Build a harness {@link ReferenceInsert} for `ctx.conversation.input.for(actx).addReferences()`. */
export function toCanvasNodeReferenceInsert(target: CanvasNodeMentionTarget): ReferenceInsert {
  const label = normalizeCanvasNodeTitle(target.title, target.nodeId)
  const mention = formatCanvasNodeMention({ nodeId: target.nodeId, title: label })
  return {
    source: CANVAS_NODE_REFERENCE_SOURCE,
    ref: mention,
    label,
    clipboardText: mention,
  }
}

/**
 * User-text rule reconstructing `@[Title](node:<nodeId>)` mentions in sent messages
 * and Session log replays before the generic `@file` rule (order 30).
 */
export const canvasNodeReferenceRule: UserTextRule<'canvasNode'> = {
  id: CANVAS_NODE_USER_TEXT_RULE_ID,
  order: 20,
  match(text, from) {
    const matcher = new RegExp(INLINE_MENTION_PATTERN.source, INLINE_MENTION_PATTERN.flags)
    matcher.lastIndex = from
    const match = matcher.exec(text)
    if (!match) return undefined
    const title = match[1]
    const nodeId = match[2]
    if (!title || !nodeId) return undefined
    return {
      id: CANVAS_NODE_USER_TEXT_RULE_ID,
      start: match.index,
      end: match.index + match[0].length,
      data: { title, nodeId },
    }
  },
}

/** Options for {@link createCanvasNodeTriggerSource}. */
export interface CanvasNodeTriggerSourceOptions {
  readonly candidates?: InputTriggerSource['candidates']
  /** Optional handler invoked when a user activates an inserted canvas node chip in the composer. */
  readonly onOpenNode?: (nodeId: string) => boolean
}

/**
 * Create the `ui-input-trigger` source that owns serialization and preview activation
 * for canvas node reference chips inserted into the conversation composer.
 */
export function createCanvasNodeTriggerSource(options?: CanvasNodeTriggerSourceOptions): InputTriggerSource {
  return {
    trigger: '@',
    name: CANVAS_NODE_REFERENCE_SOURCE,
    showGroupTitle: false,
    order: -20,
    candidates: options?.candidates ?? (() => Promise.resolve([])),
    onPick({ candidate }) {
      const parsed = candidate.value && parseCanvasNodeMention(candidate.value)
      if (parsed) return { insert: toCanvasNodeReferenceInsert(parsed) }
    },
    openReference(_session, { ref }) {
      const parsed = parseCanvasNodeMention(ref)
      if (!parsed || !options?.onOpenNode) return false
      return options.onOpenNode(parsed.nodeId)
    },
    codec: {
      clipboardText: ref => ref,
      serialize: ref => Promise.resolve(ref),
    },
  }
}

/** Render a reconstructed canvas node reference chip inside a sent conversation message. */
export function CanvasNodeReference(
  { node, raw }: Pick<UserTextNodeProps<'canvasNode'>, 'node' | 'raw'>,
): ReactNode {
  return (
    <span
      className={css.nodeRefChip}
      data-canvas-node-ref={node.data.nodeId}
      title={raw}
    >
      <span className={css.nodeRefMarker} aria-hidden="true">@</span>
      <span className={css.nodeRefLabel}>{node.data.title}</span>
    </span>
  )
}
