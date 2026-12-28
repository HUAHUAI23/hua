/** Restore stable story references in user messages without changing the stored text. */
import { useEffect, useState } from 'react'
import type { UserTextNodeProps, UserTextRule } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { AssetView } from '@hua/story-assets/types'
import css from './surface.module.css'

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface UserTextDataMap {
    storyMedia: { key: string }
  }
}

/** Only match persisted story keys and the existing voice/video notation. */
export const storyReferenceRule: UserTextRule<'storyMedia'> = {
  id: 'storyMedia',
  order: 21,
  match(text, from) {
    const pattern = /(?<![\w@])@(?:((?:char|scene|prop)_[a-z0-9-]+)(?![\w-])|\[[^\]\r\n]+\]\(asset:((?:char|scene|prop)_[a-z0-9-]+),media:[\da-f-]+\))/gu
    pattern.lastIndex = from
    const match = pattern.exec(text)
    const key = match?.[1] ?? match?.[2]
    if (!match || !key) return
    return { id: 'storyMedia', start: match.index, end: match.index + match[0].length, data: { key } }
  },
}

type Props = UserTextNodeProps<'storyMedia'>

/**
 * Keep raw text readable when the session has no canvas target or the reference is stale.
 * @param props - Stored reference and session-scoped asset lookup.
 * @returns An inline link for a live asset or the original text.
 */
export function StoryReference({ sessionId, node, raw, interactive, lookup, open }: Props & {
  lookup: (sessionId: Props['sessionId'], key: string) => Promise<AssetView | undefined>
  open: (asset: AssetView) => void
}) {
  const [asset, setAsset] = useState<AssetView>()
  useEffect(() => {
    let current = true
    setAsset(undefined)
    if (interactive) void lookup(sessionId, node.data.key).then(value => {
      if (current) setAsset(value)
    })
    return () => { current = false }
  }, [interactive, lookup, sessionId, node.data.key])
  if (!asset) return raw
  const label = raw.startsWith('@[') ? raw.slice(2, raw.indexOf(']')) : asset.name
  return <button type="button" className={css.nodeRefChip} data-story-ref={asset.refKey}
    onClick={() => { open(asset) }}>@{label}</button>
}
