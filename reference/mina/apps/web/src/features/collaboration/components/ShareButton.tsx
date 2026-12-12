import { useState } from 'react'
import { Users } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import type { CollaborationResourceType } from '@mina/contracts/modules/collaboration'

import { useI18n } from '../../../app/i18n-provider'
import { ShareDialog } from './ShareDialog'

export function ShareButton({
  resourceType,
  resourceId,
  className,
}: {
  resourceType: CollaborationResourceType
  resourceId: string
  className?: string
}) {
  const { messages: m } = useI18n()
  const [open, setOpen] = useState(false)

  return (
    <>
      <Button className={className} onClick={() => setOpen(true)} size="sm" type="button" variant="ghost">
        <Users aria-hidden className="size-3.5" />
        {m.collaboration_share_button()}
      </Button>
      <ShareDialog onOpenChange={setOpen} open={open} resourceId={resourceId} resourceType={resourceType} />
    </>
  )
}
