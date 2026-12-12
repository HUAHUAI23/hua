import { Clock3 } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@mina/ui/components/alert'
import type { WebMessages } from '../../lib/i18n-messages'

/** A neutral availability state, separate from generation errors and output. */
export function ExpiredRequestNotice({ m }: { m: WebMessages }) {
  return <ExpiredDetailsNotice title={m.ai_request_details_expired()} hint={m.ai_request_details_expired_hint()} />
}

export function ExpiredDiagnosticsNotice({ m }: { m: WebMessages }) {
  return <ExpiredDetailsNotice title={m.ai_diagnostic_details_expired()} hint={m.ai_diagnostic_details_expired_hint()} />
}

function ExpiredDetailsNotice({ title, hint }: { title: string; hint: string }) {
  return <Alert role="status" className="min-w-0 border-border-subtle bg-background text-muted-foreground">
    <Clock3 aria-hidden="true" className="size-4" />
    <AlertTitle className="text-xs text-foreground-secondary">{title}</AlertTitle>
    <AlertDescription className="text-xs leading-5">{hint}</AlertDescription>
  </Alert>
}
