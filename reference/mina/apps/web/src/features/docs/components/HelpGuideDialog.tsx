import { useMessages } from '../../../app/i18n-provider'
import { DocDialog } from './DocDialog'
import { PipelineGuide, pipelineGuideOutline } from '../docs/PipelineGuide'

interface HelpGuideDialogProps {
  onOpenChange(open: boolean): void
  open: boolean
}

/** The canvas help button opens the pipeline guide as a full-screen document. */
export function HelpGuideDialog({ onOpenChange, open }: HelpGuideDialogProps) {
  const m = useMessages()

  return (
    <DocDialog
      closeLabel={m.help_guide_close()}
      lede={m.help_guide_subtitle()}
      onOpenChange={onOpenChange}
      open={open}
      outline={pipelineGuideOutline(m)}
      outlineLabel={m.help_guide_outline()}
      title={m.help_guide_title()}
    >
      <PipelineGuide m={m} />
    </DocDialog>
  )
}
