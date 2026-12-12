/** Workspace surfaces where operations promotions are useful and expected. */
export const isWorkspacePromotionPath = (pathname: string): boolean => {
  const path = pathname.replace(/\/$/, '') || '/'
  if (path === '/chat' || path.startsWith('/chat/') || path.startsWith('/chat_') || path === '/community' || path.startsWith('/community/') || path.startsWith('/account') || path.startsWith('/admin') || path === '/login') return false
  return path === '/projects' || path.startsWith('/projects/')
    || path.startsWith('/projects_/')
    || path === '/assets' || path.startsWith('/assets/')
    || path === '/market' || path.startsWith('/market/')
    || path === '/script' || path.startsWith('/script/')
    || path.startsWith('/script_/')
    || path === '/studio' || path.startsWith('/studio/')
    || path.startsWith('/studio_/')
    || path === '/canvas' || path.startsWith('/canvas/')
}

export const cooldownMs = (value: '3h' | '6h' | '1d'): number => value === '3h' ? 3 * 60 * 60_000 : value === '6h' ? 6 * 60 * 60_000 : 24 * 60 * 60_000
