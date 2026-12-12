import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '@mina/ui/components/button'
import { FullscreenMediaViewer, type FullscreenMediaViewerItem } from '../../components/media/FullscreenMediaViewer'
import { bindMessages } from '../../lib/i18n-messages'
import '@mina/ui/globals.css'
import '../../app/styles.css'

const imageUrl = (width: number, height: number) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="seagreen"/><circle cx="${width / 2}" cy="${height / 2}" r="100" fill="ivory"/></svg>`)}`
const items: FullscreenMediaViewerItem[] = [
  { title: 'Landscape image', resource: { id: 'landscape', kind: 'image', index: 0, role: 'generated_image', url: imageUrl(1600, 900) } },
  { title: 'Portrait image', resource: { id: 'portrait', kind: 'image', index: 0, role: 'generated_image', url: imageUrl(600, 1600) } },
  { title: 'Video', resource: { id: 'video', kind: 'video', index: 0, role: 'reference_video', url: '/test-media.webm' } },
]
const messages = bindMessages(new URLSearchParams(location.search).has('zh') ? 'zh-Hans' : 'en')

function Harness() {
  const [item, setItem] = useState<FullscreenMediaViewerItem>()
  return <>
    {items.map(next => <Button key={next.resource.id} onClick={() => setItem(next)}>{next.title}</Button>)}
    <FullscreenMediaViewer item={item} messages={messages} onOpenChange={open => { if (!open) setItem(undefined) }} />
  </>
}

createRoot(document.getElementById('root')!).render(<Harness />)
