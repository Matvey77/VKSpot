import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  AlertCircle,
  ExternalLink,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { formatDuration } from '../../../../../core/library'
import { api } from '../../../state/api'
import type { SpotifyPreviewController } from './useSpotifyPreview'

const EMBED_LOAD_TIMEOUT_MS = 12000

export function SpotifyEmbedPlayer({
  trackId,
  title,
  theme = 'dark',
  autoPlay = false,
  retryNonce = 0,
  className,
  bare = false,
  onPlaybackStateChange,
  onOpenExternal,
  onRetry,
}: {
  trackId: string
  title: string
  theme?: 'light' | 'dark'
  autoPlay?: boolean
  retryNonce?: number
  className?: string
  bare?: boolean
  onPlaybackStateChange?: (playing: boolean) => void
  onOpenExternal?: () => void
  onRetry?: () => void
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [embedError, setEmbedError] = useState<string | null>(null)
  const [localRetry, setLocalRetry] = useState(0)
  const autoPlayedRef = useRef(false)
  const onPlaybackStateRef = useRef(onPlaybackStateChange)
  onPlaybackStateRef.current = onPlaybackStateChange

  const attemptKey = `${trackId}:${theme}:${retryNonce}:${localRetry}`

  useEffect(() => {
    setLoaded(false)
    setEmbedError(null)
    autoPlayedRef.current = false
  }, [attemptKey])

  useEffect(() => {
    if (loaded || embedError) return
    const timer = setTimeout(() => {
      setEmbedError(
        'Виджет Spotify не ответил за 12 секунд. Проверь подключение или прокси Spotify в «Подключениях».',
      )
    }, EMBED_LOAD_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [attemptKey, loaded, embedError])

  useEffect(() => {
    return api.onSpotifyEmbedError((event) => {
      if (event.trackId === trackId) {
        setEmbedError(event.message)
      }
    })
  }, [trackId])

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== 'https://open.spotify.com') return
      const win = iframeRef.current?.contentWindow
      if (!win || event.source !== win) return
      const data = event.data as { type?: string; payload?: { isPaused?: boolean } } | null
      if (!data || typeof data !== 'object') return
      if (data.type === 'ready') {
        setLoaded(true)
        setEmbedError(null)
        if (autoPlay && !autoPlayedRef.current) {
          autoPlayedRef.current = true
          try {
            win.postMessage({ command: 'toggle' }, 'https://open.spotify.com')
          } catch {
            /* Cross-origin frame may reject message during unload. */
          }
        }
      } else if (data.type === 'playback_update' && data.payload) {
        onPlaybackStateRef.current?.(!data.payload.isPaused)
      }
    }
    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [autoPlay, attemptKey])

  const triggerRetry = () => {
    setLocalRetry((n) => n + 1)
    onRetry?.()
  }

  const embedUrl =
    theme === 'dark'
      ? `https://open.spotify.com/embed/track/${trackId}?utm_source=generator&theme=0`
      : `https://open.spotify.com/embed/track/${trackId}?utm_source=generator`

  if (embedError) {
    const errorContent = (
      <div className="spotify-embed-error" role="alert">
        <div className="spotify-embed-error-head">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{embedError}</span>
        </div>
        <div className="audio-error-actions">
          <button type="button" className="secondary" onClick={triggerRetry}>
            <RotateCcw size={13} aria-hidden="true" />
            Повторить
          </button>
          {onOpenExternal && (
            <button type="button" className="secondary" onClick={onOpenExternal}>
              <ExternalLink size={13} aria-hidden="true" />
              Открыть в браузере
            </button>
          )}
        </div>
      </div>
    )
    return bare ? errorContent : <div className="spotify-embed-card">{errorContent}</div>
  }

  const content = (
    <div className={`spotify-embed-frame-wrap ${className ?? ''}`}>
      {!loaded && (
        <div className="spotify-embed-loading" role="status">
          <Loader2 size={14} className="spinning" aria-hidden="true" />
          <span>Загружаем виджет Spotify…</span>
        </div>
      )}
      <iframe
        key={attemptKey}
        ref={iframeRef}
        src={embedUrl}
        width="100%"
        height="152"
        frameBorder="0"
        allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
        title={title}
        onLoad={() => setLoaded(true)}
      />
    </div>
  )

  if (bare) return content
  return <div className="spotify-embed-card">{content}</div>
}

