/** Render a localized Desktop startup failure into the framework-free boot document. */

/** Copy and diagnostic presented before the client application has mounted. */
export interface DesktopStartupFailureCopy {
  readonly title: string
  readonly summary: string
  readonly detail: string
  readonly nextStep: string
}

/** Build a self-contained renderer script that displays startup failure safely as text. */
export function desktopStartupFailureScript(copy: DesktopStartupFailureCopy): string {
  const payload = JSON.stringify(copy).replaceAll('<', '\\u003c')
  return `(() => {
    const copy = ${payload}
    const root = document.getElementById('root') ?? document.body
    if (!root) throw new Error('desktop startup failure: application root is unavailable')
    const page = document.createElement('main')
    page.setAttribute('role', 'alert')
    page.setAttribute('data-hua-startup-failure', '')
    page.tabIndex = -1
    page.style.cssText = 'box-sizing:border-box;display:grid;place-content:center;gap:16px;min-height:100%;padding:32px;background:Canvas;color:CanvasText;font:14px/1.5 system-ui,sans-serif'
    const heading = document.createElement('h1')
    heading.textContent = copy.title
    heading.style.cssText = 'margin:0;font-size:20px;line-height:1.4;font-weight:600'
    const summary = document.createElement('p')
    summary.textContent = copy.summary
    summary.style.margin = '0'
    const detail = document.createElement('pre')
    detail.textContent = copy.detail
    detail.style.cssText = 'box-sizing:border-box;max-width:min(720px,80vw);max-height:30vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;margin:0;padding:12px;border:1px solid GrayText;border-radius:8px;font:12px/1.5 ui-monospace,monospace'
    const next = document.createElement('p')
    next.textContent = copy.nextStep
    next.style.margin = '0'
    page.append(heading, summary)
    if (copy.detail) page.append(detail)
    if (copy.nextStep) page.append(next)
    root.replaceChildren(page)
    page.focus()
  })()`
}
