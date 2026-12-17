import { useCallback, useRef, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { formatBytes, formatTime, resolveOriginalUrl, type MediaViewerItem } from './media-url.ts'
import css from './media.module.css'

/** Props for {@link VideoPlayer}. */
export interface VideoPlayerProps {
  /** Video item streamed over same-origin `/hua/media/:id` Range route. */
  readonly item: MediaViewerItem
  /** Localized string lookup bound to `huaMedia`. */
  readonly t: PropsLocale<'huaMedia'>['t']
}

/**
 * Native `<video>` player backed by same-origin HTTP Range streaming with play/pause, seeking, and mute controls.
 * @param props - Video item and locale helper.
 * @returns Rendered video player and metadata footer.
 */
export function VideoPlayer({ item, t }: VideoPlayerProps) {
  const url = resolveOriginalUrl(item)
  const initialDuration = item.durationMs !== undefined && Number.isFinite(item.durationMs)
    ? Math.max(0, item.durationMs / 1000)
    : 0
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'buffering' | 'error'>(url ? 'loading' : 'error')
  const [attempt, setAttempt] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [volume, setVolume] = useState(1)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(initialDuration)
  const [videoSize, setVideoSize] = useState<{ width: number; height: number } | undefined>(undefined)

  const handleTogglePlay = useCallback(() => {
    const video = videoRef.current
    if (!video || status === 'error') return
    if (video.paused) {
      const result = video.play()
      if (result && typeof result.catch === 'function') {
        void result.catch(() => { /* Playback rejection is surfaced via pause state or error event. */ })
      }
      setPlaying(true)
    } else {
      video.pause()
      setPlaying(false)
    }
  }, [status])

  const handleSeek = useCallback((nextSeconds: number) => {
    const video = videoRef.current
    if (!video || !Number.isFinite(nextSeconds)) return
    const bounded = Math.min(duration || nextSeconds, Math.max(0, nextSeconds))
    video.currentTime = bounded
    setCurrentTime(bounded)
  }, [duration])

  const handleToggleMute = useCallback(() => {
    const video = videoRef.current
    const next = !muted
    if (video) video.muted = next
    setMuted(next)
  }, [muted])

  const handleVolumeChange = useCallback((nextVolume: number) => {
    const video = videoRef.current
    const bounded = Math.min(1, Math.max(0, nextVolume))
    if (video) {
      video.volume = bounded
      video.muted = bounded === 0
    }
    setVolume(bounded)
    setMuted(bounded === 0)
  }, [])

  const handleRetry = useCallback(() => {
    if (!url) return
    setStatus('loading')
    setPlaying(false)
    setAttempt(count => count + 1)
    videoRef.current?.load()
  }, [url])

  const width = videoSize?.width ?? item.width
  const height = videoSize?.height ?? item.height
  const sizeLabel = formatBytes(item.bytes)
  const label = item.title?.trim() || t('untitled')
  const videoSrc = url && attempt > 0 ? `${url}${url.includes('?') ? '&' : '?'}retry=${attempt}` : url

  return <>
    <div className={css.videoShell}>
      <div className={css.videoFrame}>
        {url && status !== 'error' && (
          <video
            key={attempt}
            ref={videoRef}
            className={css.video}
            src={videoSrc}
            poster={item.posterSrc}
            preload="metadata"
            playsInline
            muted={muted}
            aria-label={label}
            onLoadStart={() => { setStatus('loading') }}
            onLoadedMetadata={event => {
              const media = event.currentTarget
              if (Number.isFinite(media.duration) && media.duration > 0) {
                setDuration(media.duration)
              }
              if (media.videoWidth > 0 && media.videoHeight > 0) {
                setVideoSize({ width: media.videoWidth, height: media.videoHeight })
              }
              setStatus('ready')
            }}
            onCanPlay={() => { setStatus('ready') }}
            onWaiting={() => { setStatus('buffering') }}
            onPlaying={() => {
              setStatus('ready')
              setPlaying(true)
            }}
            onPause={() => { setPlaying(false) }}
            onEnded={() => { setPlaying(false) }}
            onTimeUpdate={event => { setCurrentTime(event.currentTarget.currentTime) }}
            onDurationChange={event => {
              const next = event.currentTarget.duration
              if (Number.isFinite(next) && next > 0) setDuration(next)
            }}
            onVolumeChange={event => {
              setMuted(event.currentTarget.muted)
              setVolume(event.currentTarget.volume)
            }}
            onError={() => {
              setPlaying(false)
              setStatus('error')
            }}
          />
        )}
        {(status === 'loading' || status === 'buffering') && (
          <div className={css.statusPanel} role="status">
            <p className={css.statusText}>
              {status === 'buffering' ? t('bufferingVideo') : t('loadingVideo')}
            </p>
          </div>
        )}
        {status === 'error' && (
          <div className={css.statusPanel} role="alert">
            <p className={css.statusText}>{t('videoError')}</p>
            {url && (
              <button type="button" className={css.primaryButton} onClick={handleRetry}>
                {t('retry')}
              </button>
            )}
          </div>
        )}
      </div>
      <div className={css.videoControls}>
        <button
          type="button"
          className={css.button}
          disabled={status === 'error' || !url}
          onClick={handleTogglePlay}
        >
          {playing ? t('pause') : t('play')}
        </button>
        <input
          type="range"
          className={css.seekBar}
          aria-label={t('seek')}
          min={0}
          max={duration > 0 ? duration : 0}
          step="any"
          value={Math.min(currentTime, duration > 0 ? duration : 0)}
          disabled={status === 'error' || duration <= 0}
          onChange={event => { handleSeek(Number(event.currentTarget.value)) }}
        />
        <output className={css.timeDisplay} data-testid="hua-media-time">
          {formatTime(currentTime)} / {formatTime(duration)}
        </output>
        <button
          type="button"
          className={css.button}
          disabled={status === 'error' || !url}
          onClick={handleToggleMute}
        >
          {muted ? t('unmute') : t('mute')}
        </button>
        <input
          type="range"
          className={css.volumeBar}
          aria-label={t('volume')}
          min={0}
          max={1}
          step={0.05}
          value={muted ? 0 : volume}
          disabled={status === 'error' || !url}
          onChange={event => { handleVolumeChange(Number(event.currentTarget.value)) }}
        />
      </div>
    </div>
    <footer className={css.footer}>
      <ul className={css.metaList} data-testid="hua-media-meta">
        {width !== undefined && height !== undefined && (
          <li>{t('dimensions').replace('{width}', String(width)).replace('{height}', String(height))}</li>
        )}
        {item.mime && <li>{item.mime}</li>}
        {sizeLabel && <li>{sizeLabel}</li>}
      </ul>
    </footer>
  </>
}
