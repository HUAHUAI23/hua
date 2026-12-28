/** Creation action in the Plugins page's Add plugin menu. */
import { useCallback } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { IconPlusOutlineRegular, MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Navigation supplied by the plugin. */
export interface CreatePluginMenuItemInjected {
  /** Start a creation draft without sending it. */
  readonly createPlugin: () => void
}

type CreatePluginMenuItemProps = PropsRuntime<'plugins.add.actions'>
  & PropsLocale<'entryCustomization'> & InjectFace<CreatePluginMenuItemInjected>

/**
 * Close the Add plugin menu, then open a creation draft.
 * @param props - Menu dismissal, the draft action, and localized copy.
 * @returns the menu row.
 */
export function CreatePluginMenuItem({ onDismiss, createPlugin, t }: CreatePluginMenuItemProps) {
  const create = useCallback((): void => { onDismiss(); createPlugin() }, [createPlugin, onDismiss])
  return <MenuItemButton icon={<IconPlusOutlineRegular size={14} />} onSelect={create}>{t('create')}</MenuItemButton>
}
