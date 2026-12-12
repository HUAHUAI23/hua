import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, ArrowUpRight, Bot, ChevronRight, Search, Clapperboard, FilePenLine, Library, SquareStack, Settings, PanelLeft, UserRound, KeyRound, HardDrive, Wallet, MessageSquare, MessagesSquare, Settings2, Users, ListChecks, BookMarked,
  ShieldCheck, ShieldOff, Layers2, Server, Tag, ToggleLeft, Globe, Gauge, BadgeCheck, Gift, Megaphone, Hourglass, ReceiptText, CreditCard, ChartNoAxesCombined, UsersRound, Palette, Store, ShoppingBag, PackageOpen, Flag, ClipboardCheck, Zap, Tags, QrCode, Newspaper, BrainCircuit, Images, FileText, Rocket, MessageSquareText, LifeBuoy, type LucideIcon } from 'lucide-react'
import { Command, CommandDialog, CommandInput, CommandList, CommandGroup, CommandItem, CommandEmpty } from '@mina/ui/components/command'
import { cn } from '@mina/ui/lib/utils'
import type { AdminAccess } from '../features/admin/domain/admin-access'
import { adminHomePath } from '../features/admin/domain/admin-access'
import type { WebMessages } from '../lib/i18n-messages'
import { BrandWordmark } from './brand-wordmark'

/** `external` opens in a new tab (a page outside the workspace); `alert` marks something to look at. */
type NavigationItem = { icon: LucideIcon; label: string; to: string; external?: boolean; alert?: boolean }
type NavigationSection = { label: string; items: NavigationItem[] }
interface NavigationProps { m: WebMessages; pathname: string; onBack(): void; onQuickJump?(): void }

/** Account and administration intentionally share the same rail, rhythm and active state. */
function SettingsNavigation({ m, pathname, onBack, title, sections, onQuickJump, children }: NavigationProps & { title: string; sections?: NavigationSection[]; children?: ReactNode }) {
  return <div className="flex min-h-0 flex-col">
    <button className="mb-3 flex h-8 w-fit items-center gap-2 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring max-lg:mb-2" onClick={onBack} type="button">
      <ArrowLeft aria-hidden="true" size={16} />{m.admin_back_to_workspace()}
    </button>
    <p className="m-0 mb-3 px-2 text-sm font-semibold max-lg:hidden">{title}</p>
    {onQuickJump ? <QuickJumpButton m={m} onClick={onQuickJump} /> : null}
    {children ?? <NavigationSections title={title} pathname={pathname} sections={sections ?? []} />}
  </div>
}

