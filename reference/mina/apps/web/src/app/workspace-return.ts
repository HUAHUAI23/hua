/**
 * Where the workspace was last open, so a full-screen app (free chat) can return to it. The shell
 * unmounts while such an app owns the viewport, so the place is kept in the session.
 */
const KEY = 'mina.workspace.returnPath'
const FALLBACK = '/projects'

export const rememberWorkspacePath = (path: string): void => {
  try { sessionStorage.setItem(KEY, path) } catch { /* a blocked session store falls back to the default */ }
}

export const workspaceReturnPath = (): string => {
  try {
    const path = sessionStorage.getItem(KEY)
    return path && path.startsWith('/') && !path.startsWith('//') && !isFreeChatPath(path) ? path : FALLBACK
  } catch { return FALLBACK }
}

const isFreeChatPath = (path: string): boolean => path === '/chat' || path.startsWith('/chat/')
