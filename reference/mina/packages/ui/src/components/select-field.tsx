"use client"

import * as React from "react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "#components/select"
import { cn } from "#lib/utils"

export interface SelectFieldOption {
  value: string
  label: React.ReactNode
  disabled?: boolean | undefined
}

type SelectFieldProps = Omit<React.ComponentProps<typeof SelectTrigger>, "children" | "value" | "defaultValue" | "onChange"> & {
  options: readonly SelectFieldOption[]
  value?: string | undefined
  defaultValue?: string | undefined
  onValueChange?(value: string): void
  name?: string | undefined
  required?: boolean | undefined
  placeholder?: React.ReactNode
}

/** A data-driven field using the shared Select, including an optional empty choice. */
function SelectField({ options, value, defaultValue, onValueChange, name, required, disabled, placeholder, className, ...props }: SelectFieldProps) {
  const [internalValue, setInternalValue] = React.useState(defaultValue ?? "")
  const selectedValue = value ?? internalValue
  // Radix reserves "" for a placeholder. Prefix every option so an explicit
  // empty choice (e.g. "All folders") stays selectable without ID collisions.
  const encodedValue = options.some(option => option.value === selectedValue) ? `option:${selectedValue}` : ""
  return (
    <Select
      value={encodedValue}
      onValueChange={next => {
        // Every real choice carries the prefix. Inside a <form>, Radix's hidden native <select> reports
        // "" when the current value has no option yet (options still loading); passing that on would
        // overwrite a saved value with an empty one.
        if (!next.startsWith("option:")) return
        const decoded = next.slice("option:".length)
        setInternalValue(decoded)
        onValueChange?.(decoded)
      }}
      disabled={disabled ?? false}
      required={required ?? false}
    >
      {name ? <input type="hidden" name={name} value={selectedValue} disabled={disabled} /> : null}
      <SelectTrigger className={cn("w-full", className)} data-value={selectedValue} {...props}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        {/* data-value exposes the raw value (Radix keeps it internal), so a choice can be found by what it means, not how it reads. */}
        {options.map(option => <SelectItem key={option.value} value={`option:${option.value}`} data-value={option.value} disabled={option.disabled ?? false}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

export { SelectField }
