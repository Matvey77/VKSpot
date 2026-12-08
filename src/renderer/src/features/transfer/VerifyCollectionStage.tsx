import { useVirtualizer } from '@tanstack/react-virtual'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Ban,
  CheckCheck,
  FileAudio,
  FolderOpen,
  Headphones,
  Loader2,
  Pause,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatDuration, type CollectionSummary } from '../../../../core/library'
import { formatCount, formatRecordsCount, stripIpcErrorPrefix } from '../../../../shared/ru'
import type { JobSummary } from '../../../../shared/sync'
import type {
  Collection,
  CollectionStage,
  LocalPreflightItem,
  LocalPreflightReport,
  Settings,
  TrackRow,
  Working,
} from '../../../../shared/types'
import { SpotifyIcon } from '../../components/brand/BrandIcons'
import IconButton from '../../components/ui/IconButton'
import { api } from '../../state/api'
import { DECISION_PATCHES } from '../library/review-decisions'
import { useLocalAudioPreview } from '../library/inspector/useLocalAudioPreview'
import { useSpotifyPreview } from '../library/inspector/useSpotifyPreview'
import { CollectionStageBar } from './CollectionStageBar'

type VerifyFilter = 'all' | 'spotify' | 'local' | 'issues'

export type StartPipelineTransferInput = {
  playlistName: string
  targetParentDir?: string
  transcodeUnsupported: boolean
  hasLocal: boolean
}

interface VerifyCollectionStageProps {
  collection: Collection
  summary: CollectionSummary
  settings: Settings
  spotifyConnected: boolean
  transferJob?: JobSummary
  busy: string
  onSelectStage: (stage: CollectionStage) => void
  onBackToOverview: () => void
  onOpenConnections: () => void
  onPatch: (ids: string[], value: Partial<Working>) => Promise<boolean>
  onLinkFile: (rowId: string) => Promise<boolean>
  onStartPipelineTransfer: (input: StartPipelineTransferInput) => Promise<void>
  onNotify: (message: string, error?: boolean) => void
}

