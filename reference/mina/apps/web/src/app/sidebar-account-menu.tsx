import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { AuthUser } from '@mina/contracts/modules/accounts'
import type { MinaLocale } from '@mina/i18n'
import { ArrowUpRight, BadgeCheck, ChevronsUpDown, Zap, HardDrive, LogOut, type LucideIcon } from 'lucide-react'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@mina/ui/components/dropdown-menu'
import { cn } from '@mina/ui/lib/utils'

import { MediaImage } from '../components/media/MediaImage'
import type { AccountAiNavigationPolicy } from '../features/account/domain/account-ai-navigation'
import { useBillingOverview } from '../features/account/hooks/use-account-queries'
import { getAccountMembership } from '../features/growth/api/growth.client'
import { growthKeys } from '../features/growth/api/growth-keys'
import { membershipSidebarLine } from '../features/growth/domain/membership-format'
import { formatBytes, usageToneClassName } from '../features/storage/domain/storage-domain'
import { useI18n } from './i18n-provider'

/**
 * A credit balance in the millions does not fit a sidebar column, and a
 * number cut off mid-digit reads as broken rather than as truncated.
 */
const compactNumber = (value: number, locale: MinaLocale): string =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 1, notation: 'compact' }).format(value)

const menuItemClassName = [
  'h-8 cursor-pointer rounded-md px-2 text-sm text-foreground-secondary',
  'hover:bg-accent hover:text-foreground focus:bg-accent focus:text-foreground',
].join(' ')

/** One line of the usage block: icon, words, and whatever sits on the right. The line is the link. */
function UsageLine({ to, icon: Icon, label, attention = false, title, children }: {
  to: '/account/membership' | '/account/billing' | '/account/storage'
  icon: LucideIcon
  label: string
  attention?: boolean
  title?: string
  children?: ReactNode
}) {
  return <Link to={to} {...(title ? { title } : {})}
    className="group flex h-8 min-w-0 items-center gap-2.5 rounded-sm px-2 transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
    <Icon aria-hidden="true" className={cn('size-4 shrink-0', attention ? 'text-warning' : 'text-muted-foreground group-hover:text-foreground-secondary')} />
    <span className={cn('min-w-0 truncate text-caption', attention ? 'text-foreground' : 'text-foreground-secondary group-hover:text-foreground')}>{label}</span>
    {children}
  </Link>
}

/**
 * The foot of the sidebar: where the account stands, then who is signed in. The usage block is one
 * quiet tonal panel — the membership on top with its one next step, the credit balance while the
 * platform's own AI is on, and storage as a bar that stays grey until space is nearly gone.
 */
