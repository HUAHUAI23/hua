/** Self-contained, script-free Computer Use controls for the independent Desktop window. */
import { formatDesktopMessage, type DesktopLocale } from './locale.ts'

function escapeText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/**
 * Main intercepts the only link before navigation. No preload or page IPC is needed.
 * @param locale Current shell language.
 * @param names Active applications in dispatch order.
 * @param shortcut Registered shortcut label, absent when registration failed.
 * @returns Local HTML with untrusted application names treated as text.
 */
export function cuaWindowDocument(locale: DesktopLocale, names: string[], shortcut: string | undefined): string {
  const { messages } = locale
  const label = escapeText(formatDesktopMessage(messages.cuaOperating, { app: names.join(', ') }))
  const stop = names.length > 1 ? messages.cuaStopAll : messages.cuaStop
  return `<!doctype html><html lang="${locale.id}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>${label}</title>
<style>
:root { color-scheme: light dark; font: 13px/1.4 system-ui, sans-serif; user-select: none }
body { margin: 0; padding: 0 14px 0 18px; height: 100vh; background: Canvas; color: CanvasText;
  display: flex; align-items: center; gap: 12px; -webkit-app-region: drag }
main { flex: 1; min-width: 0 }
div { font-weight: 500; overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
aside { margin-top: 4px; opacity: .75 }
a { -webkit-app-region: no-drag; display: flex; align-items: center; gap: 8px; padding: 8px 14px;
  background: light-dark(#b42318, #ffb4a9); color: light-dark(white, #590b07); text-decoration: none;
  border-radius: 8px; font-weight: 500; white-space: nowrap }
a::before { content: ''; width: 9px; height: 9px; border-radius: 2px; background: currentColor }
a:hover { filter: brightness(.92) }
a:active { filter: brightness(.84) }
a:focus-visible { outline: 2px solid Highlight; outline-offset: 3px }
</style></head>
<body><main><div title="${label}">${label}</div><aside>${escapeText(shortcut ?? messages.cuaShortcutUnavailable)}</aside></main>
<a href="about:blank" target="_blank" role="button">${escapeText(stop)}</a></body></html>`
}