export function VerifyCollectionStage({
  collection,
  summary,
  settings,
  spotifyConnected,
  transferJob,
  busy,
  onSelectStage,
  onBackToOverview,
  onOpenConnections,
  onPatch,
  onLinkFile,
  onStartPipelineTransfer,
  onNotify,
}: VerifyCollectionStageProps) {
  const [filter, setFilter] = useState<VerifyFilter>('all')
  const [query, setQuery] = useState('')
  const [playlistName, setPlaylistName] = useState(
    () => settings.playlistName.trim() || collection.name,
  )
  const [targetParentDir, setTargetParentDir] = useState('')
  const [transcodeUnsupported, setTranscodeUnsupported] = useState(false)
  const [preflight, setPreflight] = useState<LocalPreflightReport | null>(null)
  const [checkingPreflight, setCheckingPreflight] = useState(false)
  const [refreshingHashes, setRefreshingHashes] = useState(false)
  const [starting, setStarting] = useState(false)

  const scrollRef = useRef<HTMLDivElement | null>(null)

  const stopSpotifyRef = useRef<() => void>(() => {})
  const localAudio = useLocalAudioPreview(collection.id, () => stopSpotifyRef.current())
  const spotifyPreview = useSpotifyPreview(collection.id, () => localAudio.stop())
  stopSpotifyRef.current = spotifyPreview.stop

  const includedRows = useMemo(
    () =>
      collection.rows.filter(
        (row) =>
          !row.working.excluded &&
          ((row.working.destination === 'spotify' && row.working.spotify) ||
            (row.working.destination === 'local' && row.working.local)),
      ),
    [collection.rows],
  )

  const localRows = useMemo(
    () => includedRows.filter((row) => row.working.destination === 'local'),
    [includedRows],
  )
  const spotifyRows = useMemo(
    () => includedRows.filter((row) => row.working.destination === 'spotify'),
    [includedRows],
  )

  const repeatRowIds = useMemo(() => {
    const counts = new Map<string, number>()
    const keys = includedRows.map((row) =>
      row.working.destination === 'spotify'
        ? `s:${row.working.spotify!.uri}`
        : `l:${row.working.local!.sha256}`,
    )
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
    const repeats = new Set<string>()
    includedRows.forEach((row, index) => {
      if ((counts.get(keys[index]) ?? 0) > 1) repeats.add(row.id)
    })
    return repeats
  }, [includedRows])

  const preflightByRowId = useMemo(() => {
    const map = new Map<string, LocalPreflightItem>()
    for (const item of preflight?.items ?? []) map.set(item.rowId, item)
    return map
  }, [preflight])

  const runPreflight = useCallback(async () => {
    if (localRows.length === 0) {
      setPreflight(null)
      return
    }
    setCheckingPreflight(true)
    try {
      const res = await api.inspectLocalPreflight(collection.id)
      if (!res.ok) {
        onNotify(stripIpcErrorPrefix(res.error) || 'Не удалось проверить локальные файлы.', true)
        return
      }
      setPreflight(res.value)
      if (
        res.value.needsTranscodeCount > 0 &&
        res.value.ffmpeg.available &&
        res.value.ffmpeg.hasMp3Encoder
      ) {
        setTranscodeUnsupported(true)
      }
    } finally {
      setCheckingPreflight(false)
    }
  }, [collection.id, localRows.length, onNotify])

  useEffect(() => {
    void runPreflight()
  }, [runPreflight])

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return includedRows.filter((row) => {
      if (filter === 'spotify' && row.working.destination !== 'spotify') return false
      if (filter === 'local' && row.working.destination !== 'local') return false
      if (filter === 'issues') {
        const pf = preflightByRowId.get(row.id)
        if (!pf || pf.issues.length === 0) return false
      }
      if (!q) return true
      return (
        row.working.artist.toLowerCase().includes(q) ||
        row.working.title.toLowerCase().includes(q) ||
        row.working.version.toLowerCase().includes(q) ||
        String(row.position).includes(q)
      )
    })
  }, [filter, includedRows, preflightByRowId, query])

  const virtualizer = useVirtualizer({
    count: filteredRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 56,
    overscan: 12,
  })

  const issueCount = useMemo(
    () => (preflight?.items ?? []).filter((item) => item.issues.length > 0).length,
    [preflight],
  )

  const handleRefreshChangedHashes = useCallback(async () => {
    const changedIds = (preflight?.items ?? [])
      .filter((item) => item.issues.includes('hash-changed'))
      .map((item) => item.rowId)
    if (!changedIds.length) return
    setRefreshingHashes(true)
    try {
      const res = await api.refreshLocalHashes(collection.id, changedIds)
      if (!res.ok) {
        onNotify(stripIpcErrorPrefix(res.error) || 'Не удалось обновить хеши файлов.', true)
        return
      }
      onNotify(`Обновлены сведения файлов: ${formatCount(res.value)}.`)
      await runPreflight()
    } finally {
      setRefreshingHashes(false)
    }
  }, [collection.id, onNotify, preflight?.items, runPreflight])

  const handlePickTargetFolder = useCallback(async () => {
    const res = await api.pickFolder('Папка для подготовленных копий Spotify')
    if (res.ok && res.value) {
      setTargetParentDir(res.value)
    }
  }, [])

  const unresolvedTotal =
    summary.destinations.unresolved +
    summary.destinations.deferred +
    summary.destinations['local-pending']
  const needsTranscodeBlocked = Boolean(
    preflight &&
    preflight.needsTranscodeCount > 0 &&
    (!transcodeUnsupported || !preflight.ffmpeg.available || !preflight.ffmpeg.hasMp3Encoder),
  )
  const needsTagsBlocked = Boolean(
    preflight && preflight.needsTagsCount > 0 && !preflight.ffmpeg.available,
  )
  const hasBlockingPreflight = Boolean(
    (preflight && preflight.blockingCount > 0) || needsTranscodeBlocked || needsTagsBlocked,
  )
  const activeTransferBlocked = Boolean(transferJob && transferJob.state !== 'complete')

  const canStartTransfer =
    spotifyConnected &&
    includedRows.length > 0 &&
    unresolvedTotal === 0 &&
    playlistName.trim().length > 0 &&
    !hasBlockingPreflight &&
    !checkingPreflight &&
    !starting &&
    !busy

  const handleConfirmTransfer = useCallback(async () => {
    if (!canStartTransfer) return
    setStarting(true)
    try {
      await onStartPipelineTransfer({
        playlistName: playlistName.trim(),
        targetParentDir: targetParentDir.trim() || undefined,
        transcodeUnsupported,
        hasLocal: localRows.length > 0,
      })
    } finally {
      setStarting(false)
    }
  }, [
    canStartTransfer,
    localRows.length,
    onStartPipelineTransfer,
    playlistName,
    targetParentDir,
    transcodeUnsupported,
  ])

  const renderRowPreviewButton = (row: TrackRow) => {
    if (row.working.destination === 'local' && row.working.local) {
      const playing = localAudio.isActive(row.working.local.path) && localAudio.playing
      return (
        <button
          type="button"
          onClick={() => void localAudio.toggle(row.working.local!.path)}
          title="Слушать локальный файл"
        >
          {playing ? (
            <Pause size={14} aria-hidden="true" />
          ) : (
            <Headphones size={14} aria-hidden="true" />
          )}
          {playing ? 'Пауза' : 'Файл'}
        </button>
      )
    }
    const trackId = row.working.spotify?.uri.split(':').pop() ?? ''
    if (!trackId) return null
    const active = spotifyPreview.isActive('chosen', trackId)
    const playing = active && spotifyPreview.playing
    return (
      <button
        type="button"
        onClick={() => spotifyPreview.toggle({ slot: 'chosen', trackId })}
        title="Слушать превью Spotify"
      >
        {playing ? (
          <Pause size={14} aria-hidden="true" />
        ) : (
          <Headphones size={14} aria-hidden="true" />
        )}
        {playing ? 'Пауза' : 'Превью'}
      </button>
    )
  }

  return (
    <div className="stage-page">
      <div className="page-heading stage-heading">
        <div>
          <button type="button" onClick={onBackToOverview} className="collection-back">
            <ArrowLeft size={14} aria-hidden="true" /> Все коллекции
          </button>
          <h1>Проверка готовой коллекции — {collection.name}</h1>
          <p>
            Итоговый состав в точном порядке VK: {formatRecordsCount(includedRows.length)} (Spotify:{' '}
            {formatCount(spotifyRows.length)}, локальные: {formatCount(localRows.length)}
            {summary.destinations.excluded > 0
              ? `, исключено: ${formatCount(summary.destinations.excluded)}`
              : ''}
            )
          </p>
        </div>
        <div className="heading-actions">
          {transferJob && (
            <button type="button" onClick={() => onSelectStage('transfer')}>
              К текущему переносу
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="primary"
            disabled={!canStartTransfer || activeTransferBlocked}
            onClick={() => void handleConfirmTransfer()}
          >
            {starting ? (
              <Loader2 size={16} className="spinning" aria-hidden="true" />
            ) : (
              <ArrowRight size={16} aria-hidden="true" />
            )}
            {starting ? 'Подготовка…' : 'Перенести в Spotify'}
          </button>
        </div>
      </div>

      <CollectionStageBar
        stage="verify"
        summary={summary}
        transferJob={transferJob}
        onSelectStage={onSelectStage}
      />

      <div className="verify-layout">
        <section className="verify-list-pane" aria-label="Итоговый состав плейлиста">
          <div className="verify-list-toolbar">
            <div className="search-input">
              <Search size={16} aria-hidden="true" />
              <input
                aria-label="Фильтр готовой коллекции"
                placeholder="Поиск по исполнителю, названию или номеру…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div className="collection-facets" role="group" aria-label="Фильтр итогового состава">
              <button
                type="button"
                aria-pressed={filter === 'all'}
                onClick={() => setFilter('all')}
              >
                Все <span>{formatCount(includedRows.length)}</span>
              </button>
              <button
                type="button"
                aria-pressed={filter === 'spotify'}
                onClick={() => setFilter('spotify')}
              >
                <SpotifyIcon size={14} /> Spotify <span>{formatCount(spotifyRows.length)}</span>
              </button>
              <button
                type="button"
                aria-pressed={filter === 'local'}
                onClick={() => setFilter('local')}
              >
                <FileAudio size={14} aria-hidden="true" /> Локальные{' '}
                <span>{formatCount(localRows.length)}</span>
              </button>
              {issueCount > 0 && (
                <button
                  type="button"
                  aria-pressed={filter === 'issues'}
                  onClick={() => setFilter('issues')}
                >
                  <AlertTriangle size={14} aria-hidden="true" /> Замечания{' '}
                  <span>{formatCount(issueCount)}</span>
                </button>
              )}
            </div>
          </div>

          <div ref={scrollRef} className="verify-virtual-scroll">
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                position: 'relative',
                width: '100%',
              }}
            >
              {virtualizer.getVirtualItems().map((virtualRow) => {
                const row = filteredRows[virtualRow.index]
                const pf = preflightByRowId.get(row.id)
                const isRepeat = repeatRowIds.has(row.id)
                const isLocal = row.working.destination === 'local'
                return (
                  <div
                    key={row.id}
                    className={`verify-row ${pf && pf.issues.length > 0 ? 'has-issue' : ''}`}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: `${virtualRow.size}px`,
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                  >
                    <span className="verify-row-pos">№{row.position}</span>
                    <div className="verify-row-title">
                      <strong>
                        {row.working.artist || 'Без исполнителя'} —{' '}
                        {row.working.title || 'Без названия'}
                        {row.working.version ? ` (${row.working.version})` : ''}
                      </strong>
                      <small>
                        {isLocal
                          ? `Локальный файл: ${row.working.local!.path}`
                          : `Spotify: ${row.working.spotify!.artists.join(', ')} — ${row.working.spotify!.title}`}
                        {pf && pf.issues.length > 0 ? ` · ${pf.message}` : ''}
                      </small>
                    </div>
                    <div className="verify-row-badges">
                      {isRepeat && <span className="compat-tag neutral">Повтор</span>}
                      <span className={`status-tag ${isLocal ? 'local' : 'spotify'}`}>
                        {isLocal ? 'Локальный' : 'Spotify'}
                      </span>
                      <span className="verify-row-dur">
                        {formatDuration(
                          isLocal
                            ? (row.working.local?.duration ?? row.source.duration)
                            : (row.working.spotify?.duration ?? row.source.duration),
                        )}
                      </span>
                    </div>
                    <div className="verify-row-actions">
                      {renderRowPreviewButton(row)}
                      {isLocal && pf && pf.issues.includes('missing-file') && (
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={() => void onLinkFile(row.id).then(() => runPreflight())}
                        >
                          Указать файл
                        </button>
                      )}
                      <IconButton
                        title="Вернуть в разбор"
                        disabled={!!busy}
                        onClick={() => void onPatch([row.id], DECISION_PATCHES.reset)}
                      >
                        <RotateCcw size={14} aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        title="Исключить из переноса"
                        disabled={!!busy}
                        onClick={() => void onPatch([row.id], DECISION_PATCHES.exclude)}
                      >
                        <Ban size={14} aria-hidden="true" />
                      </IconButton>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </section>

        <aside className="verify-settings-pane" aria-label="Параметры переноса и проверка файлов">
          <h2>Параметры переноса</h2>
          <label className="field">
            Название нового плейлиста в Spotify
            <input
              maxLength={200}
              value={playlistName}
              onChange={(event) => setPlaylistName(event.target.value)}
            />
          </label>

          {!spotifyConnected && (
            <div className="preflight-alert warn" role="alert">
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <strong>Не подключён Spotify API</strong>
                <p>Для создания плейлиста подключи аккаунт Spotify в разделе «Подключения».</p>
                <button type="button" onClick={onOpenConnections}>
                  Открыть подключения
                </button>
              </div>
            </div>
          )}

          {activeTransferBlocked && (
            <div className="preflight-alert warn">
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <strong>Уже есть незавершённый перенос</strong>
                <p>Продолжи его на этапе «Перенос в Spotify» или архивируй старое задание.</p>
                <button type="button" onClick={() => onSelectStage('transfer')}>
                  Открыть перенос
                </button>
              </div>
            </div>
          )}

          {localRows.length > 0 && (
            <div className="preflight-block">
              <div className="preflight-header">
                <h3>Проверка локальных файлов</h3>
                <button
                  type="button"
                  disabled={checkingPreflight}
                  onClick={() => void runPreflight()}
                >
                  {checkingPreflight ? (
                    <Loader2 size={14} className="spinning" aria-hidden="true" />
                  ) : (
                    <RefreshCw size={14} aria-hidden="true" />
                  )}
                  Проверить
                </button>
              </div>

              {preflight && (
                <>
                  <ul className="preflight-stats">
                    <li>
                      <span>Готовы (MP3 / M4A):</span>
                      <strong>{formatCount(preflight.readyCount)}</strong>
                    </li>
                    {preflight.needsTranscodeCount > 0 && (
                      <li>
                        <span>Требуют конвертации в MP3:</span>
                        <strong>{formatCount(preflight.needsTranscodeCount)}</strong>
                      </li>
                    )}
                    {preflight.duplicateCount > 0 && (
                      <li>
                        <span>Повторов локальных треков:</span>
                        <strong>{formatCount(preflight.duplicateCount)}</strong>
                      </li>
                    )}
                    {preflight.missingCount > 0 && (
                      <li className="error">
                        <span>Файлы не найдены:</span>
                        <strong>{formatCount(preflight.missingCount)}</strong>
                      </li>
                    )}
                    {preflight.hashChangedCount > 0 && (
                      <li className="warn">
                        <span>Файлы изменились:</span>
                        <strong>{formatCount(preflight.hashChangedCount)}</strong>
                      </li>
                    )}
                  </ul>

                  {preflight.hashChangedCount > 0 && (
                    <div className="preflight-alert warn">
                      <AlertTriangle size={16} aria-hidden="true" />
                      <div>
                        <p>
                          Часть файлов изменилась на диске после привязки. Обнови их хеш или проверь
                          в списке слева.
                        </p>
                        <button
                          type="button"
                          disabled={refreshingHashes}
                          onClick={() => void handleRefreshChangedHashes()}
                        >
                          {refreshingHashes ? 'Обновляем…' : 'Обновить хеши'}
                        </button>
                      </div>
                    </div>
                  )}

                  {preflight.needsTranscodeCount > 0 && (
                    <div
                      className={`preflight-alert ${preflight.ffmpeg.available && preflight.ffmpeg.hasMp3Encoder ? 'ok' : 'warn'}`}
                    >
                      {preflight.ffmpeg.available && preflight.ffmpeg.hasMp3Encoder ? (
                        <CheckCheck size={16} aria-hidden="true" />
                      ) : (
                        <AlertTriangle size={16} aria-hidden="true" />
                      )}
                      <div>
                        <strong>
                          {preflight.ffmpeg.available && preflight.ffmpeg.hasMp3Encoder
                            ? `Найден ffmpeg (${preflight.ffmpeg.version})`
                            : 'Несовместимые со Spotify форматы'}
                        </strong>
                        <p>
                          Spotify Local Files поддерживает только MP3 и M4A (AAC).
                          {preflight.ffmpeg.available && preflight.ffmpeg.hasMp3Encoder
                            ? ' Можно автоматически перевести копии несовместимых файлов в MP3 320 кбит/с.'
                            : ` ${preflight.ffmpeg.error || 'Установи ffmpeg и укажи его в Настройках, либо привяжи MP3/M4A.'}`}
                        </p>
                        {preflight.ffmpeg.available && preflight.ffmpeg.hasMp3Encoder && (
                          <label className="preflight-checkbox">
                            <input
                              type="checkbox"
                              checked={transcodeUnsupported}
                              onChange={(event) => setTranscodeUnsupported(event.target.checked)}
                            />
                            <span>
                              Конвертировать несовместимые копии в MP3 320 кбит/с (исходники не
                              изменяются)
                            </span>
                          </label>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="preflight-folder-row">
                    <label className="field">
                      Папка для подготовленных копий Spotify
                      <input
                        readOnly
                        value={targetParentDir}
                        placeholder="Выберем папку при нажатии «Перенести в Spotify»"
                      />
                    </label>
                    <button type="button" onClick={() => void handlePickTargetFolder()}>
                      <FolderOpen size={15} aria-hidden="true" />
                      Выбрать папку
                    </button>
                  </div>

                  <p className="helper-text">
                    <ShieldCheck size={14} aria-hidden="true" /> Оригиналы не изменяются. Копиям
                    пропишутся чистые теги Исполнитель/Название и метка альбома{' '}
                    <code>VKSpot-{collection.id.slice(0, 8)}</code> (и <code>#2/#3</code> для
                    повторов), чтобы в Spotify добавить всё одним <code>Ctrl+A</code>.
                  </p>
                </>
              )}
            </div>
          )}

          <button
            type="button"
            className="primary verify-start-btn"
            disabled={!canStartTransfer || activeTransferBlocked}
            onClick={() => void handleConfirmTransfer()}
          >
            {starting ? (
              <Loader2 size={16} className="spinning" aria-hidden="true" />
            ) : (
              <ArrowRight size={16} aria-hidden="true" />
            )}
            {starting
              ? 'Готовим копии и запускаем…'
              : localRows.length > 0
                ? 'Подготовить копии и перенести'
                : 'Создать плейлист в Spotify'}
          </button>
        </aside>
      </div>
    </div>
  )
}

export default VerifyCollectionStage
