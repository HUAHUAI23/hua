import { MEMBERSHIP_STORAGE_BOUNDS } from '@mina/contracts/modules/growth'
import { formatNumber } from '@mina/i18n'

import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'

import { useI18n } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { bytesFromGigabytes, formatBytes, gigabytes } from '../../storage/domain/storage-domain'

/** Sizes people actually sell space in; anything else is typed. */
const PRESET_GB = [5, 20, 100]
const DEFAULT = 'default'
const toggleItemClassName = 'h-7 px-2.5 text-xs font-normal text-muted-foreground tabular-nums data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'

/**
 * A tier's storage space: "platform default" or a size, picked from a few presets or typed in GB.
 * `null` is the platform default — a separate state from the same number, so raising the default
 * lifts every tier that never set its own.
 */
export function TierStorageField({ value, platformBytes, onChange }: {
  value: number | null
  platformBytes: number
  onChange(value: number | null): void
}) {
  const { messages: m, locale } = useI18n()
  const gb = value === null ? undefined : gigabytes(value)
  const selected = value === null ? DEFAULT : PRESET_GB.find(preset => bytesFromGigabytes(preset) === value)
  return <div className="flex flex-wrap items-center gap-2 @2xl:justify-end">
    <NumberStepper allowEmpty id="tier-storage" ariaLabel={m.growth_admin_storage_title()} className="w-32" precision={1}
      min={gigabytes(MEMBERSHIP_STORAGE_BOUNDS.min)} max={gigabytes(MEMBERSHIP_STORAGE_BOUNDS.max)} step={1} largeStep={10}
      placeholder={formatNumber(gigabytes(platformBytes), locale)} suffix="GB" value={gb}
      onChange={next => onChange(next === undefined ? null : Math.max(bytesFromGigabytes(next), MEMBERSHIP_STORAGE_BOUNDS.min))} />
    <ToggleGroup type="single" size="sm" aria-label={m.growth_admin_storage_presets()} className="gap-0.5 rounded-md bg-muted p-0.5"
      value={selected === undefined ? '' : String(selected)}
      onValueChange={next => { if (next) onChange(next === DEFAULT ? null : bytesFromGigabytes(Number(next))) }}>
      <ToggleGroupItem value={DEFAULT} className={toggleItemClassName} title={formatBytes(platformBytes, locale)}>{m.growth_admin_storage_default()}</ToggleGroupItem>
      {PRESET_GB.map(preset => <ToggleGroupItem key={preset} value={String(preset)} className={toggleItemClassName}>{preset} GB</ToggleGroupItem>)}
    </ToggleGroup>
  </div>
}
