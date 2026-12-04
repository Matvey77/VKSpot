import { useMemo } from 'react'
import { ArrowRight, Check, Headphones, Loader2, Pause, Search } from 'lucide-react'
import { formatDuration as duration } from '../../../../../core/library'
import { assessCandidates, formatDurationDelta } from '../../../../../core/matching'
import { spotifyTrackId } from '../../../../../core/spotify-link'
import type { MatchingRules, SpotifyTrack, TrackRow } from '../../../../../shared/types'
import { SpotifyIcon } from '../../../components/brand/BrandIcons'
import IconButton from '../../../components/ui/IconButton'
import { SpotifyPreviewPlayer } from './SpotifyEmbedPlayer'
import type { SpotifyPreviewController, SpotifyPreviewSlot } from './useSpotifyPreview'

export function CandidatesList({
  row,
  matchingRules,
  theme,
  busy,
  modified,
  searching,
  spotifyPreview,
  onToggleSpotify,
  onSelectCandidate,
  onExternal,
}: {
  row: TrackRow
  matchingRules: MatchingRules
  theme: 'light' | 'dark'
  busy: boolean
  modified: boolean
  searching: boolean
  spotifyPreview: SpotifyPreviewController
  onToggleSpotify: (slot: SpotifyPreviewSlot) => void
  onSelectCandidate: (candidate: SpotifyTrack) => Promise<boolean> | void
  onExternal: (url: string) => void
}) {
  const assessments = useMemo(() => assessCandidates(row, matchingRules), [row, matchingRules])
  const tolerance = matchingRules.extendedDurationTolerance ? 5 : 2

  if (row.working.candidates.length > 0) {
    return (
      <div className="candidates">
        <h4>
          <SpotifyIcon size={18} />
          Варианты Spotify <span>{row.working.candidates.length}</span>
        </h4>
        {row.working.candidates.map((candidate, index) => {
          const assessment = assessments[index]
          const candTrackId = spotifyTrackId(candidate.uri || candidate.url)
          const isCandActive = spotifyPreview.isActive('candidate', candTrackId)
          const isCandLoading = isCandActive && spotifyPreview.mode === 'loading'
          const isCandPlaying = isCandActive && spotifyPreview.playing
          const isChosen =
            row.working.destination === 'spotify' && row.working.spotify?.uri === candidate.uri
          const deltaLabel = assessment
            ? formatDurationDelta(assessment.signedDurationDifference)
            : null
          const durationTone =
            assessment && assessment.durationDifference !== null
              ? Math.round(assessment.durationDifference) <= tolerance
                ? 'ok'
                : assessment.durationDifference <= 15
                  ? 'warn'
                  : 'err'
              : null
          return (
            <div className={`candidate ${isChosen ? 'candidate-chosen' : ''}`} key={candidate.uri}>
              <strong>{candidate.title}</strong>
              <span>
                {candidate.artists.join(', ') || 'Исполнитель не указан'} ·{' '}
                {duration(candidate.duration)}
              </span>
              <small>{candidate.album}</small>
              {assessment && (
                <div className="candidate-evidence" aria-label="Сравнение с оригиналом">
                  <span
                    className={`evidence-chip evidence-${assessment.artistMatches ? 'ok' : 'err'}`}
                  >
                    {assessment.artistMatches
                      ? 'Исполнитель ✓'
                      : candidate.artists.length
                        ? 'Другой артист'
                        : 'Артист не указан'}
                  </span>
                  <span
                    className={`evidence-chip evidence-${assessment.titleMatches ? 'ok' : 'err'}`}
                  >
                    {assessment.titleMatches ? 'Название ✓' : 'Другое название'}
                  </span>
                  {deltaLabel && durationTone && (
                    <span className={`evidence-chip evidence-${durationTone}`}>
                      Время {deltaLabel}
                    </span>
                  )}
                  {assessment.versionConflict && (
                    <span className="evidence-chip evidence-warn">Отличается версия</span>
                  )}
                </div>
              )}
              {isCandActive && candTrackId && (
                <SpotifyPreviewPlayer
                  trackId={candTrackId}
                  title={`Spotify: ${candidate.title}`}
                  theme={theme}
                  preview={spotifyPreview}
                  onOpenExternal={() => onExternal(candidate.url)}
                />
              )}
              <div className="button-row">
                <button
                  disabled={busy || modified || row.working.excluded}
                  title={
                    isChosen
                      ? 'Вариант уже выбран'
                      : index < 5
                        ? `Выбрать этот вариант (${index + 1})`
                        : 'Выбрать этот вариант'
                  }
                  onClick={() => void onSelectCandidate(candidate)}
                >
                  <Check size={14} aria-hidden="true" />
                  {isChosen ? 'Выбрано' : 'Выбрать'}
                  {!isChosen && index < 5 && (
                    <kbd className="hotkey-hint" aria-hidden="true">
                      {index + 1}
                    </kbd>
                  )}
                </button>
                {candTrackId && (
                  <button
                    type="button"
                    className={`audio-listen-button ${isCandPlaying ? 'playing' : isCandActive ? 'active' : ''}`}
                    disabled={busy && !isCandActive}
                    aria-pressed={isCandActive}
                    onClick={() => onToggleSpotify({ slot: 'candidate', trackId: candTrackId })}
                    title={isCandActive ? 'Скрыть плеер' : 'Слушать превью Spotify'}
                  >
                    {isCandLoading ? (
                      <Loader2 size={13} className="spinning" aria-hidden="true" />
                    ) : isCandPlaying ? (
                      <Pause size={13} aria-hidden="true" />
                    ) : (
                      <Headphones size={13} aria-hidden="true" />
                    )}
                    <span>
                      {isCandLoading
                        ? 'Загрузка…'
                        : isCandPlaying
                          ? 'Пауза'
                          : isCandActive
                            ? 'Скрыть'
                            : 'Слушать'}
                    </span>
                  </button>
                )}
                <IconButton
                  title="Послушать на сайте Spotify"
                  onClick={() => onExternal(candidate.url)}
                >
                  <ArrowRight size={15} aria-hidden="true" />
                </IconButton>
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  if (!searching && !row.working.spotify) {
    return (
      <div className="candidate-empty">
        <Search size={22} aria-hidden="true" />
        <strong>
          {row.working.searchedQuery
            ? 'По этому запросу ничего не найдено'
            : 'Найдём эту запись в Spotify'}
        </strong>
        {row.working.searchedQuery ? (
          <>
            <p className="last-search-query">
              Последний запрос: <span>{row.working.searchedQuery}</span>
            </p>
            <p>
              Пустой ответ не означает, что трека нет в Spotify. Повтори поиск или измени
              исполнителя и название в рабочей копии. Можно также указать ссылку или выбрать решение
              «Нужен локальный файл».
            </p>
          </>
        ) : (
          <p>Запусти поиск, укажи ссылку на трек или выбери решение «Нужен локальный файл».</p>
        )}
      </div>
    )
  }

  return null
}
