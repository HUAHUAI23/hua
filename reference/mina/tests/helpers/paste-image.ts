import type { Page } from '@playwright/test'

/** A real PNG file on a native paste event, without requiring the host's clipboard. */
export async function pasteImage(page: Page, options: { name?: string; type?: string; text?: string } = {}): Promise<boolean> {
  return page.evaluate(async ({ name = 'clipboard.png', type = 'image/png', text }) => {
    const canvas = document.createElement('canvas')
    canvas.width = 96
    canvas.height = 64
    canvas.getContext('2d')!.fillRect(0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!), 'image/png'))
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([blob], name, { type }))
    if (text !== undefined) clipboardData.setData('text/plain', text)
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })
    ;(document.activeElement ?? document.body).dispatchEvent(event)
    return event.defaultPrevented
  }, options)
}
