import { Images } from 'lucide-react'
import { MediaImage } from './MediaImage'

/** Missing and unavailable previews share the same stable card layout. */
export function StyleLibraryImage({ src, className = 'size-full object-cover' }: { src?: string | undefined; className?: string }) {
  return <MediaImage
    key={src}
    alt=""
    className={className}
    source={{ type: 'url', url: src }}
    loading="lazy"
    referrerPolicy="no-referrer"
    fallback={<div data-testid="style-image-placeholder" className="grid size-full place-items-center text-muted-foreground"><Images aria-hidden className="size-5" /></div>}
  />
}
