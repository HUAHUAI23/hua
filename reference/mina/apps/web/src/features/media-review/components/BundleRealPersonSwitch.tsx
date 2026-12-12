import { Switch } from '@mina/ui/components/switch'

import { useMessages } from '../../../app/i18n-provider'

/**
 * Whether a relay bundle's video connections register real-person media with their own key. On by
 * default: with it, real-person mode works on this key with nothing else to set up.
 */
export function BundleRealPersonSwitch({ checked, disabled = false, onChange }: { checked: boolean; disabled?: boolean; onChange(next: boolean): void }) {
  const m = useMessages()
  return (
    <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5">
      <span className="grid gap-0.5">
        <span className="text-sm font-medium text-foreground">{m.media_review_bundle_title()}</span>
        <span className="text-xs leading-5 text-foreground-secondary">{m.media_review_bundle_hint()}</span>
      </span>
      <Switch checked={checked} disabled={disabled} onCheckedChange={next => onChange(next === true)} />
    </label>
  )
}