export function SidebarAccountMenu({ user, displayName, initials, policy, byokEnabled, onLogout, showUsage = true }: {
  /** Workspace navigation only: the account settings list the same pages, and the console has no use for it. */
  showUsage?: boolean
  user: AuthUser | null
  displayName: string
  initials: string
  policy: AccountAiNavigationPolicy
  byokEnabled: boolean
  onLogout(): void
}) {
  const { locale, messages: m } = useI18n()
  const billing = useBillingOverview().data
  const showMembership = policy.usageCells.includes('membership')
  const membership = useQuery({
    queryKey: growthKeys.membership(),
    queryFn: getAccountMembership,
    enabled: showMembership && showUsage,
    staleTime: 60_000,
  }).data
  const line = showMembership && membership ? membershipSidebarLine(membership, Date.now(), m) : undefined
  const storage = billing?.storage
  const storagePercent = storage && storage.quotaBytes > 0 ? Math.min((storage.usedBytes / storage.quotaBytes) * 100, 100) : 0
  // Over the quota the number stops being a percentage: uploads and generations are blocked.
  const storageOver = Boolean(storage && storage.usedBytes > storage.quotaBytes)

  return <div className="mt-auto grid gap-3 max-lg:hidden">
    {showUsage ? <nav aria-label={m.settings_group_usage()} className="grid rounded-md bg-muted p-1">
      {line ? <UsageLine to="/account/membership" icon={BadgeCheck} label={line.label} attention={line.tone === 'attention'}>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {line.note ? <span className="text-xs tabular-nums text-warning">{line.note}</span> : null}
          {line.action ? <span className={cn('flex items-center gap-0.5 text-xs font-medium',
            line.tone === 'attention' ? 'text-foreground' : 'text-foreground-secondary group-hover:text-foreground')}>
            {line.action}<ArrowUpRight aria-hidden="true" className="size-3.5 transition-transform group-hover:translate-x-px group-hover:-translate-y-px" />
          </span> : null}
        </span>
      </UsageLine> : null}
      {policy.usageCells.includes('credits') ? <UsageLine to="/account/billing" icon={Zap} label={m.app_sidebar_credits_label()}>
        <span className="ml-auto shrink-0 text-xs tabular-nums text-foreground">{billing ? compactNumber(billing.creditBalance, locale) : '—'}</span>
      </UsageLine> : null}
      <UsageLine to="/account/storage" icon={HardDrive} label={m.app_sidebar_storage_label()}
        {...(storage ? { title: `${formatBytes(storage.usedBytes, locale)} / ${formatBytes(storage.quotaBytes, locale)}` } : {})}>
        <span aria-hidden="true" className="ml-1 h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-container-highest">
          <span className={cn('block h-full rounded-full transition-[width]', storagePercent >= 80 ? usageToneClassName(storagePercent) : 'bg-foreground-quaternary')}
            style={{ width: `${storagePercent}%` }} />
        </span>
        <span className={cn('w-8 shrink-0 text-right text-xs tabular-nums', storageOver ? 'font-medium text-destructive' : 'text-foreground')}>
          {storage ? storageOver ? m.app_sidebar_storage_over() : `${Math.round(storagePercent)}%` : '—'}
        </span>
      </UsageLine>
    </nav> : null}

    <div className="-mx-3 -mb-3 border-t border-border">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="flex h-11 w-full min-w-0 items-center gap-2.5 border-0 bg-transparent px-3 text-left text-foreground transition-colors outline-none hover:bg-sidebar-accent focus-visible:bg-sidebar-accent data-[state=open]:bg-sidebar-accent">
            <span aria-hidden="true" className="flex size-6 flex-none items-center justify-center overflow-hidden rounded-full bg-foreground text-caption font-medium text-background">
              {user?.avatarUpdatedAt ? <MediaImage alt="" className="size-full object-cover" fallback={initials || 'M'}
                source={{ type: 'account_avatar', avatarUpdatedAt: user.avatarUpdatedAt }} /> : initials || 'M'}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm">{displayName}</span>
            <ChevronsUpDown aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" alignOffset={8} className="w-[calc(var(--radix-dropdown-menu-trigger-width)_-_1rem)] p-1" side="top" sideOffset={6}>
          <DropdownMenuItem asChild className={menuItemClassName}><Link to="/account/profile">{m.account_menu_your_account()}</Link></DropdownMenuItem>
          {policy.showGrowth ? <DropdownMenuItem asChild className={menuItemClassName}><Link to="/account/membership">{m.account_menu_membership()}</Link></DropdownMenuItem> : null}
          {policy.showBilling ? <DropdownMenuItem asChild className={menuItemClassName}><Link to="/account/billing">{m.account_menu_billing()}</Link></DropdownMenuItem> : null}
          <DropdownMenuItem asChild className={menuItemClassName}><Link to="/account/storage">{m.account_menu_storage()}</Link></DropdownMenuItem>
          {byokEnabled ? <DropdownMenuItem asChild className={menuItemClassName}><Link to="/account/ai-credentials">{m.account_nav_ai_credentials()}</Link></DropdownMenuItem> : null}
          <DropdownMenuItem asChild className={menuItemClassName}><Link to="/account/agent">{m.account_menu_agent()}</Link></DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className={menuItemClassName} onSelect={onLogout}>
            <LogOut aria-hidden="true" size={15} />{m.app_sign_out()}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  </div>
}
