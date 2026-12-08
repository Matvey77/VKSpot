import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCheck,
  Copy,
  ExternalLink,
  FolderOpen,
  ListChecks,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Smartphone,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CollectionSummary } from '../../../../core/library'
import { jobMessage, resumeDisabledReason, retryDeadline } from '../../../../shared/job-status'
import { formatCount, formatRecordsCount, stripIpcErrorPrefix } from '../../../../shared/ru'
import type { JobSummary, ViewState } from '../../../../shared/sync'
import type {
  Collection,
  CollectionStage,
  PlaylistDiffReport,
  PrepareLocalProgressEvent,
  RepeatManualItem,
} from '../../../../shared/types'
import ExplainedButton from '../../components/ui/ExplainedButton'
import useRetryClock from '../../hooks/useRetryClock'
import { api } from '../../state/api'
import { PlaylistRecovery } from '../jobs/PlaylistRecovery'
import { CollectionStageBar } from './CollectionStageBar'

const PREPARE_PHASE_LABELS: Record<PrepareLocalProgressEvent['phase'], string> = {
  copy: 'Копирование файлов',
  tag: 'Запись ID3v2.3 тегов в копии',
  transcode: 'Конвертация копий в MP3 320 кбит/с',
  manifest: 'Сохранение плана переноса',
}

interface TransferStageProps {
  collection: Collection
  summary: CollectionSummary
  data: ViewState
  transferJob?: JobSummary
  prepareProgress: PrepareLocalProgressEvent | null
  repeatManualItems: RepeatManualItem[]
  busy: string
  onSelectStage: (stage: CollectionStage) => void
  onBackToOverview: () => void
  onPauseJob: (id: string) => void
  onResumeJob: (id: string) => void
  onRecoverPlaylist: (jobId: string, playlistId: string) => void
  onReconcileMixed: (id: string) => Promise<void>
  onOpenSpotifyDesktop: (playlistId?: string) => void
  onOpenPlaylistWeb: (playlistId: string) => void
  onOpenPreparedFolder: (folderPath: string) => void
  onPrepareLocalFallback: () => void
  onNotify: (message: string, error?: boolean) => void
}

