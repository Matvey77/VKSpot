import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  ExternalLink,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { formatDuration as duration } from '../../../../../core/library'
import { VKIcon } from '../../../components/brand/BrandIcons'
import { OpenVKReportsButton } from '../../../components/ui/OpenVKReportsButton'
import type { TrackRow } from '../../../../../shared/types'

export function VKOriginalCard({
  row,
  busy,
  playing,
  loading,
  progress,
  elapsed,
  totalDuration,
  error,
  volume,
  onVolumeChange,
  onToggleMute,
  onTogglePlay,
  onSeek,
  onOpenVK,
}: {
  row: TrackRow
  busy: boolean
  playing: boolean
  loading: boolean
  progress: string
  elapsed: number | null
  totalDuration: number | null
  error: string | null
  volume: number
  onVolumeChange: (volume: number) => void
  onToggleMute: () => void
  onTogglePlay: () => void
  onSeek: (seconds: number) => void
  onOpenVK?: () => void
}) {
  const effectiveDuration = totalDuration ?? row.source.duration
  const showProgress =
    (playing || (elapsed !== null && elapsed > 0)) &&
    effectiveDuration !== null &&
    effectiveDuration > 0
  const safeDuration = effectiveDuration ?? 0
  const safeElapsed = Math.min(safeDuration, Math.max(0, Math.round(elapsed ?? 0)))

  const [draftElapsed, setDraftElapsed] = useState<number | null>(null)
  const draftElapsedRef = useRef<number | null>(null)
  const draggingRef = useRef(false)
  const cleanupDragRef = useRef<(() => void) | null>(null)
  const onSeekRef = useRef(onSeek)
  onSeekRef.current = onSeek

  const clearDrag = useCallback(() => {
    cleanupDragRef.current?.()
    cleanupDragRef.current = null
    draggingRef.current = false
    draftElapsedRef.current = null
    setDraftElapsed(null)
  }, [])

  useEffect(() => {
    clearDrag()
    return clearDrag
  }, [row.id, showProgress, clearDrag])

  const startSeekDrag = useCallback(() => {
    cleanupDragRef.current?.()
    draggingRef.current = true
    const finishDrag = () => {
      cleanupDragRef.current?.()
      cleanupDragRef.current = null
      draggingRef.current = false
      const target = draftElapsedRef.current
      draftElapsedRef.current = null
      setDraftElapsed(null)
      if (target !== null) onSeekRef.current(target)
    }
    window.addEventListener('pointerup', finishDrag, { once: true })
    window.addEventListener('pointercancel', finishDrag, { once: true })
    cleanupDragRef.current = () => {
      window.removeEventListener('pointerup', finishDrag)
      window.removeEventListener('pointercancel', finishDrag)
    }
  }, [])

  const displayedElapsed =
    draftElapsed !== null ? Math.min(safeDuration, Math.max(0, draftElapsed)) : safeElapsed
  const progressPercent = safeDuration > 0 ? Math.round((displayedElapsed / safeDuration) * 100) : 0

  return (
    <div className="inspector-card">
      <h3>
        <VKIcon size={17} />
        Оригинал из VK
      </h3>
      <dl>
        <dt>Исполнитель</dt>
        <dd>{row.source.artist || 'Не указан'}</dd>
        <dt>Название</dt>
        <dd>{row.source.title || 'Не указано'}</dd>
        <dt>ID / длительность</dt>
        <dd>
          {row.source.id || 'Нет ID'} · {duration(row.source.duration)}
        </dd>
      </dl>
      <div className="review-audio-bar">
        <button
          type="button"
          className={`audio-listen-button ${playing ? 'playing' : ''}`}
          disabled={row.source.availability === 'blocked' || (busy && !playing && !loading)}
          aria-pressed={playing}
          onClick={onTogglePlay}
          title={
            row.source.availability === 'blocked'
              ? 'Запись недоступна в VK'
              : loading
                ? 'Отменить поиск оригинала VK'
                : playing
                  ? 'Поставить VK на паузу'
                  : 'Слушать оригинал в VK'
          }
        >
          {loading ? (
            <Loader2 size={14} className="spinning" aria-hidden="true" />
          ) : playing ? (
            <Pause size={14} aria-hidden="true" />
          ) : (
            <Play size={14} aria-hidden="true" />
          )}
          <span>
            {loading ? 'Отменить запуск VK' : playing ? 'Пауза VK' : 'Слушать оригинал VK'}
          </span>
        </button>
        <div className="audio-volume-control" role="group" aria-label="Громкость оригинала VK">
          <button
            type="button"
            className="audio-volume-mute"
            aria-label={volume === 0 ? 'Включить звук VK' : 'Выключить звук VK'}
            aria-pressed={volume === 0}
            title={volume === 0 ? 'Включить звук VK' : 'Выключить звук VK'}
            onClick={onToggleMute}
          >
            {volume === 0 ? (
              <VolumeX size={14} aria-hidden="true" />
            ) : volume < 50 ? (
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
            value={volume}
            aria-label="Громкость VK"
            aria-valuetext={`${volume}%`}
            style={{ '--volume-percent': `${volume}%` } as CSSProperties}
            onChange={(event) => onVolumeChange(Number(event.target.value))}
          />
          <span className="audio-volume-value" aria-hidden="true">
            {volume}%
          </span>
        </div>
        {loading && (
          <span className="helper-text" role="status">
            {progress}
          </span>
        )}
        {playing && (
          <span className="audio-playing-badge">
            <span className="audio-pulse-dot" aria-hidden="true" /> Играет VK
          </span>
        )}
      </div>
      {showProgress && (
        <div className="audio-progress-row">
          <span className="audio-time">{duration(displayedElapsed)}</span>
          <input
            type="range"
            className="audio-progress-slider"
            min={0}
            max={safeDuration}
            step={1}
            value={displayedElapsed}
            aria-label="Позиция воспроизведения VK"
            aria-valuetext={`${duration(displayedElapsed)} из ${duration(safeDuration)}`}
            style={{ '--progress-percent': `${progressPercent}%` } as CSSProperties}
            onPointerDown={startSeekDrag}
            onChange={(event) => {
              const next = Number(event.target.value)
              if (draggingRef.current) {
                draftElapsedRef.current = next
                setDraftElapsed(next)
              } else {
                onSeek(next)
              }
            }}
          />
          <span className="audio-time">{duration(safeDuration)}</span>
        </div>
      )}
      {error && (
        <div className="audio-error-box" role="alert">
          <span className="audio-error-hint">{error}</span>
          <div className="audio-error-actions">
            <button
              type="button"
              className="secondary"
              disabled={busy || row.source.availability === 'blocked'}
              onClick={onTogglePlay}
            >
              <RotateCcw size={13} aria-hidden="true" />
              Повторить
            </button>
            <OpenVKReportsButton className="secondary" />
            {onOpenVK && /Подключения|Войди|Мою музыку|капч/i.test(error) && (
              <button type="button" className="secondary" onClick={onOpenVK}>
                <ExternalLink size={13} aria-hidden="true" />
                Открыть VK
              </button>
            )}
          </div>
        </div>
      )}
      {row.source.availability === 'blocked' && (
        <span className="status-tag blocked">Недоступна в VK</span>
      )}
    </div>
  )
}
