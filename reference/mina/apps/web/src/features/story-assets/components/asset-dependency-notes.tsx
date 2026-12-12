import type { AssetDependency } from '../domain/asset-dependencies'
import { useMessages } from '../../../app/i18n-provider'

/**
 * What a generation will use, beside the button that starts it: "基于" for the image it is drawn
 * over, and a plain warning when that image does not exist yet. Nothing when it depends on nothing.
 */
export function AssetDependencyNotes({ dependencies }: { dependencies: readonly AssetDependency[] }) {
  const m = useMessages()
  const base = dependencies.filter(item => item.ready).map(item => item.label)
  const missing = dependencies.filter(item => !item.ready)
  if (!dependencies.length) return null
  return <span className="grid min-w-0 gap-0.5 text-[11px] leading-4">
    {base.length ? <span className="truncate text-foreground-secondary">{m.story_assets_dependency_base({ name: base.join('、') })}</span> : null}
    {missing.map(item => <span className="truncate text-warning" key={item.label}>{m.story_assets_dependency_missing({ name: item.label })}</span>)}
  </span>
}
