/** One playback owner across canvas nodes, library previews and soundtrack pickers. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { IconPauseOutlineRegular, IconTriangleRightFillRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { KitTranslate } from './copy.ts'
import css from './audio.module.css'

let active: HTMLAudioElement | undefined

interface AudioProps {
  src: string
  title: string
  t: KitTranslate
  durationMs?: number | null | undefined
  autoPlay?: boolean
  onError?: () => void
}

function clock(time: number) {
  return `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`
}

/**
 * @param props - Original media URL, accessible name and optional duration measured on import.
 * @returns A seekable preview with a progress track while the Host generates the waveform.
 */
export function AudioPlayer(props: AudioProps) {
  return <Player key={props.src} {...props} />
}

function Player({ src, title, t, durationMs, autoPlay, onError }: AudioProps) {
  const ref = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState((durationMs ?? 0) / 1000)
  const [peaks, setPeaks] = useState<number[]>([])
  const track = useRef<HTMLDivElement>(null)
  const [capacity, setCapacity] = useState(96)
  useEffect(() => {
    if (!track.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      // Reserve a pixel per column and a pixel between neighbors.
      if (entry) setCapacity(Math.max(1, Math.floor((entry.contentRect.width + 1) / 2)))
    })
    observer.observe(track.current)
    return () => { observer.disconnect() }
  }, [])
  const bars = useMemo(() => {
    if (peaks.length <= capacity) return peaks
    const step = peaks.length / capacity
    return Array.from({ length: capacity }, (_, i) =>
      Math.max(...peaks.slice(Math.floor(i * step), Math.floor((i + 1) * step))))
  }, [capacity, peaks])

  useEffect(() => {
    const audio = ref.current
    if (!audio) return
    const controller = new AbortController()
    async function load() {
      const response = await fetch(src + '?v=waveform', { signal: controller.signal })
      if (!response.ok) return
      const data: unknown = await response.json()
      if (Array.isArray(data) && data.length <= 96 && data.every(value => typeof value === 'number' && value >= 0 && value <= 1)) {
        setPeaks(data)
      }
    }
    // The seek track remains usable when a derivative is unavailable.
    void load().catch(() => { setPeaks([]) })
    return () => {
      controller.abort()
      if (active === audio) active = undefined
      if (!audio.paused) audio.pause()
    }
  }, [src])

  function fail() {
    setFailed(true)
    onError?.()
  }

  const progress = duration > 0 ? Math.min(1, time / duration) : 0
  const Icon = playing ? IconPauseOutlineRegular : IconTriangleRightFillRegular
  return <div className={css.player} data-audio-player="">
    <audio hidden aria-label={title} ref={ref} src={src} preload={durationMs ? 'none' : 'metadata'} autoPlay={autoPlay}
      onError={fail} onPlay={event => {
        const audio = event.currentTarget
        if (audio.paused) return
        if (active !== audio) active?.pause()
        active = audio
        setPlaying(true)
      }} onPause={() => { setPlaying(false) }}
      onDurationChange={event => {
        const value = event.currentTarget.duration
        if (Number.isFinite(value) && value > 0) setDuration(value)
      }} onTimeUpdate={event => { setTime(event.currentTarget.currentTime) }} />
    <button type="button" className={`${css.toggle} nodrag nopan`} disabled={failed}
      aria-label={t(playing ? 'kitPause' : 'kitPlay') + ' · ' + title}
      onClick={event => {
        event.stopPropagation()
        const audio = ref.current
        if (!audio) return
        if (audio.paused) void audio.play().catch((error: unknown) => {
          if (error instanceof DOMException && error.name === 'AbortError') return
          fail()
        })
        else audio.pause()
      }}>
      <Icon aria-hidden="true" size={18} />
    </button>
    <div className={css.track}>
      <div className={css.name} title={title}>{title}</div>
      <div ref={track} className={`${css.seek} nodrag nopan nowheel`}>
        {bars.length ? bars.map((peak, i) => <i key={i} data-played={i < bars.length * progress}
          style={{ height: `${Math.max(9, peak * 100)}%` }} />)
          : <progress value={progress} aria-hidden="true" />}
        <input type="range" min={0} max={duration} step="any" value={Math.min(time, duration)}
          disabled={!duration || failed} aria-label={t('kitSeek') + ' · ' + title}
          aria-valuetext={clock(time) + ' / ' + clock(duration)}
          onChange={event => {
            const audio = ref.current
            if (!audio) return
            if (!audio.readyState) audio.preload = 'metadata'
            audio.currentTime = event.currentTarget.valueAsNumber
            setTime(audio.currentTime)
          }} />
      </div>
      {failed ? <div role="alert">{t('kitAudioFailed')}</div> : <div className={css.time}>{clock(time)} / {clock(duration)}</div>}
    </div>
  </div>
}
