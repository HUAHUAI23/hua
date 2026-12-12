import { useId, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'
import { parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import type { StoryAsset } from '@mina/contracts/modules/story-assets'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@mina/ui/components/select'
import { useMessages } from '../../../../app/i18n-provider'
import { listStoryDocuments } from '../../api/story-documents.client'
import { studioKeys } from '../../api/studio-keys'

type UsageScope = 'general' | 'segment' | 'shot'
interface UsageDraft { key: number; scope: UsageScope; usage: EpisodeAssetUsage }

const scopeOf = (usage: EpisodeAssetUsage): UsageScope => usage.shotId ? 'shot' : usage.segmentKey ? 'segment' : 'general'

/** Keep both scene and shot metadata on existing AI records until the user changes the target. */
const changeTarget = (usage: EpisodeAssetUsage, scope: UsageScope, target = ''): EpisodeAssetUsage => {
  const { segmentKey: _segment, shotId: _shot, evidence: _evidence, renderKeys: _views, ...rest } = usage
  return { ...rest, ...(scope === 'segment' ? { segmentKey: target } : scope === 'shot' ? { shotId: target } : {}) }
}

/** The same usage records are edited here, written by extraction and read by production. */
export function EpisodeAssetUsageEditor({ asset, usages, defaultState, pending, onSave, episodeId, sceneKeys = [] }: {
  asset: StoryAsset
  usages: EpisodeAssetUsage[]
  defaultState: StoryAsset['variants'][number] | undefined
  pending: boolean
  onSave(usages: EpisodeAssetUsage[]): void
  episodeId?: string | undefined
  sceneKeys?: readonly string[] | undefined
}) {
  const m = useMessages()
  const fieldId = useId()
  const nextKey = useRef(usages.length)
  const [draft, setDraft] = useState<UsageDraft[]>(() => usages.map((usage, key) => ({ key, scope: scopeOf(usage), usage })))
  const storyboard = useQuery({
    enabled: Boolean(episodeId),
    queryKey: studioKeys.documents(asset.scope, 'storyboard', episodeId),
    queryFn: () => listStoryDocuments(asset.scope, { docType: 'storyboard', ...(episodeId ? { episodeId } : {}) }),
    select: response => response.items[0],
  })
  const shots = useMemo(() => {
    const parsed = parseStoryboardProtocol(storyboard.data?.content ?? '').value
    // A hand-edited row without a stable ID cannot be selected as a binding.
    return parsed.filter(shot => shot.shotId && parsed.filter(other => other.shotId === shot.shotId).length === 1)
  }, [storyboard.data?.content])
  const segments = [...new Set([...sceneKeys, ...usages.flatMap(usage => usage.segmentKey ? [usage.segmentKey] : [])])]
  const normalized = draft.map(({ usage }) => ({ ...usage,
    ...(usage.segmentKey !== undefined ? { segmentKey: usage.segmentKey.trim() } : {}),
  }))
  const usageKeys = normalized.map(usage => JSON.stringify([usage.variantId, usage.segmentKey ?? '', usage.shotId ?? '']))
  const duplicate = new Set(usageKeys).size < usageKeys.length
  const valid = !duplicate && draft.every(({ scope, usage }) => asset.variants.some(item => item.id === usage.variantId)
    && (scope !== 'segment' || Boolean(usage.segmentKey?.trim()))
    && (scope !== 'shot' || Boolean(usage.shotId)))
  const changed = JSON.stringify(normalized) !== JSON.stringify(usages)
  const update = (key: number, change: (row: UsageDraft) => UsageDraft) =>
    setDraft(items => items.map(row => row.key === key ? change(row) : row))

  return <section className="grid min-w-0 gap-2 border-t border-border-subtle pt-3" aria-label={m.story_assets_episode_usages()}>
    <h3 className="m-0 text-xs font-medium">{m.story_assets_episode_usages()}</h3>
    <p className="m-0 text-xs leading-5 text-muted-foreground">{m.story_assets_episode_usages_hint()}</p>
    {!draft.length && defaultState ? <p className="m-0 rounded-md bg-muted/50 px-2 py-1.5 text-xs text-foreground-secondary">{m.story_assets_episode_usages_default({ name: defaultState.title })}</p> : null}
    <datalist id={`${fieldId}-scenes`}>{segments.map(segment => <option key={segment} value={segment} />)}</datalist>
    {draft.map(({ key, scope, usage }, index) => {
      const state = asset.variants.find(item => item.id === usage.variantId)
      const missingShot = Boolean(usage.shotId) && !shots.some(shot => shot.shotId === usage.shotId)
      const prefix = `${fieldId}-${key}`
      return <fieldset key={key} disabled={pending} aria-label={m.story_assets_usage_record({ index: index + 1 })}
        className="m-0 grid min-w-0 gap-2 rounded-md border border-border-subtle p-2">
        <div className="grid min-w-0 gap-1">
          <label htmlFor={`${prefix}-scope`} className="text-xs text-muted-foreground">{m.story_assets_usage_scope()}</label>
          <Select disabled={pending} value={scope} onValueChange={value => update(key, row => ({ ...row, scope: value as UsageScope,
            usage: changeTarget(row.usage, value as UsageScope, value === 'segment' ? row.usage.segmentKey ?? '' : ''),
          }))}>
            <SelectTrigger id={`${prefix}-scope`} className="w-full min-w-0"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="general">{m.story_assets_episode_usage_general()}</SelectItem>
              <SelectItem value="segment">{m.story_assets_usage_scope_segment()}</SelectItem>
              <SelectItem value="shot">{m.story_assets_usage_scope_shot()}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {scope === 'general' ? <p className="m-0 text-xs leading-5 text-muted-foreground">{m.story_assets_usage_general_hint()}</p> : null}
        {scope === 'segment' ? <div className="grid min-w-0 gap-1">
          <label htmlFor={`${prefix}-segment`} className="text-xs text-muted-foreground">{m.story_assets_usage_segment()}</label>
          <Input id={`${prefix}-segment`} list={`${fieldId}-scenes`} value={usage.segmentKey ?? ''} maxLength={160}
            placeholder={m.story_assets_usage_segment_placeholder()} aria-invalid={!usage.segmentKey?.trim()}
            onChange={event => update(key, row => ({ ...row, usage: changeTarget(row.usage, 'segment', event.target.value) }))} />
          {!usage.segmentKey?.trim() ? <p className="m-0 text-xs text-muted-foreground">{m.story_assets_usage_segment_required()}</p> : null}
        </div> : null}
        {scope === 'shot' ? <div className="grid min-w-0 gap-1">
          <label htmlFor={`${prefix}-shot`} className="text-xs text-muted-foreground">{m.story_assets_usage_shot()}</label>
          <Select disabled={pending || storyboard.isLoading || storyboard.isError} value={usage.shotId ?? ''}
            onValueChange={shotId => update(key, row => ({ ...row, usage: changeTarget(row.usage, 'shot', shotId) }))}>
            <SelectTrigger id={`${prefix}-shot`} className="w-full min-w-0" aria-invalid={!usage.shotId}>
              <SelectValue placeholder={m.story_assets_usage_shot_placeholder()} />
            </SelectTrigger>
            <SelectContent className="max-w-[calc(100vw-2rem)]">
              {missingShot ? <SelectItem value={usage.shotId!} disabled>{m.story_assets_usage_shot_unavailable()}</SelectItem> : null}
              {shots.map(shot => <SelectItem key={shot.shotId} value={shot.shotId!} className="max-w-full">
                <span className="truncate">{m.series_studio_shot_detail_title({ index: shot.index })}{shot.title || shot.body.trim() ? ` · ${(shot.title || shot.body.trim()).slice(0, 80)}` : ''}</span>
              </SelectItem>)}
            </SelectContent>
          </Select>
          {storyboard.isLoading ? <p className="m-0 text-xs text-muted-foreground">{m.story_assets_usage_shots_loading()}</p>
            : storyboard.isError ? <div className="flex flex-wrap items-center gap-1 text-xs text-destructive" role="alert">
              {m.story_assets_usage_shots_error()}<Button type="button" variant="ghost" size="xs" onClick={() => void storyboard.refetch()}>{m.workflow_canvas_agent_retry()}</Button>
            </div>
            : !shots.length ? <p className="m-0 text-xs text-muted-foreground">{m.story_assets_usage_shots_empty()}</p>
            : missingShot ? <p className="m-0 text-xs text-warning">{m.story_assets_usage_shot_missing_hint()}</p> : null}
        </div> : null}
        {usage.evidence?.excerpt ? <p className="m-0 line-clamp-2 break-words text-xs text-muted-foreground" title={usage.evidence.excerpt}>{usage.evidence.excerpt}</p> : null}
        <div className="flex min-w-0 items-center gap-1">
          <Select disabled={pending} value={usage.variantId} onValueChange={variantId => update(key, row => {
            const { renderKeys: _oldViews, ...rest } = row.usage
            return { ...row, usage: { ...rest, variantId } }
          })}>
            <SelectTrigger className="min-w-0 flex-1" aria-label={m.story_assets_episode_usages()}><SelectValue /></SelectTrigger>
            <SelectContent>
              {!state && usage.variantId ? <SelectItem value={usage.variantId} disabled>{m.story_assets_missing_state()}</SelectItem> : null}
              {asset.variants.map(variant => <SelectItem key={variant.id} value={variant.id}>{variant.title}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button disabled={pending} type="button" size="xs" variant="ghost" onClick={() => setDraft(items => items.filter(row => row.key !== key))}>{m.story_assets_usage_remove()}</Button>
        </div>
      </fieldset>
    })}
    {duplicate ? <p className="m-0 text-xs text-warning" role="alert">{m.story_assets_usage_duplicate()}</p> : null}
    <div className="flex flex-wrap gap-1">
      <Button disabled={pending || !asset.variants.length || draft.length >= 300} type="button" size="xs" variant="outline" onClick={() => {
        const variant = asset.variants.find(item => !draft.some(row => row.usage.variantId === item.id)) ?? asset.variants[0]
        if (variant) {
          const row: UsageDraft = { key: nextKey.current++, scope: 'general', usage: { variantId: variant.id } }
          setDraft(items => [...items, row])
        }
      }}>{m.story_assets_usage_add()}</Button>
      <Button disabled={pending || !valid || !changed} type="button" size="xs" onClick={() => onSave(normalized)}>{m.story_assets_usage_save()}</Button>
    </div>
  </section>
}