export function TransferStage({
  collection,
  summary,
  data,
  transferJob,
  prepareProgress,
  repeatManualItems,
  busy,
  onSelectStage,
  onBackToOverview,
  onPauseJob,
  onResumeJob,
  onRecoverPlaylist,
  onReconcileMixed,
  onOpenSpotifyDesktop,
  onOpenPlaylistWeb,
  onOpenPreparedFolder,
  onPrepareLocalFallback,
  onNotify,
}: TransferStageProps) {
  const jobNow = useRetryClock(retryDeadline(data.jobs))
  const [diff, setDiff] = useState<PlaylistDiffReport | null>(null)
  const [checkingDiff, setCheckingDiff] = useState(false)
  const [autoCheck, setAutoCheck] = useState(false)
  const [copiedKey, setCopiedKey] = useState('')
  const [reconciling, setReconciling] = useState(false)
  const diffLockRef = useRef(false)

  const copyText = useCallback(
    async (key: string, value: string, label: string) => {
      try {
        await navigator.clipboard.writeText(value)
        setCopiedKey(key)
        onNotify(`${label} скопирован в буфер обмена.`)
        setTimeout(() => setCopiedKey((current) => (current === key ? '' : current)), 2500)
      } catch {
        onNotify('Не удалось скопировать в буфер обмена.', true)
      }
    },
    [onNotify],
  )

  const isWaitingLocal = Boolean(
    transferJob &&
    transferJob.state === 'complete' &&
    transferJob.localCount > 0 &&
    transferJob.reconcilePhase !== 'verified' &&
    transferJob.reconcilePhase !== 'reordering',
  )
  const isReordering = Boolean(
    transferJob && (transferJob.reconcilePhase === 'reordering' || reconciling),
  )
  const isVerifiedComplete = Boolean(
    transferJob &&
    transferJob.state === 'complete' &&
    (transferJob.localCount === 0 || transferJob.reconcilePhase === 'verified'),
  )

  const checkPlaylistDiff = useCallback(
    async (silent = false) => {
      if (!transferJob?.id || diffLockRef.current) return
      diffLockRef.current = true
      setCheckingDiff(true)
      try {
        const res = await api.inspectPlaylistDiff(transferJob.id)
        if (!res.ok) {
          setAutoCheck(false)
          if (!silent) {
            onNotify(stripIpcErrorPrefix(res.error) || 'Не удалось проверить плейлист.', true)
          }
          return
        }
        setDiff(res.value)
        if (res.value.readyToReorder) {
          setAutoCheck(false)
        }
      } finally {
        diffLockRef.current = false
        setCheckingDiff(false)
      }
    },
    [onNotify, transferJob?.id],
  )

  useEffect(() => {
    setDiff(null)
    setAutoCheck(false)
  }, [transferJob?.id])

  useEffect(() => {
    if (!autoCheck || !isWaitingLocal || !transferJob?.id) return
    const timer = setInterval(() => {
      void checkPlaylistDiff(true)
    }, 6000)
    return () => clearInterval(timer)
  }, [autoCheck, checkPlaylistDiff, isWaitingLocal, transferJob?.id])

  const handleRunReconcile = useCallback(async () => {
    if (!transferJob?.id) return
    setAutoCheck(false)
    setReconciling(true)
    try {
      await onReconcileMixed(transferJob.id)
    } finally {
      setReconciling(false)
    }
  }, [onReconcileMixed, transferJob?.id])

  const albumTag = transferJob?.localAlbumTag || `VKSpot-${collection.id.slice(0, 8)}`

  return (
    <div className="stage-page">
      <div className="page-heading stage-heading">
        <div>
          <button type="button" onClick={onBackToOverview} className="collection-back">
            <ArrowLeft size={14} aria-hidden="true" /> Все коллекции
          </button>
          <h1>Перенос в Spotify — {collection.name}</h1>
          <p>
            {isVerifiedComplete
              ? 'Плейлист полностью перенесён и сверен в исходном порядке VK.'
              : isReordering
                ? 'Расставляем каталожные и локальные записи в точном порядке.'
                : isWaitingLocal
                  ? 'Каталог перенесён. Осталось добавить подготовленные локальные файлы и сверить порядок.'
                  : 'Подготовка копий и перенос каталожных записей в приватный плейлист.'}
          </p>
        </div>
        {transferJob?.playlistId && (
          <div className="heading-actions">
            <button
              type="button"
              className="primary"
              onClick={() => onOpenSpotifyDesktop(transferJob.playlistId)}
            >
              Открыть в приложении Spotify
            </button>
            <button type="button" onClick={() => onOpenPlaylistWeb(transferJob.playlistId!)}>
              В браузере
              <ExternalLink size={14} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      <CollectionStageBar
        stage="transfer"
        summary={summary}
        transferJob={transferJob}
        onSelectStage={onSelectStage}
      />

      {prepareProgress && (
        <section className="transfer-card" aria-live="polite">
          <div className="transfer-card-head">
            <h2>
              <Loader2 size={18} className="spinning" aria-hidden="true" />
              Подготовка локальных копий для Spotify
            </h2>
            <span>
              {formatCount(prepareProgress.processed)} / {formatCount(prepareProgress.total)}
            </span>
          </div>
          <progress
            value={prepareProgress.processed}
            max={Math.max(1, prepareProgress.total)}
            aria-label="Прогресс подготовки копий"
          />
          <p>
            {PREPARE_PHASE_LABELS[prepareProgress.phase]}:{' '}
            <code>{prepareProgress.currentFile}</code>
          </p>
        </section>
      )}

      {!transferJob && !prepareProgress && (
        <section className="transfer-card">
          <h2>Перенос ещё не запущен</h2>
          <p>Вернись на шаг 3 «Проверка коллекции», чтобы задать параметры и начать перенос.</p>
          <button type="button" className="primary" onClick={() => onSelectStage('verify')}>
            Перейти к проверке коллекции
          </button>
        </section>
      )}

      {transferJob && (
        <section className="transfer-card">
          <div className="transfer-card-head">
            <div>
              <h2>{transferJob.playlistName || data.settings.playlistName}</h2>
              <small>
                Запущено {new Date(transferJob.createdAt).toLocaleString('ru-RU')} · Каталог:{' '}
                {formatCount(transferJob.total)} · Локальные: {formatCount(transferJob.localCount)}
              </small>
            </div>
            <span
              className={`status-tag ${isVerifiedComplete ? 'spotify' : transferJob.state === 'complete' ? 'local' : 'unresolved'}`}
            >
              {isVerifiedComplete
                ? 'Сверено'
                : isReordering
                  ? 'Сортировка'
                  : isWaitingLocal
                    ? 'Ждёт локальные'
                    : transferJob.retryAt &&
                        transferJob.retryAt > jobNow &&
                        transferJob.state === 'paused'
                      ? 'Ожидание Spotify'
                      : {
                          running: 'Выполняется',
                          pausing: 'Останавливается',
                          paused: 'Пауза',
                          complete: 'Каталог готов',
                          failed: 'Ошибка',
                          'needs-review': 'Нужна сверка',
                        }[transferJob.state]}
            </span>
          </div>

          {transferJob.total > 0 && !isReordering && (
            <progress
              max={transferJob.total || 1}
              value={transferJob.cursor}
              aria-label="Прогресс переноса каталога"
            />
          )}

          {isReordering && (
            <progress
              max={Math.max(1, transferJob.reconcileTotal ?? 1)}
              value={transferJob.reconcileCursor ?? 0}
              aria-label="Прогресс расстановки смешанного порядка"
            />
          )}

          <p>{jobMessage(transferJob, jobNow, data.settings.autoResumeSearch)}</p>

          {transferJob.state === 'needs-review' && (
            <PlaylistRecovery
              busy={!!busy}
              recover={(playlistId) => onRecoverPlaylist(transferJob.id, playlistId)}
            />
          )}

          <div className="button-row">
            {(transferJob.state === 'running' || isReordering) && (
              <button type="button" onClick={() => onPauseJob(transferJob.id)}>
                <Pause size={15} aria-hidden="true" />
                Пауза
              </button>
            )}
            {(transferJob.state === 'paused' || transferJob.state === 'failed') && (
              <ExplainedButton
                hintLabel="Почему продолжение недоступно"
                reason={resumeDisabledReason(
                  transferJob,
                  data.jobs,
                  jobNow,
                  !!busy,
                  data.spotify.connected,
                  data.settings.autoResumeSearch,
                )}
                onClick={() => onResumeJob(transferJob.id)}
              >
                <Play size={15} aria-hidden="true" />
                Продолжить
              </ExplainedButton>
            )}
          </div>
        </section>
      )}

      {isWaitingLocal && transferJob && (
        <section className="transfer-card local-bridge-card">
          <h2>Добавление локальных файлов в настольном Spotify</h2>
          <p className="helper-text">
            Spotify API не позволяет загружать локальные файлы напрямую. Все файлы уже подготовлены
            — добавь их в конец плейлиста одним массовым действием, а VKSpot затем сам расставит
            исходный порядок.
          </p>

          <div className="bridge-toolkit">
            <div className="bridge-step">
              <strong>1. Подключи папку копий в настройках Spotify → Локальные файлы</strong>
              {transferJob.localBundleFolder ? (
                <div className="bridge-copy-row">
                  <code>{transferJob.localBundleFolder}</code>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText('folder', transferJob.localBundleFolder!, 'Путь папки')
                    }
                  >
                    {copiedKey === 'folder' ? <Check size={14} /> : <Copy size={14} />}
                    {copiedKey === 'folder' ? 'Скопировано' : 'Скопировать путь'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenPreparedFolder(transferJob.localBundleFolder!)}
                  >
                    <FolderOpen size={14} aria-hidden="true" />
                    Открыть папку
                  </button>
                </div>
              ) : (
                <div className="button-row">
                  <button type="button" onClick={onPrepareLocalFallback}>
                    <FolderOpen size={15} aria-hidden="true" />
                    Подготовить папку копий
                  </button>
                </div>
              )}
            </div>

            <div className="bridge-step">
              <strong>
                2. В разделе «Локальные файлы» Spotify отфильтруй по метке коллекции, нажми{' '}
                <kbd>Ctrl+A</kbd> → ПКМ → «Добавить в плейлист»
              </strong>
              <div className="bridge-copy-row">
                <code>{albumTag}</code>
                <button
                  type="button"
                  onClick={() => void copyText('tag', albumTag, 'Фильтр коллекции')}
                >
                  {copiedKey === 'tag' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedKey === 'tag' ? 'Скопировано' : 'Скопировать фильтр'}
                </button>
                {transferJob.playlistId && (
                  <button
                    type="button"
                    onClick={() => onOpenSpotifyDesktop(transferJob.playlistId)}
                  >
                    Открыть плейлист в Spotify
                  </button>
                )}
              </div>
            </div>
          </div>

          {repeatManualItems.length > 0 && (
            <div className="preflight-alert warn">
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <strong>Повторы M4A без ffmpeg ({formatCount(repeatManualItems.length)})</strong>
                <p>
                  Эти файлы M4A остались с исходным альбомом; добавь каждый в плейлист указанное
                  число раз:
                </p>
                <ul className="diff-missing-list">
                  {repeatManualItems.map((item) => (
                    <li key={`${item.position}-${item.artist}-${item.title}`}>
                      №{item.position}: {item.artist} — {item.title} (всего ×{item.count})
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          <div className="diff-panel">
            <div className="diff-panel-header">
              <div>
                <h3>
                  <ListChecks size={17} aria-hidden="true" /> Проверка состава плейлиста
                </h3>
                {diff ? (
                  <p>
                    Локальные в плейлисте:{' '}
                    <strong>
                      {formatCount(diff.matchedLocalCount)} из{' '}
                      {formatCount(diff.expectedLocalCount)}
                    </strong>{' '}
                    · всего записей: {formatCount(diff.actualCount)} /{' '}
                    {formatCount(diff.expectedCount)}
                  </p>
                ) : (
                  <p>После добавления файлов в Spotify проверь состав плейлиста.</p>
                )}
              </div>
              <div className="button-row">
                <label className="preflight-checkbox">
                  <input
                    type="checkbox"
                    checked={autoCheck}
                    onChange={(event) => {
                      const checked = event.target.checked
                      setAutoCheck(checked)
                      if (checked) void checkPlaylistDiff(true)
                    }}
                  />
                  <span>Автопроверка каждые 6 с</span>
                </label>
                <button
                  type="button"
                  disabled={checkingDiff || !!busy}
                  onClick={() => void checkPlaylistDiff(false)}
                >
                  {checkingDiff ? (
                    <Loader2 size={15} className="spinning" aria-hidden="true" />
                  ) : (
                    <RefreshCw size={15} aria-hidden="true" />
                  )}
                  Проверить плейлист
                </button>
              </div>
            </div>

            {diff && !diff.catalogOk && diff.catalogMismatchMessage && (
              <p className="inline-warning">{diff.catalogMismatchMessage}</p>
            )}

            {diff && diff.missingItems.length > 0 && (
              <details className="diff-details" open={diff.missingItems.length <= 10}>
                <summary>
                  Не хватает в плейлисте: {formatRecordsCount(diff.missingItems.length)}
                </summary>
                <ul className="diff-missing-list">
                  {diff.missingItems.slice(0, 100).map((item) => (
                    <li key={item.rowId}>
                      <span>№{item.position}</span> — {item.artist} — {item.title}
                      {item.filename ? <code> ({item.filename})</code> : null}
                    </li>
                  ))}
                  {diff.missingItems.length > 100 && (
                    <li>… и ещё {formatCount(diff.missingItems.length - 100)}</li>
                  )}
                </ul>
              </details>
            )}

            {diff && diff.extraUris.length > 0 && (
              <p className="inline-warning">
                В плейлисте найдены лишние записи ({formatCount(diff.extraUris.length)}). Удали
                посторонние треки в Spotify и повтори проверку.
              </p>
            )}

            <div className="diff-actions">
              <button
                type="button"
                className="primary"
                disabled={!!busy || reconciling || (diff !== null && !diff.readyToReorder)}
                onClick={() => void handleRunReconcile()}
              >
                {reconciling ? (
                  <Loader2 size={16} className="spinning" aria-hidden="true" />
                ) : (
                  <CheckCheck size={16} aria-hidden="true" />
                )}
                {reconciling ? 'Расставляем порядок…' : 'Расставить в исходном порядке VK'}
              </button>
            </div>
          </div>
        </section>
      )}

      {isVerifiedComplete && transferJob && (
        <section className="transfer-card success-card">
          <div className="transfer-card-head">
            <h2>
              <CheckCheck size={20} aria-hidden="true" /> Перенос завершён и сверен
            </h2>
          </div>
          <p>
            Плейлист «{transferJob.playlistName || data.settings.playlistName}» готов: все записи
            стоят в исходном порядке VK, включая повторы.
          </p>
          {transferJob.localCount > 0 && (
            <details className="mobile-sync-details">
              <summary>
                <Smartphone size={15} aria-hidden="true" /> Как слушать локальные треки на телефоне
                (iOS / Android)
              </summary>
              <ol>
                <li>
                  Подключи компьютер и телефон к одной Wi-Fi сети (VPN на одном из устройств может
                  мешать синхронизации).
                </li>
                <li>
                  В мобильном Spotify открой Настройки → «Локальные файлы» и включи доступ к
                  локальным аудиофайлам.
                </li>
                <li>
                  Открой созданный плейлист на телефоне при включённом настольном Spotify и нажми
                  «Скачать».
                </li>
                <li>
                  Не удаляй подготовленную папку копий с компьютера, пока пользуешься локальными
                  треками.
                </li>
              </ol>
            </details>
          )}
        </section>
      )}
    </div>
  )
}

export default TransferStage
