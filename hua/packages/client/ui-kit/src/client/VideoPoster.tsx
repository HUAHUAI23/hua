/** 小尺寸视频封面保留原有选择、拖动和打开操作。 */
import { useVideoPoster } from './video-poster.ts'
import css from './kit.module.css'

/**
 * @param props - 封面地址、替代文字和尺寸类。能确定原件是视频时传入原件地址，否则回退到文字。
 * @returns 加载中的占位、封面或不带操作控件的视频首帧。
 */
export function VideoPoster({ src, original, alt = '', fallback = alt, className }: {
  src: string; original?: string; alt?: string; fallback?: string; className?: string | undefined
}) {
  const poster = useVideoPoster(src)
  const loading = poster.status === 'loading' || poster.status === 'waiting'
  return <span className={[css.poster, className].filter(Boolean).join(' ')} data-video-poster={poster.status} aria-busy={loading}>
    {loading && <span className={css.spinner} aria-hidden="true" />}
    {(poster.status === 'loading' || poster.status === 'ready') &&
      <img key={poster.key} className={css.posterImage} src={src} draggable={false} loading="lazy" alt={alt}
        onLoad={poster.onLoad} onError={poster.onError} />}
    {poster.status === 'fallback' && (original
      ? <video className={css.posterImage} src={original} muted playsInline preload="metadata" aria-label={alt || undefined} />
      : fallback)}
  </span>
}
