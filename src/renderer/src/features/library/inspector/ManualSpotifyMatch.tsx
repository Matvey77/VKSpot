import { useId, useState } from 'react'
import { Headphones, Loader2 } from 'lucide-react'
import { manualSpotifyTrack, parseSpotifyTrackLink } from '../../../../../core/spotify-link'
import { formatDuration } from '../../../../../core/library'
import { humanizeError } from '../../../../../shared/ru'
import type { TrackRow, Working } from '../../../../../shared/types'
import { SpotifyPreviewPlayer } from './SpotifyEmbedPlayer'
import type { SpotifyPreviewController } from './useSpotifyPreview'

export default function ManualSpotifyMatch({
  open,
  onClose,
  row,
  theme,
  disabled,
  spotifyPreview,
  onPatch,
  onExternal,
}: {
  open: boolean
  onClose: () => void
  row: TrackRow
  theme: 'light' | 'dark'
  disabled: boolean
  spotifyPreview: SpotifyPreviewController
  onPatch: (patch: Partial<Working>) => Promise<boolean>
  onExternal: (url: string) => void
}) {
  const errorId = useId()
  const [link, setLink] = useState('')
  const [title, setTitle] = useState(row.working.title)
  const [artists, setArtists] = useState(row.working.artist)
  const [duration, setDuration] = useState(
    row.source.duration === null ? '' : formatDuration(row.source.duration),
  )
  const [album, setAlbum] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const track = parseSpotifyTrackLink(link)
  const locked = disabled || saving
  const isManualPreviewActive = Boolean(track && spotifyPreview.isActive('manual', track.id))
  const isManualLoading = isManualPreviewActive && spotifyPreview.mode === 'loading'

  if (!open) return null

  return (
    <div className="manual-spotify">
      <form
        className="manual-spotify-form"
        onSubmit={async (event) => {
          event.preventDefault()
          setError('')
          try {
            const spotify = manualSpotifyTrack({ link, title, artists, duration, album })
            setSaving(true)
            if (
              await onPatch({
                spotify,
                destination: 'spotify',
                localPending: false,
                reviewDeferred: false,
              })
            ) {
              if (spotifyPreview.active?.slot === 'manual') spotifyPreview.stop()
              onClose()
            } else
              setError('Привязка не сохранена. Проверь сообщение приложения и повтори попытку.')
          } catch (cause) {
            setError(humanizeError(cause, 'Не удалось привязать трек. Повтори попытку.'))
          } finally {
            setSaving(false)
          }
        }}
      >
        <p className="helper-text">
          Скопируй ссылку на сам трек: Spotify → Поделиться → Скопировать ссылку. Поиск и Spotify
          API для привязки не нужны.
        </p>
        <label className="field">
          Ссылка или URI трека Spotify
          <input
            required
            value={link}
            disabled={locked}
            placeholder="https://open.spotify.com/track/…"
            aria-invalid={!!error && !track}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => {
              setLink(event.target.value)
              setError('')
              if (spotifyPreview.active?.slot === 'manual') spotifyPreview.stop()
            }}
          />
        </label>
        <button
          type="button"
          disabled={!track || locked}
          aria-pressed={isManualPreviewActive}
          onClick={() => {
            if (!track) return
            spotifyPreview.toggle({ slot: 'manual', trackId: track.id })
          }}
        >
          {isManualLoading ? (
            <Loader2 size={14} className="spinning" aria-hidden="true" />
          ) : (
            <Headphones size={14} aria-hidden="true" />
          )}
          {isManualLoading
            ? 'Загрузка…'
            : isManualPreviewActive
              ? 'Скрыть плеер'
              : 'Проверить в плеере Spotify'}
        </button>
        {isManualPreviewActive && track && (
          <SpotifyPreviewPlayer
            trackId={track.id}
            title="Проверка трека Spotify по ссылке"
            theme={theme}
            preview={spotifyPreview}
            className="manual-spotify-player"
            onOpenExternal={() => onExternal(track.url)}
          />
        )}
        <p className="helper-text">
          Описание заполнено из рабочей копии VK. Сверь его с выбранным треком Spotify и при
          необходимости исправь.
        </p>
        <label className="field">
          Название для привязки
          <input
            required
            disabled={locked}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label className="field">
          Исполнители через запятую
          <input
            required
            disabled={locked}
            value={artists}
            onChange={(event) => setArtists(event.target.value)}
          />
        </label>
        <label className="field">
          Длительность в Spotify (м:сс)
          <input
            required
            disabled={locked}
            value={duration}
            placeholder="1:29"
            onChange={(event) => setDuration(event.target.value)}
          />
        </label>
        <label className="field">
          Альбом (необязательно)
          <input
            disabled={locked}
            value={album}
            onChange={(event) => setAlbum(event.target.value)}
          />
        </label>
        {error && (
          <p className="manual-spotify-error" id={errorId} role="alert">
            {error}
          </p>
        )}
        <button className="primary" type="submit" disabled={locked}>
          {saving ? 'Сохраняем…' : 'Подтвердить этот трек Spotify'}
        </button>
      </form>
    </div>
  )
}
