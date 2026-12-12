import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

/**
 * `text-micro` and `text-caption` are font sizes of this theme (globals.css). Without being told,
 * tailwind-merge reads any unknown `text-*` as a colour, so `cn('text-micro', 'text-warning')`
 * would silently drop the size.
 */
const twMerge = extendTailwindMerge({ extend: { theme: { text: ['micro', 'caption'] } } })

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
