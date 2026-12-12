import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'

export function GrowthReadError({ error, retry }: { error: unknown; retry(): void }) {
  const m = useMessages()
  return <div role="alert" className="flex min-h-24 flex-wrap items-center justify-center gap-3 px-4 py-6 text-sm text-destructive">
    <span>{getErrorMessage(error, m.growth_load_error())}</span>
    <Button variant="outline" size="sm" onClick={retry}>{m.settings_retry()}</Button>
  </div>
}
