import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { MarketListingReportReasonSchema, MarketReviewReportReasonSchema, type MarketReportReason, type MarketReportTarget } from '@mina/contracts/modules/market'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { RadioGroup, RadioGroupItem } from '@mina/ui/components/radio-group'
import { Textarea } from '@mina/ui/components/textarea'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { reportMarket } from '../api/market.client'
import { reportReasonLabel } from '../domain/market-format'

/** Reporting: the reasons as preset choices, the original's link only when plagiarism is claimed. */
export function MarketReportDialog({ target, onClose }: { target: { type: MarketReportTarget; id: string } | undefined; onClose(): void }) {
  const { messages: m } = useI18n()
  const reasons = (target?.type === 'review' ? MarketReviewReportReasonSchema.options : MarketListingReportReasonSchema.options) as MarketReportReason[]
  const [reason, setReason] = useState<MarketReportReason>()
  const [details, setDetails] = useState('')
  const [evidence, setEvidence] = useState('')
  const submit = useMutation({
    mutationFn: () => reportMarket({
      targetType: target!.type, targetId: target!.id, reason: reason!, details: details.trim(),
      ...(reason === 'plagiarism' && evidenceListingId(evidence) ? { evidenceListingId: evidenceListingId(evidence)! } : {}),
    }),
    onSuccess: () => { toast.success(m.market_report_sent()); reset(); onClose() },
  })
  const reset = () => { setReason(undefined); setDetails(''); setEvidence('') }
  return <Dialog open={Boolean(target)} onOpenChange={value => { if (!value && !submit.isPending) { reset(); onClose() } }}>
    <DialogContent closeLabel={m.market_close()} className="max-w-md">
      <DialogHeader>
        <DialogTitle>{m.market_report_title()}</DialogTitle>
        <DialogDescription>{m.market_report_description()}</DialogDescription>
      </DialogHeader>
      <RadioGroup aria-label={m.market_report_reason()} value={reason ?? ''} onValueChange={value => setReason(value as MarketReportReason)} className="grid gap-1">
        {reasons.map(value => <Label key={value} className="flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2 text-sm font-normal hover:bg-accent">
          <RadioGroupItem value={value} />{reportReasonLabel(value, m)}
        </Label>)}
      </RadioGroup>
      {reason === 'plagiarism' ? <div className="grid gap-1.5">
        <Label htmlFor="market-report-evidence" className="text-xs text-muted-foreground">{m.market_report_evidence()}</Label>
        <Input id="market-report-evidence" value={evidence} onChange={event => setEvidence(event.target.value)} placeholder={m.market_report_evidence_placeholder()} />
      </div> : null}
      <div className="grid gap-1.5">
        <Label htmlFor="market-report-details" className="text-xs text-muted-foreground">{m.market_report_details()}</Label>
        <Textarea id="market-report-details" value={details} maxLength={2000} onChange={event => setDetails(event.target.value)} className="min-h-20" />
      </div>
      {submit.isError ? <p role="alert" className="m-0 text-xs text-destructive">{getErrorMessage(submit.error)}</p> : null}
      <DialogFooter>
        <Button disabled={!reason || submit.isPending} onClick={() => submit.mutate()}>
          {submit.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.market_report_submit()}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

/** Accepts a listing link or a bare listing id. */
const evidenceListingId = (value: string): string | undefined => {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const match = /\/market\/([^/?#]+)/.exec(trimmed)
  return (match?.[1] ?? trimmed).slice(0, 200)
}
