import { useEffect, useRef, useState } from 'react'
import { Check, Copy, SquarePlus } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { copyTextToClipboard } from '../../../chat-core/domain/clipboard'
import { useInsertAgentOutputTextNode } from '../plan/agent-output-node'

type OutputActionState = 'idle' | 'done' | 'failed'

const outputActionButtonClassName = 'h-7 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground [&_svg]:size-3.5'

export function AgentOutputActions({ insertTitle, text }: { insertTitle: string; text: string }) {
  const m = useMessages()
  const insertOutputNode = useInsertAgentOutputTextNode()
  const [copyState, setCopyState] = useState<OutputActionState>('idle')
  const [insertState, setInsertState] = useState<OutputActionState>('idle')
  const resetTimersRef = useRef<number[]>([])

  useEffect(() => () => {
    for (const timer of resetTimersRef.current) {
      window.clearTimeout(timer)
    }
  }, [])

  const resetState = (setter: (value: OutputActionState) => void, delay: number) => {
    const timer = window.setTimeout(() => {
      setter('idle')
      resetTimersRef.current = resetTimersRef.current.filter((item) => item !== timer)
    }, delay)
    resetTimersRef.current.push(timer)
  }

  const copyOutput = async () => {
    try {
      await copyTextToClipboard(text)
      setCopyState('done')
      resetState(setCopyState, 1600)
    } catch {
      setCopyState('failed')
      resetState(setCopyState, 2200)
    }
  }

  const insertOutput = () => {
    const nodeId = insertOutputNode({
      defaultTitle: m.workflow_canvas_agent_output_default_title(),
      text,
      title: insertTitle,
    })
    setInsertState(nodeId ? 'done' : 'failed')
    resetState(setInsertState, nodeId ? 1600 : 2200)
  }

  const copyLabel = copyState === 'done'
    ? m.workflow_canvas_agent_output_copied()
    : copyState === 'failed'
      ? m.workflow_canvas_agent_trace_copy_failed()
      : m.workflow_canvas_agent_output_copy()
  const insertLabel = insertState === 'done'
    ? m.workflow_canvas_agent_output_inserted()
    : insertState === 'failed'
      ? m.workflow_canvas_agent_output_insert_failed()
      : m.workflow_canvas_agent_output_insert_node()

  return (
    <div className="flex flex-wrap items-center gap-0.5">
      <Button
        aria-label={insertLabel}
        className={cn(outputActionButtonClassName, insertState === 'failed' && 'text-destructive hover:text-destructive')}
        onClick={insertOutput}
        size="xs"
        title={insertLabel}
        type="button"
        variant="ghost"
      >
        {insertState === 'done' ? <Check aria-hidden="true" /> : <SquarePlus aria-hidden="true" />}
        <span>{insertLabel}</span>
      </Button>
      <Button
        aria-label={copyLabel}
        className={cn(outputActionButtonClassName, copyState === 'failed' && 'text-destructive hover:text-destructive')}
        onClick={() => void copyOutput()}
        size="xs"
        title={copyLabel}
        type="button"
        variant="ghost"
      >
        {copyState === 'done' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        <span>{copyLabel}</span>
      </Button>
    </div>
  )
}
