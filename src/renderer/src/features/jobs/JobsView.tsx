import { Archive, ArrowRight, CheckCheck, ExternalLink, History, Pause, Play } from 'lucide-react'
import {
  autoSearch,
  jobMessage,
  resumeDisabledReason,
  retryDeadline,
} from '../../../../shared/job-status'
import { formatCount } from '../../../../shared/ru'
import type { ViewState } from '../../../../shared/sync'
import ExplainedButton from '../../components/ui/ExplainedButton'
import useRetryClock from '../../hooks/useRetryClock'
import { PlaylistRecovery } from './PlaylistRecovery'

interface JobsViewProps {
  data: ViewState
  busy: string
  onArchiveFinishedJobs: () => void
  onArchiveJob: (id: string) => void
  onPauseJob: (id: string) => void
  onResumeJob: (id: string) => void
  onContinueSearchInBrowser: (id: string) => void
  onOpenSpotifyPanel: (jobId: string) => void
  onOpenPlaylistDesktop: (playlistId: string) => void
  onOpenPlaylistWeb: (playlistId: string) => void
  onOpenTransferStage: (collectionId: string) => void
  onReconcileMixed: (id: string) => void
  onRecoverPlaylist: (jobId: string, playlistId: string) => void
  onSetAutoResume: (enabled: boolean) => void
  onGoToLibrary: () => void
}