function NavigationSections({ title, pathname, sections }: { title: string; pathname: string; sections: NavigationSection[] }) {
  return <nav aria-label={title} className="flex gap-1 overflow-x-auto pb-1 lg:grid lg:gap-4 lg:overflow-x-hidden lg:overflow-y-auto">
      {sections.filter(section => section.items.length).map(section => <div key={section.label} className="contents lg:grid lg:gap-0.5">
        <p className="m-0 mb-1 px-2 text-micro font-medium text-muted-foreground max-lg:hidden">{section.label}</p>
        {section.items.map(({ icon: ItemIcon, label, to, external, alert }) => {
          const itemClassName = 'relative flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring'
          const content = <><ItemIcon aria-hidden="true" size={16} className="shrink-0 text-muted-foreground" /><span className="whitespace-nowrap">{label}</span>
            {alert ? <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" /> : null}</>
          if (external) return <a key={to} href={to} target="_blank" rel="noopener noreferrer" className={cn(itemClassName, 'group text-foreground-secondary hover:bg-accent hover:text-foreground')}>
            {content}<ArrowUpRight aria-hidden="true" size={12} className="ml-auto shrink-0 text-muted-foreground max-lg:ml-0" />
          </a>
          const active = pathname === to || pathname.startsWith(`${to}/`)
          return <Link key={to} to={to} aria-current={active ? 'page' : undefined} className={cn(itemClassName, active ? 'bg-accent font-medium text-foreground' : 'text-foreground-secondary hover:bg-accent hover:text-foreground')}>
            {content}
          </Link>
        })}
      </div>)}
    </nav>
}

/**
 * The administration area in two blocks by who runs it: operations (growth, the creative market,
 * content) for operators and administrators, and the system (accounts, AI, platform security) for
 * administrators only. Each group folds; its pages carry no icons of their own.
 */
type AdminGroup = { id: string; label: string; icon: LucideIcon; scope: keyof AdminAccess; items: NavigationItem[] }
const adminGroups = (m: WebMessages, access: AdminAccess, alerts: AdminAlerts = {}): AdminGroup[] => ([
  { id: 'growth', label: m.admin_nav_group_growth(), icon: ChartNoAxesCombined, scope: 'operate', items: [
    { icon: ChartNoAxesCombined, label: m.growth_workspace_title(), to: '/admin/orders' },
    { icon: UsersRound, label: m.user_activity_nav(), to: '/admin/user-activity' },
    { icon: BadgeCheck, label: m.growth_admin_tiers_title(), to: '/admin/membership' },
    { icon: Hourglass, label: m.membership_access_title(), to: '/admin/membership-access' },
    ...(access.administer ? [{ icon: Gift, label: m.membership_import_title(), to: '/admin/membership-import' }] : []),
    ...(access.administer ? [{ icon: QrCode, label: m.admin_voucher_title(), to: '/admin/vouchers' }] : []),
    { icon: Gift, label: m.growth_admin_policy_title(), to: '/admin/invite-policy' },
    { icon: Megaphone, label: m.growth_admin_switch_title(), to: '/admin/growth' },
    { icon: Zap, label: m.admin_credit_top_up_title(), to: '/admin/credit-top-up' },
    { icon: Images, label: m.workspace_promo_admin_title(), to: '/admin/workspace-promotions' },
  ] },
  { id: 'market', label: m.admin_nav_group_market(), icon: Store, scope: 'operate', items: [
    { icon: ClipboardCheck, label: m.admin_market_review_title(), to: '/admin/market/review' },
    { icon: PackageOpen, label: m.admin_market_listings_title(), to: '/admin/market/listings' },
    { icon: Flag, label: m.admin_market_reports_title(), to: '/admin/market/reports' },
    { icon: ReceiptText, label: m.admin_market_orders_title(), to: '/admin/market/orders' },
    { icon: Tags, label: m.admin_market_tags_title(), to: '/admin/market/tags' },
    { icon: ChartNoAxesCombined, label: m.admin_market_analytics_title(), to: '/admin/market/analytics' },
    { icon: Settings2, label: m.admin_market_settings_title(), to: '/admin/market/settings' },
  ] },
  { id: 'content', label: m.admin_nav_group_content(), icon: Newspaper, scope: 'operate', items: [
    { icon: QrCode, label: m.community_admin_title(), to: '/admin/community', ...(alerts.community ? { alert: true } : {}) },
    { icon: Palette, label: m.admin_nav_style_library(), to: '/admin/style-library' },
    { icon: BookMarked, label: m.admin_packs_title(), to: '/admin/packs' },
    { icon: FileText, label: m.help_admin_articles_title(), to: '/admin/help-articles' },
    { icon: Rocket, label: m.help_admin_releases_title(), to: '/admin/help-releases' },
    { icon: MessageSquareText, label: m.help_admin_feedback_title(), to: '/admin/help-feedback' },
  ] },
  { id: 'accounts', label: m.admin_nav_group_accounts(), icon: Users, scope: 'administer', items: [
    { icon: Users, label: m.admin_nav_users(), to: '/admin/users' },
    { icon: ShieldOff, label: m.admin_nav_blacklist(), to: '/admin/blacklist' },
    { icon: Wallet, label: m.admin_nav_billing(), to: '/admin/billing' },
    { icon: HardDrive, label: m.admin_nav_storage(), to: '/admin/storage' },
    { icon: ListChecks, label: m.admin_nav_tasks(), to: '/admin/tasks' },
  ] },
  { id: 'ai', label: m.admin_nav_group_ai(), icon: BrainCircuit, scope: 'administer', items: [
    { icon: Server, label: m.admin_system_title(), to: '/admin/ai-services' },
    { icon: Tag, label: m.admin_nav_pricing(), to: '/admin/pricing' },
    { icon: ToggleLeft, label: m.platform_ai_title(), to: '/admin/ai-policy' },
    { icon: Gauge, label: m.admin_runtime_title(), to: '/admin/runtime-tuning' },
    { icon: Library, label: m.knowledge_title(), to: '/admin/knowledge' },
    { icon: LifeBuoy, label: m.help_admin_settings_title(), to: '/admin/help-settings' },
  ] },
  { id: 'platform', label: m.admin_nav_group_platform(), icon: ShieldCheck, scope: 'administer', items: [
    { icon: CreditCard, label: m.payment_methods_title(), to: '/admin/payments' },
    { icon: ShieldCheck, label: m.admin_auth_title(), to: '/admin/auth' },
    { icon: Globe, label: m.admin_browser_access_title(), to: '/admin/browser-access' },
  ] },
] satisfies AdminGroup[]).filter(group => access[group.scope])

const isActive = (pathname: string, to: string) => pathname === to || pathname.startsWith(`${to}/`)
const EXPANDED_KEY = 'mina.admin.nav.expanded'
const readExpanded = (): string[] => {
  try { const value = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '[]'); return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [] } catch { return [] }
}