export function SpotifyPreviewPlayer({
  trackId,
  title,
  theme,
  preview,
  onOpenExternal,
  className,
}: {
  trackId: string
  title: string
  theme: 'light' | 'dark'
  preview: SpotifyPreviewController
  onOpenExternal: () => void
  className?: string
}) {
  if (preview.mode === 'loading') {
    return (
      <div className={`spotify-preview-card ${className ?? ''}`} role="status">
        <div className="spotify-preview-loading">
          <Loader2 size={14} className="spinning" aria-hidden="true" />
          <span>Загружаем превью Spotify…</span>
          <button
            type="button"
            className="audio-mini-icon-btn"
            title="Отменить загрузку"
            onClick={preview.stop}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    )
  }

  if (preview.mode === 'error' && preview.error) {
    return (
      <div className={`spotify-preview-card spotify-preview-error ${className ?? ''}`} role="alert">
        <div className="spotify-embed-error-head">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{preview.error.message}</span>
        </div>
        <div className="audio-error-actions">
          <button type="button" className="secondary" onClick={preview.retry}>
            <RotateCcw size={13} aria-hidden="true" />
            Повторить
          </button>
          <button type="button" className="secondary" onClick={preview.switchToEmbed}>
            Виджет Spotify
          </button>
          <button type="button" className="secondary" onClick={onOpenExternal}>
            <ExternalLink size={13} aria-hidden="true" />В браузере
          </button>
        </div>
      </div>
    )
  }

  if (preview.mode === 'embed') {
    return (
      <div className={className}>
        {preview.embedNotice && <p className="spotify-embed-notice">{preview.embedNotice}</p>}
        <SpotifyEmbedPlayer
          trackId={trackId}
          title={title}
          theme={theme}
          autoPlay
          retryNonce={preview.embedRetryKey}
          onPlaybackStateChange={preview.handleEmbedPlaybackState}
          onOpenExternal={onOpenExternal}
          onRetry={preview.retry}
        />
      </div>
    )
  }

  if (preview.mode === 'audio') {
    const total = preview.duration > 0 ? Math.round(preview.duration) : 30
    const elapsed = Math.min(total, Math.round(preview.currentTime))
    const progressPercent = total > 0 ? Math.round((elapsed / total) * 100) : 0
    return (
      <div className={`spotify-preview-card ${className ?? ''}`} aria-label={`Превью: ${title}`}>
        <div className="spotify-preview-row">
          <button
            type="button"
            className={`audio-listen-button spotify-preview-toggle ${preview.playing ? 'playing' : ''}`}
            onClick={preview.toggleAudioPlayback}
            aria-label={preview.playing ? 'Пауза превью Spotify' : 'Продолжить превью Spotify'}
          >
            {preview.playing ? (
              <Pause size={13} aria-hidden="true" />
            ) : (
              <Play size={13} aria-hidden="true" />
            )}
            <span>{preview.playing ? 'Пауза' : 'Слушать'}</span>
          </button>
          <div
            className="audio-volume-control"
            role="group"
            aria-label="Управление громкостью превью Spotify"
          >
            <button
              type="button"
              className="audio-volume-mute"
              aria-label={preview.volume === 0 ? 'Включить звук Spotify' : 'Выключить звук Spotify'}
              aria-pressed={preview.volume === 0}
              title={preview.volume === 0 ? 'Включить звук Spotify' : 'Выключить звук Spotify'}
              onClick={preview.toggleMute}
            >
              {preview.volume === 0 ? (
                <VolumeX size={14} aria-hidden="true" />
              ) : preview.volume < 50 ? (
                <Volume1 size={14} aria-hidden="true" />
              ) : (
                <Volume2 size={14} aria-hidden="true" />
              )}
            </button>
            <input
              type="range"
              className="audio-volume-slider"
              min={0}
              max={100}
              step={1}
              value={preview.volume}
              aria-label="Громкость Spotify"
              aria-valuetext={`${preview.volume}%`}
              style={{ '--volume-percent': `${preview.volume}%` } as CSSProperties}
              onChange={(event) => preview.setVolume(Number(event.target.value))}
            />
            <span className="audio-volume-value" aria-hidden="true">
              {preview.volume}%
            </span>
          </div>
          <div className="spotify-preview-meta-actions">
            <button
              type="button"
              className="audio-mini-link-btn"
              title="Открыть встроенный виджет Spotify"
              onClick={preview.switchToEmbed}
            >
              Виджет
            </button>
            <button
              type="button"
              className="audio-mini-icon-btn"
              title="Скрыть плеер"
              aria-label="Скрыть плеер Spotify"
              onClick={preview.stop}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="audio-progress-row">
          <span className="audio-time">{formatDuration(elapsed)}</span>
          <input
            type="range"
            className="audio-progress-slider"
            min={0}
            max={total}
            step={1}
            value={elapsed}
            aria-label="Позиция превью Spotify"
            aria-valuetext={`${formatDuration(elapsed)} из ${formatDuration(total)}`}
            style={{ '--progress-percent': `${progressPercent}%` } as CSSProperties}
            onChange={(event) => preview.seek(Number(event.target.value))}
          />
          <span className="audio-time">{formatDuration(total)}</span>
        </div>
      </div>
    )
  }

  return null
}
