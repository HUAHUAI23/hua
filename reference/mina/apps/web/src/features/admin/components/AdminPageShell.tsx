import type { PropsWithChildren, ReactNode } from 'react'

import { useI18n } from '../../../app/i18n-provider'
import type { AdminAccess } from '../domain/admin-access'
import { useAdminAccess } from '../hooks/use-admin-access'

interface AdminPageShellProps extends PropsWithChildren {
  description?: string
  title: string
  actions?: ReactNode
  visibleTitle?: boolean
  hideTitle?: boolean
  /** Who may open the page: operations pages are for operators too; the rest for administrators. */
  access?: keyof AdminAccess
}

/**
 * The frame every administration screen sits in, including the role check.
 * The rail entry is already hidden from non-administrators, but the routes are
 * reachable by URL, so the guard lives with the page rather than with the nav.
 */
export function AdminPageShell({ children, description, title, actions, visibleTitle = false, hideTitle = false, access = 'administer' }: AdminPageShellProps) {
  const { messages: m } = useI18n()
  const allowed = useAdminAccess()[access]

  if (!allowed) {
    return (
      <div className="grid h-full place-items-center p-6">
        <p className="m-0 text-sm text-destructive">{m.admin_access_required()}</p>
      </div>
    )
  }

  return (
    <div className="h-full min-h-0 min-w-0 overflow-y-auto bg-surface-container-lowest px-6 py-5 [scrollbar-gutter:stable] max-md:px-4 max-md:py-4">
      <section className="grid w-full max-w-7xl gap-5 pb-10">
        {/* The rail already names the page, so it opens straight on its work; the title and the
            one-line summary stay for assistive technology. Page-level actions sit at the top right. */}
        {!hideTitle ? <h1 className={visibleTitle ? 'm-0 text-xl font-semibold leading-7 tracking-normal' : 'sr-only'}>{title}</h1> : null}
        {description ? <p className="sr-only">{description}</p> : null}
        {actions ? <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div> : null}
        {children}
      </section>
    </div>
  )
}
