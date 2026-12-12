import type { AgentPromptPackage } from '@mina/contracts/modules/agent/prompt-package'
import { Check, CirclePause, Download, MoreHorizontal, Pencil, Plus, SquarePen, Trash2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@mina/ui/components/dropdown-menu'

import { useI18n } from '../../../../app/i18n-provider'
import { PromptPackageGeometry } from './PromptPackageGeometry'

/** The same card frame as a canvas on the projects board, so packages feel like things you own. */
const cardClassName = 'group relative flex min-w-0 flex-col rounded-xl border border-border bg-background p-2.5 transition-[border-color,box-shadow] hover:border-input hover:shadow-sm'
const newCardClassName = 'group flex min-w-0 flex-col overflow-hidden rounded-xl border border-border/80 bg-muted/15 p-2.5 text-left transition-[border-color,box-shadow,background-color] hover:border-foreground/25 hover:bg-muted/35 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50'
const previewClassName = 'relative flex aspect-[16/9] w-full items-center justify-center overflow-hidden rounded-md bg-muted'

export function PromptPackageCard({
  item,
  onActivate,
  onDelete,
  onDeactivate,
  onEdit,
  onEditInfo,
  onExport,
}: {
  item: AgentPromptPackage
  onActivate(id: string): void
  onDelete(id: string): void
  onDeactivate(id: string): void
  onEdit(id: string): void
  onEditInfo(id: string): void
  onExport(id: string): void
}) {
  const { messages: m } = useI18n()
  const market = item.market
  // A market package is read, never edited; a hidden one cannot even be read.
  const openLabel = market ? m.market_view_prompts() : item.isSystem ? m.prompt_package_view() : m.agent_settings_prompt_package_edit()
  const canOpen = !market || market.visibility === 'public'
  const meta = (market
    ? [m.market_package_by({ seller: market.sellerName }), market.visibility === 'hidden' ? m.market_hidden_hint() : undefined, market.usable ? undefined : m.market_package_unusable()]
    : [item.isSystem ? m.prompt_package_system_read_only() : undefined, m.agent_settings_prompt_package_modules_count({ count: item.moduleCount })])
    .filter(Boolean)
    .join(' · ')

  return (
    <article className={cardClassName}>
      <button
        aria-label={`${openLabel} ${item.name}`}
        className="block rounded-md focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
        disabled={!canOpen}
        onClick={() => onEdit(item.id)}
        type="button"
      >
        <div className={previewClassName}>
          <PromptPackageGeometry className="size-full" rows={item.moduleCount} />
          {item.isActive ? (
            <span className="absolute left-2.5 top-2.5 inline-flex h-6 items-center gap-1.5 rounded-full bg-background px-2 text-xs font-medium text-foreground ring-1 ring-border">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
              {m.agent_settings_prompt_package_active()}
            </span>
          ) : null}
        </div>
      </button>
      <div className="flex min-w-0 items-start justify-between gap-2 px-1 pb-1 pt-3.5">
        <button className="grid min-w-0 gap-1.5 text-left focus-visible:outline-none" onClick={() => onEdit(item.id)} tabIndex={-1} type="button">
          <h3 className="m-0 truncate text-sm leading-tight font-medium text-foreground">{item.name}</h3>
          <p className="m-0 truncate text-xs text-muted-foreground">{item.description || m.agent_settings_prompt_package_no_description()}</p>
          <p className="m-0 truncate text-xs text-foreground-quaternary">{meta}</p>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {!item.isActive && !item.isSystem && (!market || market.usable) ? (
            <Button className="h-7 px-2 text-xs" onClick={() => onActivate(item.id)} size="sm" type="button" variant="outline">
              {m.agent_settings_prompt_package_activate()}
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button aria-label={m.agent_settings_prompt_package_more_actions()} className="size-7 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground" size="icon-sm" type="button" variant="ghost">
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              {canOpen ? <DropdownMenuItem onClick={() => onEdit(item.id)}>
                <SquarePen aria-hidden className="size-4" />
                {openLabel}
              </DropdownMenuItem> : null}
              {!item.isSystem ? (
                item.isActive ? (
                  <DropdownMenuItem onClick={() => onDeactivate(item.id)}>
                    <CirclePause aria-hidden className="size-4" />
                    {m.prompt_package_deactivate()}
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem disabled={Boolean(market && !market.usable)} onClick={() => onActivate(item.id)}>
                    <Check aria-hidden className="size-4" />
                    {m.agent_settings_prompt_package_activate()}
                  </DropdownMenuItem>
                )
              ) : null}
              <DropdownMenuSeparator />
              {!market ? <DropdownMenuItem disabled={Boolean(item.isSystem)} onClick={() => onEditInfo(item.id)}>
                <Pencil aria-hidden className="size-4" />
                {m.agent_settings_prompt_package_edit_info()}
              </DropdownMenuItem> : null}
              {!market ? <DropdownMenuItem onClick={() => onExport(item.id)}>
                <Download aria-hidden className="size-4" />
                {m.agent_settings_prompt_package_export()}
              </DropdownMenuItem> : null}
              <DropdownMenuItem disabled={Boolean(item.isActive || item.isSystem)} onClick={() => onDelete(item.id)} variant="destructive">
                <Trash2 aria-hidden className="size-4" />
                {market ? m.market_package_remove() : m.agent_settings_prompt_package_delete()}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </article>
  )
}

/** The board's way in: an empty stack with the add mark, matching the new-canvas card. */
export function NewPromptPackageCard({ onClick }: { onClick(): void }) {
  const { messages: m } = useI18n()
  return (
    <button className={newCardClassName} onClick={onClick} type="button">
      <div className={previewClassName}>
        <PromptPackageGeometry className="size-full" variant="new" />
      </div>
      <div className="flex w-full items-center justify-between gap-3 px-1.5 py-3.5">
        <span className="grid gap-1">
          <span className="text-sm font-medium text-foreground">{m.agent_settings_prompt_package_create()}</span>
          <span className="text-xs text-muted-foreground">{m.prompt_package_new_card_hint()}</span>
        </span>
        <span className="grid size-7 shrink-0 place-items-center rounded-full border border-border bg-background text-muted-foreground transition-colors group-hover:bg-foreground group-hover:text-background">
          <Plus aria-hidden="true" size={15} strokeWidth={1.5} />
        </span>
      </div>
    </button>
  )
}
