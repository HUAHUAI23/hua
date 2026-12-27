/** Sidebar shortcut to the account section supplied by this plugin. */
import { IconUserOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SidebarFooterActionOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import css from './account.module.css'

interface AccountActionProps extends SidebarFooterActionOwnerProps {
  label: () => string
  openAccount: () => void
}

/**
 * @param props - Sidebar presentation and localized account action.
 * @returns The account settings shortcut, with a tooltip on the icon rail.
 */
export function AccountAction({ wide, label: getLabel, openAccount }: AccountActionProps) {
  const label = getLabel()
  return (
    <Tooltip label={label} disabled={wide} side="right">
      <button type="button" className={css.accountAction} data-rail={!wide || undefined} aria-label={label} aria-haspopup="dialog" onClick={openAccount}>
        <IconUserOutlineRegular size={wide ? 16 : 18} />
        {wide && <span>{label}</span>}
      </button>
    </Tooltip>
  )
}
