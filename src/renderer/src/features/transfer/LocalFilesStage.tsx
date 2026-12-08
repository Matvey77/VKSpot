import {
  ArrowLeft,
  ArrowRight,
  Ban,
  Check,
  CheckCheck,
  Download,
  ExternalLink,
  FileAudio,
  FolderOpen,
  Headphones,
  Info,
  Loader2,
  Pause,
  RefreshCw,
  RotateCcw,
  Undo2,
  Upload,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { formatDuration, type CollectionSummary } from '../../../../core/library'
import { buildLocalSearchLinks } from '../../../../core/search-links'
import { formatCount, formatRecordsCount, stripIpcErrorPrefix } from '../../../../shared/ru'
import type { JobSummary } from '../../../../shared/sync'
import type {
  Collection,
  CollectionStage,
  ExportFormat,
  LocalFileCompatibility,
  LocalFolderMatchReport,
  LocalMatchReason,
  TrackRow,
  Working,
} from '../../../../shared/types'
import { api } from '../../state/api'
import IconButton from '../../components/ui/IconButton'
import { DECISION_PATCHES } from '../library/review-decisions'
import { useLocalAudioPreview } from '../library/inspector/useLocalAudioPreview'
import { CollectionStageBar } from './CollectionStageBar'

const REASON_LABELS: Record<LocalMatchReason, string> = {
  exact: 'Точное совпадение',
  'filename-only': 'Совпало только имя файла (без тегов)',
  duration: 'Отличается длительность',
  version: 'Отличается версия / ремикс',
  ambiguous: 'Несколько подходящих файлов',
  partial: 'Частичное совпадение',
}

const COMPAT_LABELS: Record<LocalFileCompatibility, { text: string; tone: string }> = {
  ready: { text: 'Готов для Spotify', tone: 'ok' },
  'needs-tags': { text: 'M4A без тегов', tone: 'warn' },
  'needs-transcode': { text: 'Нужна конвертация в MP3', tone: 'warn' },
}

type TabKey = 'exact' | 'review' | 'pending'

interface LocalFilesStageProps {
  collection: Collection
  summary: CollectionSummary
  transferJob?: JobSummary
  busy: string
  onSelectStage: (stage: CollectionStage) => void
  onBackToOverview: () => void
  onLinkFile: (rowId: string) => Promise<boolean>
  onBatchLink: (items: { rowId: string; path: string }[]) => Promise<number | undefined>
  onPatch: (ids: string[], value: Partial<Working>) => Promise<boolean>
  onUndo: () => void
  onExport: (format: ExportFormat) => void
  onOpenExternal: (url: string) => void
  onNotify: (message: string, error?: boolean) => void
}

export function LocalFilesStage({
  collection,
  summary,
  transferJob,
  busy,
  onSelectStage,
  onBackToOverview,
  onLinkFile,
  onBatchLink,
  onPatch,
  onUndo,
  onExport,
  onOpenExternal,
  onNotify,
}: LocalFilesStageProps) {
  const [report, setReport] = useState<LocalFolderMatchReport | null>(null)
  const [lastFolderPath, setLastFolderPath] = useState('')
  const [scanning, setScanning] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [tab, setTab] = useState<TabKey>('pending')
  const [selectedExact, setSelectedExact] = useState<Set<string>>(() => new Set())
  const [vkPlayingId, setVkPlayingId] = useState<string | null>(null)
  const [vkLoadingId, setVkLoadingId] = useState<string | null>(null)

  const pendingRows = useMemo(
    () =>
      collection.rows.filter(
        (row) =>
          !row.working.excluded &&
          row.working.destination === 'unresolved' &&
          row.working.localPending,
      ),
    [collection.rows],
  )
  const linkedLocalRows = useMemo(
    () =>
      collection.rows.filter(
        (row) => !row.working.excluded && row.working.destination === 'local' && row.working.local,
      ),
    [collection.rows],
  )

  const pendingIdSet = useMemo(() => new Set(pendingRows.map((row) => row.id)), [pendingRows])

  const stopVK = useCallback(() => {
    if (vkPlayingId || vkLoadingId) {
      setVkPlayingId(null)
      setVkLoadingId(null)
      void api.pauseVKTrack()
    }
  }, [vkLoadingId, vkPlayingId])

  const localAudio = useLocalAudioPreview(collection.id, stopVK)

  useEffect(() => {
    setReport(null)
    setLastFolderPath('')
    setSelectedExact(new Set())
    setTab('pending')
  }, [collection.id])

  useEffect(() => {
    return () => {
      void api.pauseVKTrack()
    }
  }, [])

  const applyReport = useCallback((next: LocalFolderMatchReport) => {
    setReport(next)
    setSelectedExact(new Set(next.exact.map((item) => item.rowId)))
    if (next.exact.length > 0) setTab('exact')
    else if (next.review.length > 0) setTab('review')
    else setTab('pending')
  }, [])

  const runScan = useCallback(
    async (options?: { folderPath?: string; paths?: string[] }) => {
      setScanning(true)
      try {
        const res = await api.scanLocalFolder(collection.id, options)
        if (!res.ok) {
          onNotify(stripIpcErrorPrefix(res.error) || 'Не удалось просканировать папку.', true)
          return
        }
        if (!res.value) return
        if (!options?.paths && res.value.folderPath) {
          setLastFolderPath(res.value.folderPath)
        }
        applyReport(res.value)
        onNotify(
          `Проверено аудиофайлов: ${formatCount(res.value.scannedFileCount)}. Точных совпадений: ${formatCount(res.value.exact.length)}, на проверке: ${formatCount(res.value.review.length)}.`,
        )
      } finally {
        setScanning(false)
      }
    },
    [applyReport, collection.id, onNotify],
  )

  const handleDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault()
      setDragging(false)
      const files = Array.from(event.dataTransfer.files)
      const paths = files
        .map((file) => {
          try {
            return api.getPathForFile(file)
          } catch {
            return ''
          }
        })
        .filter(Boolean)
      if (!paths.length) {
        onNotify('Не удалось прочитать пути перетаскиваемых файлов.', true)
        return
      }
      void runScan({ paths })
    },
    [onNotify, runScan],
  )

  const toggleVKPreview = useCallback(
    async (row: TrackRow) => {
      if (vkPlayingId === row.id) {
        setVkPlayingId(null)
        await api.pauseVKTrack()
        return
      }
      localAudio.stop()
      setVkLoadingId(row.id)
      const res = await api.playVKTrack({
        id: row.source.id,
        artist: row.source.artist,
        title: row.source.title,
        duration: row.source.duration,
        position: row.position,
      })
      setVkLoadingId(null)
      if (!res.ok || !res.value.playing) {
        setVkPlayingId(null)
        onNotify(
          res.ok
            ? res.value.error || 'Не удалось воспроизвести оригинал VK.'
            : stripIpcErrorPrefix(res.error),
          true,
        )
        return
      }
      setVkPlayingId(row.id)
    },
    [localAudio, onNotify, vkPlayingId],
  )

  const activeExact = useMemo(
    () => (report?.exact ?? []).filter((item) => pendingIdSet.has(item.rowId)),
    [pendingIdSet, report],
  )
  const activeReview = useMemo(
    () => (report?.review ?? []).filter((item) => pendingIdSet.has(item.rowId)),
    [pendingIdSet, report],
  )

  const rowById = useMemo(() => {
    const map = new Map<string, TrackRow>()
    for (const row of collection.rows) map.set(row.id, row)
    return map
  }, [collection.rows])

  const selectedExactCount = useMemo(
    () => activeExact.filter((item) => selectedExact.has(item.rowId)).length,
    [activeExact, selectedExact],
  )

  const confirmExactBatch = useCallback(async () => {
    const items = activeExact
      .filter((item) => selectedExact.has(item.rowId) && item.best)
      .map((item) => ({ rowId: item.rowId, path: item.best!.file.path }))
    if (!items.length) return
    const linked = await onBatchLink(items)
    if (linked) {
      setSelectedExact(new Set())
      if (activeReview.length > 0) setTab('review')
      else setTab('pending')
    }
  }, [activeExact, activeReview.length, onBatchLink, selectedExact])

  const totalLocalQueue = linkedLocalRows.length + pendingRows.length
  const unresolvedNonLocal = summary.destinations.unresolved + summary.destinations.deferred
  const canAdvanceToVerify =
    pendingRows.length === 0 &&
    unresolvedNonLocal === 0 &&
    summary.destinations.spotify + summary.destinations.local > 0

  return (
    <div className="stage-page">
      <div className="page-heading stage-heading">
        <div>
          <button type="button" onClick={onBackToOverview} className="collection-back">
            <ArrowLeft size={14} aria-hidden="true" /> Все коллекции
          </button>
          <h1>Локальные файлы — {collection.name}</h1>
          <p>
            Привязано {formatCount(linkedLocalRows.length)} из {formatCount(totalLocalQueue)} ·{' '}
            {pendingRows.length > 0
              ? `осталось подобрать ${formatRecordsCount(pendingRows.length)}`
              : 'все локальные записи готовы'}
          </p>
        </div>
        <div className="heading-actions">
          <IconButton title="Отменить последнюю правку (Ctrl+Z)" disabled={!!busy} onClick={onUndo}>
            <Undo2 size={18} aria-hidden="true" />
          </IconButton>
          <button
            type="button"
            className="primary"
            disabled={!canAdvanceToVerify || !!busy}
            title={
              !canAdvanceToVerify
                ? 'Сначала привяжи файл к каждой записи в очереди или исключи лишние.'
                : undefined
            }
            onClick={() => onSelectStage('verify')}
          >
            Проверка коллекции
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <CollectionStageBar
        stage="local"
        summary={summary}
        transferJob={transferJob}
        onSelectStage={onSelectStage}
      />

      <div className="stage-info-banner" role="note">
        <Info size={18} aria-hidden="true" />
        <div>
          <strong>Как получить аудиофайлы для этого этапа</strong>
          <p>
            VKSpot не скачивает аудиофайлы из VK — выкачка треков из VK осуществляется сторонними
            инструментами, либо можно использовать уже имеющиеся файлы со своего компьютера и
            легальных магазинов. Сложи нужные файлы в одну папку и укажи её ниже (или перетащи
            сюда): VKSpot сам сопоставит их со списком.
          </p>
        </div>
      </div>

      <section
        className={`local-dropzone ${dragging ? 'dragging' : ''}`}
        onDragOver={(event) => {
          event.preventDefault()
          if (!dragging) setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <div className="local-dropzone-main">
          <div className="local-progress-block">
            <div className="local-progress-labels">
              <span>Готовность локальных записей</span>
              <strong>
                {formatCount(linkedLocalRows.length)} / {formatCount(totalLocalQueue)}
              </strong>
            </div>
            <progress
              value={linkedLocalRows.length}
              max={Math.max(1, totalLocalQueue)}
              aria-label="Готовность локальных файлов"
            />
          </div>
          <div className="button-row">
            <button
              type="button"
              className="primary"
              disabled={scanning || !!busy || pendingRows.length === 0}
              onClick={() => void runScan()}
            >
              {scanning ? (
                <Loader2 size={16} className="spinning" aria-hidden="true" />
              ) : (
                <FolderOpen size={16} aria-hidden="true" />
              )}
              {scanning ? 'Сканируем папку…' : 'Выбрать папку с файлами'}
            </button>
            {lastFolderPath && (
              <button
                type="button"
                disabled={scanning || !!busy || pendingRows.length === 0}
                onClick={() => void runScan({ folderPath: lastFolderPath })}
                title={lastFolderPath}
              >
                <RefreshCw size={15} aria-hidden="true" />
                Пересканировать папку
              </button>
            )}
            <button
              type="button"
              disabled={!!busy || pendingRows.length === 0}
              onClick={() => onExport('local-pending-txt')}
            >
              <Download size={15} aria-hidden="true" />
              Список (TXT)
            </button>
            <button
              type="button"
              disabled={!!busy || pendingRows.length === 0}
              onClick={() => onExport('local-pending-csv')}
            >
              <Download size={15} aria-hidden="true" />
              Таблица (CSV)
            </button>
          </div>
        </div>
        <p className="local-dropzone-hint">
          <Upload size={14} aria-hidden="true" />
          {dragging
            ? 'Отпусти файлы или папку для автоматического сопоставления…'
            : lastFolderPath
              ? `Последняя папка: ${lastFolderPath} · можно перетащить новые файлы прямо сюда.`
              : 'Также можно перетащить аудиофайлы или папку прямо в эту область.'}
        </p>
      </section>

      {localAudio.error && (
        <p className="inline-warning" role="alert">
          {localAudio.error}
        </p>
      )}

      <div className="stage-tabs" role="tablist" aria-label="Разделы подбора локальных файлов">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'exact'}
          onClick={() => setTab('exact')}
        >
          Точные совпадения <span>{formatCount(activeExact.length)}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'review'}
          onClick={() => setTab('review')}
        >
          Нужна проверка <span>{formatCount(activeReview.length)}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'pending'}
          onClick={() => setTab('pending')}
        >
          Ожидают файл <span>{formatCount(pendingRows.length)}</span>
        </button>
      </div>

      <section className="stage-list-panel" role="tabpanel">
        {tab === 'exact' && (
          <>
            {activeExact.length === 0 ? (
              <div className="stage-empty">
                <FileAudio size={28} aria-hidden="true" />
                <h3>Точных совпадений пока нет</h3>
                <p>
                  Выбери папку со скачанными или сохранёнными аудиофайлами, чтобы VKSpot
                  автоматически нашёл пары.
                </p>
              </div>
            ) : (
              <>
                <div className="stage-list-toolbar">
                  <span>
                    Найдено однозначных совпадений:{' '}
                    <strong>{formatCount(activeExact.length)}</strong>. Найдено ≠ выбрано —
                    подтверди привязку кнопкой справа.
                  </span>
                  <div className="button-row">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedExact(
                          selectedExactCount === activeExact.length
                            ? new Set()
                            : new Set(activeExact.map((item) => item.rowId)),
                        )
                      }
                    >
                      {selectedExactCount === activeExact.length ? 'Снять всё' : 'Выбрать все'}
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={selectedExactCount === 0 || !!busy}
                      onClick={() => void confirmExactBatch()}
                    >
                      <CheckCheck size={16} aria-hidden="true" />
                      Привязать выбранные ({formatCount(selectedExactCount)})
                    </button>
                  </div>
                </div>
                <ul className="local-match-list">
                  {activeExact.map((item) => {
                    const candidate = item.best!
                    const compat = COMPAT_LABELS[candidate.file.compatibility]
                    const playing = localAudio.isActive(candidate.file.path) && localAudio.playing
                    return (
                      <li key={item.rowId} className="local-match-row">
                        <label className="local-match-check">
                          <input
                            type="checkbox"
                            checked={selectedExact.has(item.rowId)}
                            onChange={(event) =>
                              setSelectedExact((current) => {
                                const next = new Set(current)
                                if (event.target.checked) next.add(item.rowId)
                                else next.delete(item.rowId)
                                return next
                              })
                            }
                          />
                          <span className="local-match-pos">№{item.position}</span>
                        </label>
                        <div className="local-match-info">
                          <strong>
                            {item.artist || 'Без исполнителя'} — {item.title || 'Без названия'}
                            {item.version ? ` (${item.version})` : ''}
                          </strong>
                          <small className="local-match-file">
                            Файл: <code>{candidate.file.fileName}</code> ·{' '}
                            {formatDuration(candidate.file.duration)} ·{' '}
                            {candidate.file.codec || candidate.file.ext}
                          </small>
                        </div>
                        <span className={`compat-tag ${compat.tone}`}>{compat.text}</span>
                        <button
                          type="button"
                          onClick={() => void localAudio.toggle(candidate.file.path)}
                        >
                          {playing ? (
                            <Pause size={14} aria-hidden="true" />
                          ) : (
                            <Headphones size={14} aria-hidden="true" />
                          )}
                          {playing ? 'Пауза' : 'Слушать'}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
          </>
        )}

        {tab === 'review' && (
          <>
            {activeReview.length === 0 ? (
              <div className="stage-empty">
                <Check size={28} aria-hidden="true" />
                <h3>Спорных файлов нет</h3>
                <p>
                  Все найденные варианты либо совпали точно, либо находятся во вкладке «Ожидают
                  файл».
                </p>
              </div>
            ) : (
              <ul className="local-review-list">
                {activeReview.map((item) => {
                  const row = rowById.get(item.rowId)
                  const vkPlaying = vkPlayingId === item.rowId
                  const vkLoading = vkLoadingId === item.rowId
                  return (
                    <li key={item.rowId} className="local-review-card">
                      <div className="local-review-header">
                        <div>
                          <span className="local-match-pos">№{item.position}</span>{' '}
                          <strong>
                            {item.artist} — {item.title}
                            {item.version ? ` (${item.version})` : ''}
                          </strong>
                          <small> · оригинал VK: {formatDuration(item.sourceDuration)}</small>
                        </div>
                        <div className="button-row">
                          {item.reason && (
                            <span className="compat-tag warn">{REASON_LABELS[item.reason]}</span>
                          )}
                          {row && row.source.availability !== 'blocked' && (
                            <button
                              type="button"
                              disabled={vkLoading}
                              onClick={() => void toggleVKPreview(row)}
                            >
                              {vkLoading ? (
                                <Loader2 size={14} className="spinning" aria-hidden="true" />
                              ) : vkPlaying ? (
                                <Pause size={14} aria-hidden="true" />
                              ) : (
                                <Headphones size={14} aria-hidden="true" />
                              )}
                              {vkPlaying ? 'Пауза VK' : 'Слушать VK'}
                            </button>
                          )}
                        </div>
                      </div>
                      <ul className="local-candidate-sublist">
                        {item.candidates.map((cand) => {
                          const playing = localAudio.isActive(cand.file.path) && localAudio.playing
                          const compat = COMPAT_LABELS[cand.file.compatibility]
                          return (
                            <li key={cand.file.path}>
                              <div className="local-candidate-meta">
                                <code>{cand.file.fileName}</code>
                                <small>
                                  {cand.file.artist || '—'} — {cand.file.title || '—'} ·{' '}
                                  {formatDuration(cand.file.duration)} ·{' '}
                                  {cand.file.codec || cand.file.ext}
                                </small>
                              </div>
                              <span className={`compat-tag ${compat.tone}`}>{compat.text}</span>
                              <div className="button-row">
                                <button
                                  type="button"
                                  onClick={() => void localAudio.toggle(cand.file.path)}
                                >
                                  {playing ? (
                                    <Pause size={14} aria-hidden="true" />
                                  ) : (
                                    <Headphones size={14} aria-hidden="true" />
                                  )}
                                  {playing ? 'Пауза' : 'Слушать файл'}
                                </button>
                                <button
                                  type="button"
                                  className="primary"
                                  disabled={!!busy}
                                  onClick={() =>
                                    void onBatchLink([{ rowId: item.rowId, path: cand.file.path }])
                                  }
                                >
                                  <Check size={14} aria-hidden="true" />
                                  Выбрать
                                </button>
                              </div>
                            </li>
                          )
                        })}
                      </ul>
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}

        {tab === 'pending' && (
          <>
            {pendingRows.length === 0 ? (
              <div className="stage-empty success">
                <CheckCheck size={30} aria-hidden="true" />
                <h3>Все локальные записи закрыты</h3>
                <p>
                  Каждая включённая запись коллекции привязана к Spotify или к локальному файлу.
                  Переходи к финальной проверке всей коллекции перед переносом.
                </p>
                <button
                  type="button"
                  className="primary"
                  disabled={!canAdvanceToVerify || !!busy}
                  onClick={() => onSelectStage('verify')}
                >
                  Перейти к проверке коллекции
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
              </div>
            ) : (
              <ul className="local-match-list">
                {pendingRows.map((row) => {
                  const links = buildLocalSearchLinks(row.working)
                  const vkPlaying = vkPlayingId === row.id
                  const vkLoading = vkLoadingId === row.id
                  return (
                    <li key={row.id} className="local-match-row">
                      <span className="local-match-pos">№{row.position}</span>
                      <div className="local-match-info">
                        <strong>
                          {row.working.artist || 'Без исполнителя'} —{' '}
                          {row.working.title || 'Без названия'}
                          {row.working.version ? ` (${row.working.version})` : ''}
                        </strong>
                        <small>
                          Длительность: {formatDuration(row.source.duration)}
                          {row.source.availability === 'blocked' ? ' · недоступен в VK' : ''}
                        </small>
                        {links.length > 0 && (
                          <div className="local-search-links">
                            <span>Поиск копии:</span>
                            {links.map((link) => (
                              <button
                                key={link.id}
                                type="button"
                                className="text-button"
                                onClick={() => onOpenExternal(link.url)}
                              >
                                {link.label}
                                <ExternalLink size={12} aria-hidden="true" />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="button-row">
                        {row.source.availability !== 'blocked' && (
                          <button
                            type="button"
                            disabled={vkLoading}
                            onClick={() => void toggleVKPreview(row)}
                          >
                            {vkLoading ? (
                              <Loader2 size={14} className="spinning" aria-hidden="true" />
                            ) : vkPlaying ? (
                              <Pause size={14} aria-hidden="true" />
                            ) : (
                              <Headphones size={14} aria-hidden="true" />
                            )}
                            {vkPlaying ? 'Пауза' : 'VK'}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={() => void onLinkFile(row.id)}
                        >
                          <FileAudio size={14} aria-hidden="true" />
                          Привязать файл
                        </button>
                        <IconButton
                          title="Вернуть в разбор"
                          disabled={!!busy}
                          onClick={() => void onPatch([row.id], DECISION_PATCHES.reset)}
                        >
                          <RotateCcw size={15} aria-hidden="true" />
                        </IconButton>
                        <IconButton
                          title="Исключить из переноса"
                          disabled={!!busy}
                          onClick={() => void onPatch([row.id], DECISION_PATCHES.exclude)}
                        >
                          <Ban size={15} aria-hidden="true" />
                        </IconButton>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </section>
    </div>
  )
}

export default LocalFilesStage
