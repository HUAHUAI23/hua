import { useState, type DragEvent } from 'react'

/**
 * Reorder a list by dragging its rows; the new order shows at once and is saved on drop.
 * Keyboard users reorder from the row menu instead.
 */
export function useDragOrder(ids: readonly string[], save: (ids: string[]) => Promise<unknown>) {
  const [dragging, setDragging] = useState<string>()
  const [over, setOver] = useState<string>()
  const [local, setLocal] = useState<string[]>()
  const order = local && local.length === ids.length && local.every(id => ids.includes(id)) ? local : [...ids]
  const commit = (next: string[]) => { setLocal(next); void save(next).finally(() => setLocal(undefined)) }
  return {
    over,
    canMove: (id: string, delta: -1 | 1) => { const index = order.indexOf(id) + delta; return index >= 0 && index < order.length },
    move: (id: string, delta: -1 | 1) => {
      const index = order.indexOf(id)
      const target = index + delta
      if (index < 0 || target < 0 || target >= order.length) return
      const next = [...order]
      next.splice(index, 1)
      next.splice(target, 0, id)
      commit(next)
    },
    ordered: <T,>(items: readonly T[], idOf: (item: T) => string): T[] => [...items].sort((left, right) => order.indexOf(idOf(left)) - order.indexOf(idOf(right))),
    itemProps: (id: string) => ({
      draggable: true,
      onDragStart: (event: DragEvent) => { setDragging(id); event.dataTransfer.effectAllowed = 'move' },
      onDragOver: (event: DragEvent) => { if (dragging) { event.preventDefault(); setOver(id) } },
      onDragLeave: () => setOver(current => current === id ? undefined : current),
      onDragEnd: () => { setDragging(undefined); setOver(undefined) },
      onDrop: (event: DragEvent) => {
        event.preventDefault()
        if (!dragging || dragging === id) { setOver(undefined); return }
        const next = order.filter(item => item !== dragging)
        // Use the original target index so a downward drop moves past that row.
        next.splice(order.indexOf(id), 0, dragging)
        setDragging(undefined); setOver(undefined)
        commit(next)
      },
    }),
  }
}
