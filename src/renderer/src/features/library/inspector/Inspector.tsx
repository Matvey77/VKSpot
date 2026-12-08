import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
  type RefObject,
} from 'react'
import {
  ArrowRight,
  Ban,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  Columns2,
  ExternalLink,
  FileAudio,
  Headphones,
  Keyboard,
  Link2,
  ListPlus,
  Loader2,
  Pause,
  RotateCcw,
  Rows2,
  Search,
  X,
} from 'lucide-react'
import type { MatchingRules, TrackRow, Working } from '../../../../../shared/types'
import type { JobStatus } from '../../../../../shared/job-status'
import { spotifyTrackId } from '../../../../../core/spotify-link'
import { buildLocalSearchLinks } from '../../../../../core/search-links'
import { formatDuration as duration } from '../../../../../core/library'
import { SpotifyIcon } from '../../../components/brand/BrandIcons'
import IconButton from '../../../components/ui/IconButton'
import { api } from '../../../state/api'
import { draftsStore, isRowDraftModified } from '../../../state/drafts'
import { DECISION_PATCHES } from '../review-decisions'
import { CandidatesList } from './CandidatesList'
import ManualSpotifyMatch from './ManualSpotifyMatch'
import { SpotifyPreviewPlayer } from './SpotifyEmbedPlayer'
import { useLocalAudioPreview } from './useLocalAudioPreview'
import { useSpotifyPreview } from './useSpotifyPreview'
import { useVKAudioPreview } from './useVKAudioPreview'
import { VKOriginalCard } from './VKOriginalCard'
import { WorkingCopyForm } from './WorkingCopyForm'

const FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), iframe, [tabindex]:not([tabindex="-1"])'

