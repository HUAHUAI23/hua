import { useRef, useState, type DragEvent } from 'react'
import type { FreeChatPack } from '@mina/contracts/modules/free-chat'
import { toast } from 'sonner'

import { useMessages } from '../../../../app/i18n-provider'
import { useMovePreset } from '../../api/use-move-preset'
import { canTransferPreset, parsePresetDrag, PRESET_DRAG_TYPE, type PresetDrag } from '../../domain/preset-transfer'
import { packName } from '../../domain/preset-label'

export function usePresetTransfer(packs: FreeChatPack[], beforeChange: () => Promise<boolean>) {
  const m = useMessages()
  const move = useMovePreset()
  const locked = useRef(false)
  const [dragging, setDragging] = useState<PresetDrag>()
  const [overPackId, setOverPackId] = useState<string>()
  const [movingToId, setMovingToId] = useState<string>()
  const [revealedPackId, setRevealedPackId] = useState<string>()

  const transfer = async (drag: PresetDrag, targetId: string) => {
    if (locked.current || !canTransferPreset(packs, drag, targetId)) return
    locked.current = true
    setMovingToId(targetId)
    try {
      if (!await beforeChange()) return
      await move.mutateAsync({ presetId: drag.presetId, packId: targetId })
      setRevealedPackId(targetId)
      const target = packs.find(pack => pack.id === targetId)!
      toast.success(m.free_chat_preset_moved({ pack: packName(target, m) }))
    } catch { /* The mutation reports transport failures and leaves the source row in place. */ }
    finally { locked.current = false; setMovingToId(undefined) }
  }

  return {
    movingToId, revealedPackId, overPackId,
    start: (event: DragEvent, presetId: string, packId: string) => {
      if (locked.current) { event.preventDefault(); return }
      const payload = { presetId, packId }
      event.dataTransfer.setData(PRESET_DRAG_TYPE, JSON.stringify(payload))
      event.dataTransfer.effectAllowed = 'move'
      setDragging(payload)
    },
    end: () => { setDragging(undefined); setOverPackId(undefined) },
    scroll: (event: DragEvent<HTMLElement>) => {
      if (!dragging) return
      const node = event.currentTarget
      const bounds = node.getBoundingClientRect()
      const edge = 40
      if (event.clientY < bounds.top + edge) node.scrollTop -= 18
      else if (event.clientY > bounds.bottom - edge) node.scrollTop += 18
    },
    targetProps: (packId: string) => ({
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!canTransferPreset(packs, dragging, packId) || locked.current) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        setOverPackId(packId)
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOverPackId(current => current === packId ? undefined : current)
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        const payload = parsePresetDrag(event.dataTransfer.getData(PRESET_DRAG_TYPE))
        if (!canTransferPreset(packs, payload, packId)) return
        event.preventDefault(); event.stopPropagation()
        setDragging(undefined); setOverPackId(undefined)
        if (payload) void transfer(payload, packId)
      },
    }),
  }
}

export type PresetTransfer = ReturnType<typeof usePresetTransfer>
