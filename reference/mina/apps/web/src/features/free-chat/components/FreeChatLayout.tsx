import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import { Sheet, SheetContent, SheetTitle } from '@mina/ui/components/sheet'

import { useMessages } from '../../../app/i18n-provider'
import { useFreeChatAccountEvents } from '../api/use-free-chat-events'
import { ConversationSidebar } from './ConversationSidebar'

const SIDEBAR_KEY = 'mina.freeChat.sidebar'
const LAST_PATH_KEY = 'mina.freeChat.lastPath'

/** Where free chat was last open, for pages that step out of it (the prompt library) to return to. */
export const lastChatPath = (): string => {
  try {
    const path = sessionStorage.getItem(LAST_PATH_KEY)
    return path && /^\/chat(?:[/?]|$)/.test(path) && !/^\/chat\/presets(?:[/?]|$)/.test(path) ? path : '/chat'
  } catch { return '/chat' }
}

interface FreeChatLayoutState {
  sidebarOpen: boolean
  toggleSidebar(): void
}

const LayoutContext = createContext<FreeChatLayoutState>({ sidebarOpen: true, toggleSidebar: () => {} })
export const useFreeChatLayout = () => useContext(LayoutContext)

const readOpen = (): boolean => {
  try { return localStorage.getItem(SIDEBAR_KEY) !== 'closed' } catch { return true }
}

const isCompact = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches

/**
 * The free chat workspace (docs/design/free-chat/04 §2): a full-screen app with the conversation
 * list beside the open conversation. One account-level socket keeps every list and page live.
 */
export function FreeChatLayout() {
  useFreeChatAccountEvents()
  const m = useMessages()
  const navigate = useNavigate()
  const { href } = useLocation()
  const [open, setOpen] = useState(readOpen)

  useEffect(() => {
    try { sessionStorage.setItem(LAST_PATH_KEY, href) } catch { /* the library then returns to a new conversation */ }
  }, [href])
  const [drawer, setDrawer] = useState(false)

  // ⌘⇧O starts a new conversation from anywhere in free chat.
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault()
        void navigate({ to: '/chat' })
      }
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [navigate])

  const state = useMemo<FreeChatLayoutState>(() => ({
    sidebarOpen: open,
    toggleSidebar: () => {
      if (isCompact()) { setDrawer(value => !value); return }
      setOpen(value => {
        try { localStorage.setItem(SIDEBAR_KEY, value ? 'closed' : 'open') } catch { /* a private window keeps it for this visit */ }
        return !value
      })
    },
  }), [open])

  return <LayoutContext.Provider value={state}>
    <div className="flex h-dvh min-h-0 min-w-0 overflow-hidden bg-background text-foreground">
      {open ? <ConversationSidebar className="max-lg:hidden" onNavigate={() => undefined} /> : null}
      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetContent side="left" showCloseButton={false} className="w-72 gap-0 bg-sidebar p-0 lg:hidden">
          <SheetTitle className="sr-only">{m.free_chat_title()}</SheetTitle>
          <ConversationSidebar className="w-full border-r-0" onNavigate={() => setDrawer(false)} />
        </SheetContent>
      </Sheet>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Outlet />
      </main>
    </div>
  </LayoutContext.Provider>
}
