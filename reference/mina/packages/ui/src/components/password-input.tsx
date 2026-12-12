"use client"

import * as React from "react"
import { Eye, EyeOff } from "lucide-react"

import { Button } from "#components/button"
import { Input } from "#components/input"
import { cn } from "#lib/utils"

type PasswordInputProps = Omit<React.ComponentProps<typeof Input>, "type"> & {
  visible: boolean
  onVisibleChange(visible: boolean): void
  toggleLabel: string
}

function PasswordInput({ className, disabled, visible, onVisibleChange, toggleLabel, ...props }: PasswordInputProps) {
  return (
    <span className="relative block min-w-0">
      <Input
        {...props}
        className={cn(className, "pr-10 [&::-ms-clear]:hidden [&::-ms-reveal]:hidden")}
        disabled={disabled}
        type={visible ? "text" : "password"}
      />
      <Button
        aria-label={toggleLabel}
        aria-pressed={visible}
        className="absolute top-1/2 right-0.5 -translate-y-1/2 text-muted-foreground"
        disabled={disabled}
        onClick={() => onVisibleChange(!visible)}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        {visible ? <EyeOff aria-hidden="true" size={16} /> : <Eye aria-hidden="true" size={16} />}
      </Button>
    </span>
  )
}

export { PasswordInput }