/**
 * Groups start folded; the group holding the current page opens by itself, and the ones a person
 * opened stay open in this browser. A folded group with something to look at shows a dot.
 */
function AdminNavigationGroups({ m, pathname, groups, onQuickJump }: { m: WebMessages; pathname: string; groups: AdminGroup[]; onQuickJump?(): void }) {
  const activeGroup = groups.find(group => group.items.some(item => isActive(pathname, item.to)))
  const [expanded, setExpanded] = useState<string[]>(() => [...new Set([...readExpanded(), ...(activeGroup ? [activeGroup.id] : [])])])
  useEffect(() => {
    if (activeGroup) setExpanded(current => current.includes(activeGroup.id) ? current : [...current, activeGroup.id])
  }, [activeGroup?.id])
  useEffect(() => {
    try { localStorage.setItem(EXPANDED_KEY, JSON.stringify(expanded)) } catch { /* A per-browser convenience only. */ }
  }, [expanded])
  const toggle = (id: string) => setExpanded(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
  const label = m.admin_nav_label()

  return <>
    {/* Phones: the current group's pages in one row, after a chip that opens quick jump for the rest. */}
    <nav aria-label={label} className="flex gap-1 overflow-x-auto pb-1 lg:hidden">
      {onQuickJump ? <button type="button" onClick={onQuickJump} className="flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-muted px-2.5 text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring">
        {(activeGroup ?? groups[0])?.label}<ChevronRight aria-hidden="true" size={14} className="rotate-90 text-muted-foreground" />
      </button> : null}
      {(activeGroup ?? groups[0])?.items.map(item => <AdminPageLink key={item.to} item={item} pathname={pathname} compact />)}
    </nav>
    <nav aria-label={label} className="grid min-h-0 content-start gap-0.5 overflow-y-auto max-lg:hidden">
      {groups.map((group, index) => {
        const open = expanded.includes(group.id)
        const current = activeGroup?.id === group.id
        const pending = !open && group.items.some(item => item.alert)
        const GroupIcon = group.icon
        return <div key={group.id} className="grid gap-0.5">
          {/* The two blocks part on a hairline: operations above, the system below. */}
          {index > 0 && group.scope !== groups[index - 1]!.scope ? <div aria-hidden="true" className="mx-2 my-2 h-px bg-border-subtle" /> : null}
          <button type="button" aria-expanded={open} aria-controls={`admin-nav-${group.id}`} onClick={() => toggle(group.id)}
            className={cn('flex h-8 items-center gap-2.5 rounded-md px-2 text-left text-sm transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
              current ? 'font-medium text-foreground' : 'text-foreground-secondary')}>
            <GroupIcon aria-hidden="true" size={16} className={cn('shrink-0', current ? 'text-foreground' : 'text-muted-foreground')} />
            <span className="min-w-0 flex-1 truncate">{group.label}</span>
            {pending ? <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" /> : null}
            <ChevronRight aria-hidden="true" size={14} className={cn('shrink-0 text-foreground-quaternary transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
          </button>
          {/* The pages hang from a hairline under the group's icon, as a work process's steps do. */}
          {open ? <div id={`admin-nav-${group.id}`} className="mb-1 ml-4 grid gap-0.5 border-l border-border pl-1.5">
            {group.items.map(item => <AdminPageLink key={item.to} item={item} pathname={pathname} />)}
          </div> : null}
        </div>
      })}
    </nav>
  </>
}

/**
 * A page inside a group: its words line up with the group's, no icon of its own. In the rail the
 * current page marks the group's hairline in ink rather than sitting on a block; the phone row,
 * which has no hairline, keeps the block.
 */
function AdminPageLink({ item, pathname, compact = false }: { item: NavigationItem; pathname: string; compact?: boolean }) {
  const active = isActive(pathname, item.to)
  return <Link to={item.to} aria-current={active ? 'page' : undefined}
    className={cn('relative flex h-8 shrink-0 items-center gap-2 rounded-md pr-2 text-sm whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring',
      compact ? 'pl-2.5' : 'pl-2.75',
      active && !compact && 'before:absolute before:inset-y-2 before:-left-2 before:w-0.5 before:bg-foreground',
      active ? cn('font-medium text-foreground', compact && 'bg-accent') : 'text-foreground-secondary hover:bg-accent hover:text-foreground')}>
    <span className="min-w-0 truncate">{item.label}</span>
    {item.alert ? <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" /> : null}
  </Link>
}
interface NavigationVisibility { showBilling: boolean; showCredentials: boolean; showGrowth: boolean; showMarket: boolean }
/** Administration pages that need a look, marked in the rail. */
export interface AdminAlerts { community?: boolean }
const accountSections = (m: WebMessages, visibility: NavigationVisibility): NavigationSection[] => [
  { label: m.settings_group_account(), items: [
    { icon: UserRound, label: m.account_nav_profile(), to: '/account/profile' },
    { icon: KeyRound, label: m.account_nav_password(), to: '/account/password' },
  ] },
  { label: m.settings_group_usage(), items: [
    { icon: HardDrive, label: m.account_nav_storage(), to: '/account/storage' },
    ...(visibility.showBilling ? [{ icon: Wallet, label: m.account_nav_billing(), to: '/account/billing' }] : []),
    // Shown only while growth is on; membership governs work on the account's own keys.
    ...(visibility.showGrowth ? [
      { icon: BadgeCheck, label: m.growth_membership_title(), to: '/account/membership' },
      { icon: QrCode, label: m.voucher_nav(), to: '/account/vouchers' },
      { icon: ReceiptText, label: m.membership_orders_page_title(), to: '/account/orders' },
      { icon: Gift, label: m.growth_invites_title(), to: '/account/invites' },
    ] : []),
  ] },
  ...(visibility.showMarket ? [{ label: m.account_nav_group_market(), items: [
    { icon: ShoppingBag, label: m.market_purchases_title(), to: '/account/market/purchases' },
    { icon: Store, label: m.market_seller_title(), to: '/account/market/listings' },
    { icon: Flag, label: m.market_reports_title(), to: '/account/market/reports' },
  ] }] : []),
  { label: m.settings_group_preferences(), items: [
    ...(visibility.showCredentials ? [{ icon: Layers2, label: m.account_nav_ai_credentials(), to: '/account/ai-credentials' }] : []),
    { icon: MessageSquare, label: m.account_nav_agent(), to: '/account/agent' },
    { icon: Settings2, label: m.account_nav_settings(), to: '/account/settings' },
  ] },
]
const workspaceSections = (m: WebMessages, access: AdminAccess | undefined, market = false, community = false): NavigationSection[] => [
  { label: m.nav_creation(), items: [
    { icon: Bot, label: m.app_nav_agents(), to: '/agents' },
    { icon: FilePenLine, label: m.app_nav_script_workbench(), to: '/script' },
    { icon: Clapperboard, label: m.app_nav_series_studio(), to: '/studio' },
    { icon: SquareStack, label: m.app_nav_projects(), to: '/projects' },
    { icon: MessagesSquare, label: m.app_nav_free_chat(), to: '/chat' },
  ] },
  { label: m.nav_resources(), items: [
    { icon: Library, label: m.app_nav_asset_hub(), to: '/assets' },
  ] },
  // The market and the community: where creators meet. Each shows only while it has something to offer.
  { label: m.nav_discover(), items: [
    ...(market ? [{ icon: Store, label: m.market_title(), to: '/market' }] : []),
    ...(community ? [{ icon: UsersRound, label: m.community_nav(), to: '/community', external: true }] : []),
  ] },
  { label: m.nav_management(), items: [
    { icon: Settings, label: m.account_nav_label(), to: '/account/profile' },
    ...(access?.operate ? [{ icon: PanelLeft, label: m.admin_nav_label(), to: adminHomePath(access) }] : []),
  ] },
]

const isApplePlatform = () => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent)

/** The shortcut is set in the interface's own type, and only the one this keyboard uses. */
function QuickJumpButton({ m, onClick }: { m: WebMessages; onClick(): void }) {
  return <button type="button" onClick={onClick} className="mb-4 flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none max-lg:mb-2"><Search size={16} aria-hidden="true" /><span>{m.nav_quick_jump()}</span><kbd className="ml-auto font-sans text-micro text-muted-foreground max-lg:hidden">{isApplePlatform() ? '⌘K' : 'Ctrl K'}</kbd></button>
}
export function AdminNavigation({ access, alerts, ...props }: NavigationProps & { access: AdminAccess; alerts?: AdminAlerts }) {
  return <SettingsNavigation {...props} title={props.m.admin_nav_label()}>
    <AdminNavigationGroups m={props.m} pathname={props.pathname} groups={adminGroups(props.m, access, alerts)} {...(props.onQuickJump ? { onQuickJump: props.onQuickJump } : {})} />
  </SettingsNavigation>
}
export function AccountNavigation(props: NavigationProps & NavigationVisibility) {
  return <SettingsNavigation {...props} title={props.m.account_nav_label()} sections={accountSections(props.m, props)} />
}
export function WorkspaceNavigation({ m, pathname, access, showMarket = false, showCommunity = false, onQuickJump }: { m: WebMessages; pathname: string; access: AdminAccess; showMarket?: boolean; showCommunity?: boolean; onQuickJump(): void }) {
  return <div className="flex min-h-0 flex-col"><div className="mb-3 flex h-8 items-center justify-between px-2 max-lg:hidden"><BrandWordmark variant="workspace" /><span className="text-xs text-muted-foreground">{m.nav_workspace()}</span></div><QuickJumpButton m={m} onClick={onQuickJump} /><NavigationSections title={m.app_nav_label()} pathname={pathname} sections={workspaceSections(m, access, showMarket, showCommunity)} /></div>
}
export function QuickNavigationDialog({ m, access, showBilling, showCredentials, showGrowth, showMarket, showCommunity = false, open, onOpenChange }: NavigationVisibility & { m: WebMessages; access: AdminAccess; showCommunity?: boolean; open: boolean; onOpenChange(value: boolean): void }) {
  const navigate = useNavigate(); const [search, setSearch] = useState('')
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !(event.target instanceof HTMLElement && (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)))) { event.preventDefault(); onOpenChange(true) }
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [onOpenChange])
  const groups = [
    { label: m.nav_workspace(), items: workspaceSections(m, undefined, showMarket, showCommunity).flatMap(section => section.items).filter(item => !item.to.startsWith('/account/')) },
    { label: m.account_nav_label(), items: accountSections(m, { showBilling, showCredentials, showGrowth, showMarket }).flatMap(section => section.items) },
    // Folding is a rail affordance: quick jump lists every page this person may open, by group.
    ...adminGroups(m, access).map(group => ({ label: `${m.admin_nav_label()} · ${group.label}`, items: group.items })),
  ]
  return <CommandDialog open={open} onOpenChange={value => { onOpenChange(value); if (!value) setSearch('') }} title={m.nav_quick_jump()} description={m.nav_search_placeholder()} showCloseButton>
    <Command>
    <CommandInput value={search} onValueChange={setSearch} placeholder={m.nav_search_placeholder()} />
    <CommandList><CommandEmpty>{m.nav_search_empty()}</CommandEmpty>{groups.map(group => <CommandGroup heading={group.label} key={group.label}>{group.items.map(item => <CommandItem value={`${group.label} ${item.label} ${item.to}`} key={item.to} onSelect={() => { onOpenChange(false); setSearch(''); if (item.external) window.open(item.to, '_blank', 'noopener'); else void navigate({ to: item.to }) }}>{item.label}</CommandItem>)}</CommandGroup>)}</CommandList>
    </Command>
  </CommandDialog>
}
