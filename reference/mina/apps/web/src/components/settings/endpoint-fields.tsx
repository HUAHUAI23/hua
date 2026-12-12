/**
 * Custom request paths of a media connection. Almost every relay serves the official paths, so this
 * stays folded behind one quiet line and only appears once a relay address is entered: the address
 * decides the server, and a path here only moves one request elsewhere on that same host. The
 * host is named once above the fields, in full; each field shows, in grey, the whole path the
 * request uses today, and a pasted full address on the relay's host is cut down to its path.
 */
import { useId, useState } from 'react'
import { ChevronRight, RotateCcw } from 'lucide-react'
import {
  defaultEndpointPath,
  endpointHost,
  endpointOperationsFor,
  providerEndpointsIssues,
  suggestedQueryEndpoint,
  type EndpointCapability,
  type MediaApiFormat,
  type ProviderEndpointOperation,
  type ProviderEndpoints,
  type ProviderEndpointsIssue,
} from '@mina/contracts/schemas/provider-endpoints'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../app/i18n-provider'

const TOKENS = { modelToken: '{model}', idToken: '{id}' }
const FULL_ADDRESS = /^https?:\/\//i
// Roughly what a path field shows before it starts cutting text off.
const LONG_PATH = 44

/** What a form sends: trimmed, and without the fields left empty. */
export const cleanEndpoints = (value: ProviderEndpoints): ProviderEndpoints =>
  Object.fromEntries(Object.entries(value).flatMap(([operation, path]) => path?.trim() ? [[operation, path.trim()]] : [])) as ProviderEndpoints

/** Whether the paths cannot be saved as they are: malformed, off the relay's host, or without a relay. */
export const endpointsInvalid = (format: MediaApiFormat, value: ProviderEndpoints, baseUrl: string): boolean => {
  const cleaned = cleanEndpoints(value)
  if (!Object.keys(cleaned).length) return false
  return !baseUrl.trim() || Object.keys(providerEndpointsIssues(format, cleaned)).length > 0
}

const originOf = (address: string): string | undefined => {
  try { return new URL(address.trim()).origin } catch { return undefined }
}