export function JobsView({
  data,
  busy,
  onArchiveFinishedJobs,
  onArchiveJob,
  onPauseJob,
  onResumeJob,
  onContinueSearchInBrowser,
  onOpenSpotifyPanel,
  onOpenPlaylistDesktop,
  onOpenPlaylistWeb,
  onOpenTransferStage,
  onReconcileMixed,
  onRecoverPlaylist,
  onSetAutoResume,
  onGoToLibrary,
}: JobsViewProps) {
  const jobNow = useRetryClock(retryDeadline(data.jobs))
  const finishedCount = data.jobs.filter(
    (j) => j.state === 'complete' || j.state === 'failed',
  ).length

  return (
    <div className="content-page">
      <div
        className="section-header-row"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: '16px',
        }}
      >
        <div>
          <h1>Задания</h1>
          <p className="page-description">
            Прогресс сохраняется на диске. После остановки перенос сверяет уже добавленные записи.
          </p>
        </div>
        {finishedCount > 0 && (
          <button
            className="archive-finished-btn"
            disabled={!!busy}
            onClick={onArchiveFinishedJobs}
            title="Удалить завершённые и ошибочные задания из списка"
          >
            <Archive size={15} aria-hidden="true" />
            Архивировать завершённые ({finishedCount})
          </button>
        )}
      </div>
      {data.jobs.length === 0 ? (
        <div className="simple-empty">
          <History size={32} aria-hidden="true" />
          <h2>Заданий пока нет</h2>
          <p>Запусти поиск выбранных записей или проверь план переноса в коллекции.</p>
          <button onClick={onGoToLibrary}>
            К коллекции
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        </div>
      ) : (
        data.jobs.map((job) => {
          const isReordering = job.kind === 'transfer' && job.reconcilePhase === 'reordering'
          const progressMax = isReordering
            ? Math.max(1, job.reconcileTotal ?? 1)
            : Math.max(1, job.total || 1)
          const progressValue = isReordering ? (job.reconcileCursor ?? 0) : job.cursor
          return (
            <section className="job" key={job.id}>
              <div className="job-heading">
                <div>
                  <h2>
                    {job.kind === 'search'
                      ? 'Поиск кандидатов Spotify'
                      : job.localCount > 0
                        ? 'Смешанный перенос в Spotify'
                        : 'Перенос каталожных записей'}
                  </h2>
                  <span>
                    {data.collections.find((c) => c.id === job.collectionId)?.name} ·{' '}
                    {new Date(job.createdAt).toLocaleString('ru-RU')}
                  </span>
                </div>
                <span
                  className={`status-tag ${job.state === 'complete' ? 'spotify' : 'unresolved'}`}
                >
                  {isReordering
                    ? 'Сортировка'
                    : job.retryAt && job.retryAt > jobNow && job.state === 'paused'
                      ? 'Ожидание Spotify'
                      : {
                          running: 'Выполняется',
                          pausing: 'Останавливается',
                          paused: 'Пауза',
                          complete:
                            job.kind === 'transfer' &&
                            job.localCount > 0 &&
                            job.reconcilePhase !== 'verified'
                              ? 'Ждёт локальные'
                              : 'Завершено',
                          failed: 'Ошибка',
                          'needs-review': 'Нужна сверка',
                        }[job.state]}
                </span>
              </div>
              <progress max={progressMax} value={progressValue} aria-label="Прогресс задания" />
              <p aria-live="off">{jobMessage(job, jobNow, data.settings.autoResumeSearch)}</p>
              {job.kind === 'search' && job.backgroundSearch && (
                <label className="search-mode job-search-mode">
                  <input
                    type="checkbox"
                    checked={data.settings.autoResumeSearch}
                    disabled={!!busy}
                    onChange={(event) => onSetAutoResume(event.target.checked)}
                  />
                  Автопродолжение поиска
                </label>
              )}
              {job.state === 'needs-review' && (
                <PlaylistRecovery
                  busy={!!busy}
                  recover={(playlistId) => onRecoverPlaylist(job.id, playlistId)}
                />
              )}
              <div className="job-actions">
                <span>
                  {formatCount(progressValue)} /{' '}
                  {formatCount(isReordering ? (job.reconcileTotal ?? 0) : job.total)}
                </span>
                {job.kind === 'transfer' && (
                  <button type="button" onClick={() => onOpenTransferStage(job.collectionId)}>
                    Открыть этап переноса
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                )}
                {job.state === 'paused' &&
                  job.kind === 'search' &&
                  job.searchProvider !== 'browser' && (
                    <button disabled={!!busy} onClick={() => onContinueSearchInBrowser(job.id)}>
                      Продолжить через страницу Spotify
                    </button>
                  )}
                {job.state === 'paused' && job.searchProvider === 'browser' && (
                  <button onClick={() => onOpenSpotifyPanel(job.id)}>Открыть Spotify здесь</button>
                )}
                {job.state === 'paused' && autoSearch(job, data.settings.autoResumeSearch) && (
                  <button disabled={!!busy} onClick={() => onPauseJob(job.id)}>
                    Оставить на паузе
                  </button>
                )}
                {job.playlistId && (
                  <>
                    <button onClick={() => onOpenPlaylistDesktop(job.playlistId!)}>
                      Открыть в Spotify
                    </button>
                    <button onClick={() => onOpenPlaylistWeb(job.playlistId!)}>
                      В браузере
                      <ExternalLink size={14} aria-hidden="true" />
                    </button>
                  </>
                )}
                {job.kind === 'transfer' &&
                  job.state === 'complete' &&
                  job.localCount > 0 &&
                  job.reconcilePhase !== 'verified' && (
                    <button disabled={!!busy} onClick={() => onReconcileMixed(job.id)}>
                      <CheckCheck size={16} aria-hidden="true" />
                      Сверить смешанный порядок
                    </button>
                  )}
                {job.state === 'running' || isReordering ? (
                  <button onClick={() => onPauseJob(job.id)}>
                    <Pause size={16} aria-hidden="true" />
                    Пауза
                  </button>
                ) : job.state === 'paused' || job.state === 'failed' ? (
                  <ExplainedButton
                    hintLabel="Почему продолжение задания недоступно"
                    reason={resumeDisabledReason(
                      job,
                      data.jobs,
                      jobNow,
                      !!busy,
                      job.searchProvider === 'browser' || data.spotify.connected,
                      data.settings.autoResumeSearch,
                    )}
                    onClick={() => onResumeJob(job.id)}
                  >
                    <Play size={16} aria-hidden="true" />
                    Продолжить
                  </ExplainedButton>
                ) : null}
                {(job.state === 'complete' || job.state === 'failed') && !isReordering && (
                  <button
                    className="archive-job-btn"
                    disabled={!!busy}
                    onClick={() => onArchiveJob(job.id)}
                    title="Архивировать это задание"
                  >
                    <Archive size={14} aria-hidden="true" />
                    Архивировать
                  </button>
                )}
              </div>
            </section>
          )
        })
      )}
    </div>
  )
}

export default JobsView
