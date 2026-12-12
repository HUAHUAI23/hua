import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Check } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'

const popoverTriggerClassName = 'group flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium text-foreground hover:bg-accent transition-colors focus:outline-none'
const countOptions = [1, 2, 4] as const
const countCustomMin = 1
const countMenuContentClassName = 'min-w-20 rounded-md bg-surface-container-lowest p-1.5 text-foreground shadow-floating'
const countMenuItemClassName = 'flex items-center justify-center p-2.5 rounded-md text-caption hover:bg-accent cursor-pointer mb-0.5 last:mb-0 relative'
const countInputClassName = 'w-full min-w-0 cursor-text bg-transparent px-4 text-center text-caption text-foreground outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none'

/** The toolbar's image-count control: presets plus a typed custom value, capped per model. */
export function CountDropdownField({
  ariaLabel,
  max = 16,
  onChange,
  value,
}: {
  ariaLabel: string
  max?: number
  onChange(value: number): void
  value: unknown
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [dirty, setDirty] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const numericValue = typeof value === 'number' && Number.isFinite(value) ? value : countOptions[0]
  const presetValues = countOptions.slice(1)
  const customRowSelected = !presetValues.includes(numericValue as never)
  const customDisplayValue = customRowSelected ? numericValue : countOptions[0]

  useEffect(() => {
    if (!open) {
      return
    }
    setDraft(String(customDisplayValue))
    setDirty(false)
  }, [customDisplayValue, open])

  const commitDraft = (force = false) => {
    if (!force && !dirty) {
      return
    }
    const parsed = Number.parseInt(draft, 10)
    if (!Number.isFinite(parsed)) {
      setDraft(String(customDisplayValue))
      setDirty(false)
      return
    }
    const nextValue = Math.min(Math.max(parsed, countCustomMin), max)
    onChange(nextValue)
    setDraft(String(nextValue))
    setDirty(false)
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger className={popoverTriggerClassName} aria-label={ariaLabel}>
        <span className="min-w-[1ch] text-center">{numericValue}</span>
        <ChevronDown className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className={countMenuContentClassName} align="center" sideOffset={12}>
        <div
          className={countMenuItemClassName}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <input
            aria-label={ariaLabel}
            className={countInputClassName}
            inputMode="numeric"
            max={max}
            min={countCustomMin}
            onBlur={() => commitDraft()}
            onChange={(event) => {
              setDraft(event.target.value)
              setDirty(true)
            }}
            onFocus={(event) => event.currentTarget.select()}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Enter') {
                event.preventDefault()
                commitDraft(true)
                setOpen(false)
              }
              if (event.key === 'Escape') {
                setDraft(String(customDisplayValue))
                setDirty(false)
                setOpen(false)
              }
            }}
            ref={inputRef}
            step={1}
            type="number"
            value={draft}
          />
          {customRowSelected ? <Check className="absolute right-2 size-3" /> : null}
        </div>
        {presetValues.map((opt) => (
          <DropdownMenuItem
            key={opt}
            className={countMenuItemClassName}
            onClick={() => onChange(opt)}
          >
            <span>{opt}</span>
            {numericValue === opt ? <Check className="absolute right-2 size-3" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