function useRowDraftModified(row: TrackRow): boolean {
  const subscribe = useCallback(
    (listener: () => void) => draftsStore.subscribe(row.id, listener),
    [row.id],
  )
  const getSnapshot = useCallback(() => isRowDraftModified(row), [row])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function Inspector({
  row,
  matchingRules,
  busy,
  jobs,
  spotifyConnected,
  autoAdvance,
  onAutoAdvanceChange,
  showShortcuts,
  onToggleShortcuts,
  onClose,
  onPatch,
  onQuickDecision,
  onLink,
  onDropLocalFile,
  onSearch,
  onExternal,
  onOpenVK,
  theme = 'light',
  vkToggleRef,
  spotifyToggleRef,
  width,
  panelRef,
  layout = 'parallel',
  isOverlay = false,
  onLayoutChange,
  onPrevious,
  onNext,
}: {
  row: TrackRow
  matchingRules: MatchingRules
  busy: boolean
  jobs: JobStatus[]
  spotifyConnected: boolean
  autoAdvance: boolean
  onAutoAdvanceChange: (next: boolean) => void
  showShortcuts: boolean
  onToggleShortcuts: () => void
  onClose: () => void
  onPatch: (p: Partial<Working>) => Promise<boolean>
  onQuickDecision: (patch: Partial<Working>, options?: { advance?: boolean }) => Promise<boolean>
  onLink: () => void
  onDropLocalFile?: (filePath: string) => void
  onSearch: () => Promise<string | undefined>
  onExternal: (url: string) => void
  onOpenVK?: () => void
  theme?: 'light' | 'dark'
  vkToggleRef?: MutableRefObject<(() => void) | null>
  spotifyToggleRef?: MutableRefObject<(() => void) | null>
  width?: number
  panelRef?: RefObject<HTMLElement | null>
  layout?: 'parallel' | 'sequential'
  isOverlay?: boolean
  onLayoutChange?: (mode: 'parallel' | 'sequential') => void
  onPrevious?: () => void
  onNext?: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const localPanelRef = useRef<HTMLElement>(null)
  const setAsideRef = useCallback(
    (node: HTMLElement | null) => {
      localPanelRef.current = node
      if (panelRef) panelRef.current = node
    },
    [panelRef],
  )

  useLayoutEffect(() => heading.current?.focus({ preventScroll: true }), [row.id])

  const activeRowIdRef = useRef(row.id)
  activeRowIdRef.current = row.id

  const [startingSearch, setStartingSearch] = useState(false)
  const [searchId, setSearchId] = useState<string>()
  const searchJob = jobs.find((job) => job.id === searchId)
  const searching =
    startingSearch || searchJob?.state === 'running' || searchJob?.state === 'pausing'

  const handleSearch = async () => {
    const requestRowId = row.id
    setStartingSearch(true)
    setSearchId(undefined)
    try {
      const jobId = await onSearch()
      if (activeRowIdRef.current === requestRowId) setSearchId(jobId)
    } finally {
      if (activeRowIdRef.current === requestRowId) setStartingSearch(false)
    }
  }

  const excluded = row.working.excluded
  const modified = useRowDraftModified(row)
  const [manualOpen, setManualOpen] = useState(false)
  const [draggingLocal, setDraggingLocal] = useState(false)

  useEffect(() => {
    setStartingSearch(false)
    setSearchId(undefined)
    setManualOpen(false)
  }, [row.id])

  const vkAudioRef = useRef<(() => Promise<void>) | null>(null)
  const localStopRef = useRef<(() => void) | null>(null)
  const spotifyPreview = useSpotifyPreview(row.id, () => {
    void vkAudioRef.current?.()
    localStopRef.current?.()
  })
  const vkAudio = useVKAudioPreview(row, () => {
    spotifyPreview.stop()
    localStopRef.current?.()
  })
  const localAudio = useLocalAudioPreview(row.id, () => {
    void vkAudioRef.current?.()
    spotifyPreview.stop()
  })
  vkAudioRef.current = vkAudio.stop
  localStopRef.current = localAudio.stop

  const chosenSpotifyId = row.working.spotify
    ? spotifyTrackId(row.working.spotify.uri || row.working.spotify.url)
    : null

  const toggleVKRef = useRef<() => void>(() => {})
  toggleVKRef.current = () => {
    if (row.source.availability === 'blocked') return
    if (!busy || vkAudio.playing || vkAudio.loading) {
      void vkAudio.toggle()
    }
  }
  useEffect(() => {
    if (!vkToggleRef) return
    vkToggleRef.current = () => toggleVKRef.current()
    return () => {
      vkToggleRef.current = null
    }
  }, [vkToggleRef])

  const toggleSpotifyRef = useRef<() => void>(() => {})
  toggleSpotifyRef.current = () => {
    if (busy && !spotifyPreview.active) return
    if (spotifyPreview.active) {
      spotifyPreview.toggle(spotifyPreview.active)
      return
    }
    if (chosenSpotifyId) {
      spotifyPreview.toggle({ slot: 'chosen', trackId: chosenSpotifyId })
      return
    }
    const firstCandidateId = row.working.candidates
      .map((candidate) => spotifyTrackId(candidate.uri || candidate.url))
      .find((id): id is string => Boolean(id))
    if (firstCandidateId) {
      spotifyPreview.toggle({ slot: 'candidate', trackId: firstCandidateId })
    }
  }
  useEffect(() => {
    if (!spotifyToggleRef) return
    spotifyToggleRef.current = () => toggleSpotifyRef.current()
    return () => {
      spotifyToggleRef.current = null
    }
  }, [spotifyToggleRef])

  const hasDecision =
    excluded ||
    row.working.destination !== 'unresolved' ||
    row.working.localPending ||
    row.working.reviewDeferred

  const vkOriginalSection = (
    <VKOriginalCard
      row={row}
      busy={busy}
      playing={vkAudio.playing}
      loading={vkAudio.loading}
      progress={vkAudio.progress}
      elapsed={vkAudio.elapsed}
      totalDuration={vkAudio.duration}
      error={vkAudio.error}
      volume={vkAudio.volume}
      onVolumeChange={vkAudio.setVolume}
      onToggleMute={vkAudio.toggleMute}
      onTogglePlay={() => void vkAudio.toggle()}
      onSeek={(seconds) => void vkAudio.seek(seconds)}
      onOpenVK={onOpenVK}
    />
  )

  const vkWorkSection = <WorkingCopyForm row={row} busy={busy} onPatch={onPatch} />

  const spotifyMatchSection = (
    <div className="inspector-card">
      <h3>
        <SpotifyIcon size={17} /> Версия для переноса
      </h3>
      <p className="destination-state">
        Текущее назначение:{' '}
        <strong>
          {excluded
            ? 'исключена'
            : row.working.destination === 'spotify'
              ? 'Spotify'
              : row.working.destination === 'local'
                ? 'локальный файл'
                : row.working.localPending
                  ? 'локальный файл (ожидает привязки)'
                  : row.working.reviewDeferred
                    ? 'разобрать позже'
                    : 'не выбрано'}
        </strong>
      </p>
      <div className="button-row inspector-decisions" role="group" aria-label="Решение по записи">
        {!excluded ? (
          <>
            <button
              type="button"
              disabled={busy || modified}
              aria-pressed={row.working.destination === 'unresolved' && row.working.localPending}
              title="Нужен локальный файл (Q)"
              onClick={() => void onQuickDecision(DECISION_PATCHES.localPending, { advance: true })}
            >
              <FileAudio size={14} aria-hidden="true" />
              Нужен локальный файл
              <kbd className="hotkey-hint" aria-hidden="true">
                Q
              </kbd>
            </button>
            <button
              type="button"
              disabled={busy || modified}
              aria-pressed={row.working.destination === 'unresolved' && row.working.reviewDeferred}
              title="Разобрать позже (W)"
              onClick={() => void onQuickDecision(DECISION_PATCHES.defer, { advance: true })}
            >
              <Clock size={14} aria-hidden="true" />
              Разобрать позже
              <kbd className="hotkey-hint" aria-hidden="true">
                W
              </kbd>
            </button>
            <button
              type="button"
              disabled={busy}
              title="Исключить (E)"
              onClick={() => void onQuickDecision(DECISION_PATCHES.exclude, { advance: true })}
            >
              <Ban size={14} aria-hidden="true" />
              Исключить
              <kbd className="hotkey-hint" aria-hidden="true">
                E
              </kbd>
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={busy}
            title="Вернуть в перенос (E)"
            onClick={() => void onQuickDecision(DECISION_PATCHES.restore, { advance: false })}
          >
            <ListPlus size={14} aria-hidden="true" />
            Вернуть в перенос
            <kbd className="hotkey-hint" aria-hidden="true">
              E
            </kbd>
          </button>
        )}
        {hasDecision && (
          <button
            type="button"
            disabled={busy}
            title="Сбросить решение (R)"
            onClick={() => void onQuickDecision(DECISION_PATCHES.reset, { advance: false })}
          >
            <RotateCcw size={14} aria-hidden="true" />
            Сбросить решение
            <kbd className="hotkey-hint" aria-hidden="true">
              R
            </kbd>
          </button>
        )}
      </div>
      <div className="button-row inspector-action-row">
        <button
          type="button"
          disabled={busy || searching || !spotifyConnected || modified || excluded}
          onClick={() => void handleSearch()}
        >
          {searching ? (
            <Loader2 size={15} className="spinning" aria-hidden="true" />
          ) : (
            <Search size={15} aria-hidden="true" />
          )}
          {searching ? 'Поиск в Spotify…' : 'Найти в Spotify'}
        </button>
        <button
          type="button"
          disabled={busy || modified || excluded}
          aria-expanded={manualOpen}
          onClick={() => {
            if (manualOpen && spotifyPreview.active?.slot === 'manual') spotifyPreview.stop()
            setManualOpen(!manualOpen)
          }}
        >
          <Link2 size={15} aria-hidden="true" />
          Указать трек Spotify
        </button>
      </div>
      {(startingSearch || searchJob) && (
        <p className="helper-text" role="status">
          {searching
            ? 'Запрашиваем актуальные варианты в Spotify…'
            : searchJob?.state === 'complete'
              ? `Поиск завершён. Найдено вариантов: ${row.working.candidates.length}.`
              : searchJob?.message}
        </p>
      )}
      <ManualSpotifyMatch
        key={`${row.id}:${row.working.artist}:${row.working.title}`}
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        row={row}
        theme={theme}
        disabled={busy || modified || excluded}
        spotifyPreview={spotifyPreview}
        onPatch={onPatch}
        onExternal={onExternal}
      />
      <div className="button-row inspector-action-row">
        <button type="button" disabled={busy} onClick={onLink}>
          <FileAudio size={15} aria-hidden="true" />
          Привязать файл
        </button>
      </div>
      {(row.working.localPending || row.working.candidates.length === 0) &&
        !excluded &&
        (() => {
          const searchLinks = buildLocalSearchLinks(row.working)
          if (!searchLinks.length) return null
          return (
            <div className="local-search-links">
              <span>Поиск копии:</span>
              {searchLinks.map((link) => (
                <button
                  key={link.id}
                  type="button"
                  className="text-button"
                  onClick={() => onExternal(link.url)}
                >
                  {link.label}
                  <ExternalLink size={12} aria-hidden="true" />
                </button>
              ))}
            </div>
          )
        })()}

      {row.working.spotify && (
        <div
          className={
            row.working.destination === 'spotify' ? 'chosen-match' : 'chosen-match retained-match'
          }
        >
          <CheckCheck size={17} aria-hidden="true" />
          <div>
            <small>
              {row.working.destination === 'spotify'
                ? 'Выбран Spotify'
                : 'Сохранённый вариант Spotify'}
            </small>
            <strong>{row.working.spotify.title}</strong>
            <span>{row.working.spotify.artists.join(', ')}</span>
            <small className="chosen-match-meta">
              {row.working.spotify.album} · {duration(row.working.spotify.duration)}
            </small>
            {row.working.destination !== 'spotify' && (
              <button
                className="chosen-match-use-btn"
                disabled={busy || modified}
                onClick={() => void onPatch({ destination: 'spotify' })}
              >
                Использовать Spotify
              </button>
            )}
            {chosenSpotifyId &&
              (() => {
                const isChosenActive = spotifyPreview.isActive('chosen', chosenSpotifyId)
                const isChosenLoading = isChosenActive && spotifyPreview.mode === 'loading'
                const isChosenPlaying = isChosenActive && spotifyPreview.playing
                return (
                  <>
                    <div className="chosen-match-audio-actions">
                      <button
                        type="button"
                        className={`audio-listen-button ${isChosenPlaying ? 'playing' : isChosenActive ? 'active' : ''}`}
                        disabled={busy && !isChosenActive}
                        aria-pressed={isChosenActive}
                        onClick={() =>
                          spotifyPreview.toggle({ slot: 'chosen', trackId: chosenSpotifyId })
                        }
                      >
                        {isChosenLoading ? (
                          <Loader2 size={14} className="spinning" aria-hidden="true" />
                        ) : isChosenPlaying ? (
                          <Pause size={14} aria-hidden="true" />
                        ) : (
                          <Headphones size={14} aria-hidden="true" />
                        )}
                        <span>
                          {isChosenLoading
                            ? 'Загрузка…'
                            : isChosenPlaying
                              ? 'Пауза'
                              : isChosenActive
                                ? 'Скрыть'
                                : 'Слушать в Spotify'}
                        </span>
                      </button>
                      <IconButton
                        title="Открыть в браузере"
                        onClick={() => onExternal(row.working.spotify!.url)}
                      >
                        <ArrowRight size={14} aria-hidden="true" />
                      </IconButton>
                    </div>
                    {isChosenActive && (
                      <SpotifyPreviewPlayer
                        trackId={chosenSpotifyId}
                        title={`Spotify: ${row.working.spotify!.title}`}
                        theme={theme}
                        preview={spotifyPreview}
                        onOpenExternal={() => onExternal(row.working.spotify!.url)}
                      />
                    )}
                  </>
                )
              })()}
          </div>
        </div>
      )}

      {row.working.local && (
        <div className="local-info">
          <small>
            {row.working.destination === 'local'
              ? 'Выбран локальный файл'
              : 'Привязанный локальный вариант'}
          </small>
          <strong>
            {row.working.local.codec} ·{' '}
            {row.working.local.bitrate
              ? Math.round(row.working.local.bitrate / 1000) + ' кбит/с'
              : 'битрейт не указан'}
          </strong>
          {row.working.local.compatibility && (
            <span
              className={`compat-tag ${row.working.local.compatibility === 'ready' ? 'ok' : 'warn'}`}
            >
              {row.working.local.compatibility === 'ready'
                ? 'Готов для Spotify'
                : row.working.local.compatibility === 'needs-transcode'
                  ? 'Потребуется конвертация копии в MP3'
                  : 'M4A без встроенных тегов'}
            </span>
          )}
          <span>{row.working.local.path}</span>
          <span>
            Теги: {row.working.local.artist || '—'} — {row.working.local.title || '—'}
          </span>
          <div className="inspector-local-player">
            <div className="button-row">
              <button
                type="button"
                className={`audio-listen-button ${localAudio.isActive(row.working.local.path) && localAudio.playing ? 'playing' : localAudio.isActive(row.working.local.path) ? 'active' : ''}`}
                onClick={() => void localAudio.toggle(row.working.local!.path)}
              >
                {localAudio.isActive(row.working.local.path) && localAudio.loading ? (
                  <Loader2 size={14} className="spinning" aria-hidden="true" />
                ) : localAudio.isActive(row.working.local.path) && localAudio.playing ? (
                  <Pause size={14} aria-hidden="true" />
                ) : (
                  <Headphones size={14} aria-hidden="true" />
                )}
                <span>
                  {localAudio.isActive(row.working.local.path) && localAudio.playing
                    ? 'Пауза'
                    : 'Слушать локальный файл'}
                </span>
              </button>
              {row.working.destination !== 'local' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onPatch({ destination: 'local' })}
                >
                  Использовать локальный файл
                </button>
              )}
            </div>
            {localAudio.isActive(row.working.local.path) && localAudio.duration > 0 && (
              <div className="inspector-local-seek">
                <span>{duration(localAudio.elapsed)}</span>
                <input
                  type="range"
                  aria-label="Перемотка локального файла"
                  min={0}
                  max={localAudio.duration}
                  step={0.5}
                  value={Math.min(localAudio.elapsed, localAudio.duration)}
                  onChange={(event) => localAudio.seek(Number(event.target.value))}
                />
                <span>{duration(localAudio.duration)}</span>
              </div>
            )}
            {localAudio.isActive(row.working.local.path) && localAudio.error && (
              <small className="inline-warning">{localAudio.error}</small>
            )}
          </div>
        </div>
      )}

      <CandidatesList
        row={row}
        matchingRules={matchingRules}
        theme={theme}
        busy={busy}
        modified={modified}
        searching={searching}
        spotifyPreview={spotifyPreview}
        onToggleSpotify={spotifyPreview.toggle}
        onSelectCandidate={(candidate) =>
          onQuickDecision({ spotify: candidate, destination: 'spotify' }, { advance: true })
        }
        onExternal={onExternal}
      />
    </div>
  )

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.stopPropagation()
      onClose()
      return
    }
    if (isOverlay && event.key === 'Tab') {
      const container = localPanelRef.current
      if (!container) return
      const focusable = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.getClientRects().length > 0)
      if (!focusable.length) {
        event.preventDefault()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (event.shiftKey) {
        if (active === first || active === heading.current || !container.contains(active)) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last || !container.contains(active)) {
        event.preventDefault()
        first.focus()
      }
    }
  }

  return (
    <aside
      ref={setAsideRef}
      role={isOverlay ? 'dialog' : undefined}
      aria-modal={isOverlay ? true : undefined}
      className={`inspector ${layout === 'parallel' ? 'layout-parallel' : 'layout-sequential'} ${showShortcuts ? '' : 'shortcuts-hidden'} ${draggingLocal ? 'dragging-local' : ''}`.trim()}
      aria-label={`Разбор записи ${row.position}`}
      onKeyDown={handleKeyDown}
      onDragOver={(event) => {
        if (!onDropLocalFile || excluded) return
        event.preventDefault()
        if (!draggingLocal) setDraggingLocal(true)
      }}
      onDragLeave={() => setDraggingLocal(false)}
      onDrop={(event) => {
        if (!onDropLocalFile || excluded) return
        event.preventDefault()
        setDraggingLocal(false)
        const file = event.dataTransfer.files[0]
        if (!file) return
        try {
          const filePath = api.getPathForFile(file)
          if (filePath) onDropLocalFile(filePath)
        } catch {
          /* Ignore non-disk drops. */
        }
      }}
      style={width ? { width: `${width}px` } : undefined}
    >
      <div className="inspector-heading">
        <div className="inspector-track-heading">
          <span>Запись №{row.position}</span>
          <h2 ref={heading} tabIndex={-1} title={row.working.title}>
            {row.working.title || 'Без названия'}
          </h2>
          <p>{row.working.artist || 'Без исполнителя'}</p>
        </div>
        <div className="inspector-heading-controls">
          <label
            className="inspector-auto-advance"
            title="После решения сразу открывать следующую запись"
          >
            <input
              type="checkbox"
              aria-label="Автопереход к следующей записи"
              checked={autoAdvance}
              onChange={(event) => onAutoAdvanceChange(event.target.checked)}
            />
            <span>Авто</span>
          </label>
          <div
            className="inspector-track-navigation"
            role="group"
            aria-label="Переход между записями"
          >
            <IconButton
              data-inspector-action="prev"
              title="Предыдущая запись"
              disabled={!onPrevious}
              onClick={() => onPrevious?.()}
            >
              <ChevronLeft size={17} aria-hidden="true" />
            </IconButton>
            <IconButton
              data-inspector-action="next"
              title="Следующая запись"
              disabled={!onNext}
              onClick={() => onNext?.()}
            >
              <ChevronRight size={17} aria-hidden="true" />
            </IconButton>
          </div>
          <IconButton
            className={`inspector-shortcuts-toggle ${showShortcuts ? 'active' : ''}`.trim()}
            title="Горячие клавиши"
            aria-pressed={showShortcuts}
            aria-expanded={showShortcuts}
            onClick={onToggleShortcuts}
          >
            <Keyboard size={15} aria-hidden="true" />
          </IconButton>
          {onLayoutChange && (
            <div className="inspector-layout-toggle" role="group" aria-label="Расположение блоков">
              <button
                type="button"
                className={`layout-icon-btn ${layout === 'parallel' ? 'active' : ''}`}
                title="Параллельное отображение (VK и Spotify рядом)"
                aria-pressed={layout === 'parallel'}
                onClick={() => onLayoutChange('parallel')}
              >
                <Columns2 size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`layout-icon-btn ${layout === 'sequential' ? 'active' : ''}`}
                title="Последовательное отображение (друг под другом)"
                aria-pressed={layout === 'sequential'}
                onClick={() => onLayoutChange('sequential')}
              >
                <Rows2 size={15} aria-hidden="true" />
              </button>
            </div>
          )}
          <IconButton data-inspector-action="close" title="Закрыть запись" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </IconButton>
        </div>
      </div>

      {showShortcuts && (
        <div className="inspector-shortcuts-bar" role="region" aria-label="Горячие клавиши разбора">
          <span>
            <kbd>↓</kbd>/<kbd>↑</kbd> или <kbd>J</kbd>/<kbd>K</kbd> переход
          </span>
          <span>
            <kbd>1</kbd>–<kbd>5</kbd> вариант Spotify
          </span>
          <span>
            <kbd>Q</kbd> нужен файл
          </span>
          <span>
            <kbd>W</kbd> на потом
          </span>
          <span>
            <kbd>E</kbd> исключить
          </span>
          <span>
            <kbd>R</kbd> сброс
          </span>
          <span>
            <kbd>Пробел</kbd> слушать VK
          </span>
          <span>
            <kbd>Shift+Пробел</kbd> превью Spotify
          </span>
          <span>
            <kbd>Ctrl+Z</kbd> отмена
          </span>
          <span>
            <kbd>Esc</kbd> закрыть
          </span>
        </div>
      )}

      <div className="inspector-scroll-area">
        <div className="inspector-columns">
          <div className="inspector-column inspector-column-vk">
            <section className="inspector-section">{vkOriginalSection}</section>
            <section className="inspector-section">{vkWorkSection}</section>
          </div>
          <div className="inspector-column inspector-column-spotify">
            <section className="inspector-section">{spotifyMatchSection}</section>
          </div>
        </div>
      </div>
    </aside>
  )
}