export function EndpointFields({ format, capability, baseUrl, value, onChange }: {
  /** The API format the relay speaks; its own paths are the defaults shown. */
  format: MediaApiFormat
  /** Only this capability's requests; a platform channel serving both omits it. */
  capability?: EndpointCapability
  /** The relay address being edited beside these fields. Without one, nothing here applies. */
  baseUrl: string
  value: ProviderEndpoints
  onChange(value: ProviderEndpoints): void
}) {
  const m = useMessages(); const id = useId()
  const operations = endpointOperationsFor(format, capability)
  const cleaned = cleanEndpoints(value)
  const customized = operations.some(operation => cleaned[operation])
  const [open, setOpen] = useState(customized)
  const relay = baseUrl.trim()
  // Nothing to move on the official API; paths already set stay visible so they can be cleared.
  if (!relay && !customized) return null
  const host = endpointHost(format, relay)
  const origin = originOf(relay)
  const issues = providerEndpointsIssues(format, cleaned)
  const labels: Record<ProviderEndpointOperation, string> = {
    imageGeneration: m.ai_endpoint_imageGeneration(),
    imageEdit: m.ai_endpoint_imageEdit(),
    videoCreate: m.ai_endpoint_videoCreate(),
    videoQuery: m.ai_endpoint_videoQuery(),
  }
  const issueText: Record<ProviderEndpointsIssue, string> = {
    format: m.ai_endpoint_issue_format(),
    operation: m.ai_endpoint_issue_format(),
    placeholder: m.ai_endpoint_issue_placeholder(TOKENS),
    id_required: m.ai_endpoint_issue_id_required(TOKENS),
    pair: m.ai_endpoint_issue_pair(),
  }
  // A relay's query path almost always follows its submit path; offering it beats an error.
  const suggestion = cleaned.videoCreate && !cleaned.videoQuery ? suggestedQueryEndpoint(format, cleaned.videoCreate) : undefined
  const set = (operation: ProviderEndpointOperation, next: string) => {
    // People copy full addresses out of relay docs; on the relay's own host only the path matters.
    const path = origin && FULL_ADDRESS.test(next.trim()) && next.trim().toLowerCase().startsWith(origin.toLowerCase())
      ? next.trim().slice(origin.length) || '/' : next
    onChange({ ...value, [operation]: path })
  }
  // Pulled up under the address field it refines, so the two read as one setting.
  return <Collapsible open={open || (customized && !relay)} onOpenChange={setOpen} className="-mt-3 grid gap-3">
    <CollapsibleTrigger asChild>
      <Button type="button" variant="ghost" className="h-7 w-fit gap-1 px-1.5 text-xs font-normal text-muted-foreground">
        <ChevronRight aria-hidden className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
        {m.ai_endpoints_title()}
        {customized && !open ? <span className="text-foreground">· {m.ai_advanced_customized()}</span> : null}
      </Button>
    </CollapsibleTrigger>
    <CollapsibleContent className="grid gap-3 border-l border-border pl-3">
      <p className="m-0 text-xs leading-5 text-muted-foreground">{m.ai_endpoints_hint(TOKENS)}</p>
      {relay
        // Said once, in full: every path below lives on this host and starts at its root, so a
        // prefix such as /api/v3 in the address is not added for you.
        ? <p className="m-0 text-xs leading-5 text-muted-foreground">{m.ai_endpoints_host_before()}<code className="mx-1 break-all font-mono text-foreground">{host}</code>{m.ai_endpoints_host_after()}</p>
        : <p role="alert" className="m-0 text-xs leading-5 text-destructive">{m.ai_endpoint_needs_address()}</p>}
      {operations.map(operation => {
        const current = value[operation] ?? ''
        const fieldId = `${id}-${operation}`
        const fallback = defaultEndpointPath(format, operation, relay)
        const suggested = operation === 'videoQuery' ? suggestion : undefined
        const issue = issues[operation]
        const error = FULL_ADDRESS.test(current.trim()) ? m.ai_endpoint_issue_host({ host })
          // A missing query path with a ready suggestion is a next step, not a mistake.
          : issue && !(issue === 'pair' && suggested) ? issueText[issue] : undefined
        return <div key={operation} className="grid gap-1.5">
          <label htmlFor={fieldId} className="text-xs font-medium text-muted-foreground">{labels[operation]}</label>
          <div className="flex min-w-0 items-center gap-1">
            {/* A long path can outgrow the field; hovering shows all of it. */}
            <HoverTooltip className="min-w-0 flex-1" disabled={(current || fallback).length < LONG_PATH} label={<code className="break-all font-mono">{current || fallback}</code>}>
              <Input id={fieldId} className="h-8 w-full min-w-0 font-mono text-xs" inputMode="url" autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={2000}
                placeholder={fallback} value={current} aria-invalid={Boolean(error)} {...(error ? { 'aria-describedby': `${fieldId}-error` } : {})}
                onChange={event => set(operation, event.target.value)} />
            </HoverTooltip>
            {current
              ? <HoverTooltip label={m.ai_endpoint_reset()}><Button type="button" variant="ghost" size="icon" className="size-8 text-muted-foreground" aria-label={`${m.ai_endpoint_reset()} · ${labels[operation]}`} onClick={() => set(operation, '')}><RotateCcw size={14} /></Button></HoverTooltip>
              : <span aria-hidden className="size-8 shrink-0" />}
          </div>
          {suggested ? <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 text-xs leading-5 text-muted-foreground">
            <span className="shrink-0">{m.ai_endpoint_suggestion()}</span>
            <code className="min-w-0 break-all font-mono">{suggested}</code>
            <Button type="button" variant="link" className="h-auto shrink-0 p-0 text-xs" onClick={() => set('videoQuery', suggested)}>{m.ai_endpoint_use_suggestion()}</Button>
          </p> : null}
          {error ? <p id={`${fieldId}-error`} className="m-0 break-all text-xs leading-5 text-destructive">{error}</p> : null}
        </div>
      })}
    </CollapsibleContent>
  </Collapsible>
}

/** The quiet mark on a collapsed "Advanced" trigger that something inside differs from the defaults. */
export function CustomizedMark() {
  const m = useMessages()
  return <span className="ml-auto mr-2 text-xs font-normal text-muted-foreground">{m.ai_advanced_customized()}</span>
}
