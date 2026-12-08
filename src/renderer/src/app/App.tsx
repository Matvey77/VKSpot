import { AlertTriangle, ArrowRight, LoaderCircle, WifiOff, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import IconButton from '../components/ui/IconButton'
import { api } from '../state/api'
import { AppSidebar } from './AppSidebar'
import { findPausedBrowserJobId } from './browser-job'
import { buildStartupConnectionWarning } from './connection-warning'
import { useWorkspaceController } from './useWorkspaceController'
import { WorkspaceDialogs } from './WorkspaceDialogs'
import { WorkspaceRoutes } from './WorkspaceRoutes'

export default function App() {
  const controller = useWorkspaceController()
  const {
    view,
    setView,
    goHome,
    openCollection,
    openCollectionsOverview,
    openedCollectionId,
    inspectorOverlayOpen,
    spotifyPanel,
    dismissedHelp,
    setDismissedHelp,
    notice,
    setNotice,
    busy,
    data,
    importFile,
    openSpotifyPanel,
    openVK,
  } = controller

  const [dismissedStartupWarning, setDismissedStartupWarning] = useState('')
  const [retryingChecks, setRetryingChecks] = useState(false)

  const handleImportFile = useCallback(() => {
    void importFile()
  }, [importFile])

  const startupWarning = buildStartupConnectionWarning(data)
  const showBrowserHelp =
    data?.spotifyBrowser?.state === 'attention' &&
    !spotifyPanel &&
    data.spotifyBrowser.message !== dismissedHelp

  const retryStartupChecks = useCallback(async () => {
    if (!startupWarning || retryingChecks) return
    setRetryingChecks(true)
    try {
      const checks: Promise<unknown>[] = []
      if (startupWarning.targets.vk) checks.push(api.checkVKConnection())
      if (startupWarning.targets.spotify) checks.push(api.checkSpotifyConnection())
      await Promise.allSettled(checks)
    } finally {
      setRetryingChecks(false)
    }
  }, [retryingChecks, startupWarning])

  useEffect(() => {
    if (!notice || notice.error) return
    const timer = setTimeout(
      () => setNotice((current) => (current === notice ? null : current)),
      5000,
    )
    return () => clearTimeout(timer)
  }, [notice, setNotice])

  return (
    <div className="app">
      <AppSidebar
        view={view}
        openedCollectionId={openedCollectionId}
        inert={!!spotifyPanel || inspectorOverlayOpen}
        busy={!!busy}
        data={data}
        onGoHome={goHome}
        onOpenCollectionsOverview={openCollectionsOverview}
        onOpenCollection={openCollection}
        onSetView={setView}
        onImportFile={handleImportFile}
        onOpenSpotifyPanel={openSpotifyPanel}
        onOpenVK={openVK}
      />
      <main className="workspace" inert={!!spotifyPanel}>
        {notice && (
          <div
            className={`notice ${notice.error ? 'error' : ''}`}
            role={notice.error ? 'alert' : 'status'}
          >
            <span>{notice.message}</span>
            <IconButton title="Закрыть сообщение" onClick={() => setNotice(null)}>
              <X size={16} aria-hidden="true" />
            </IconButton>
          </div>
        )}
        {showBrowserHelp && (
          <div className="context-help" role="status">
            <span>
              {data!.spotifyBrowser!.reason === 'verification'
                ? 'Spotify просит войти или пройти проверку.'
                : data!.spotifyBrowser!.reason === 'load'
                  ? 'Не удалось загрузить страницу Spotify.'
                  : 'Не удалось прочитать результаты Spotify.'}
            </span>
            <button onClick={() => openSpotifyPanel(findPausedBrowserJobId(data!.jobs))}>
              Открыть Spotify здесь <ArrowRight size={15} aria-hidden="true" />
            </button>
            <IconButton
              title="Скрыть подсказку"
              onClick={() => setDismissedHelp(data!.spotifyBrowser!.message)}
            >
              <X size={16} aria-hidden="true" />
            </IconButton>
          </div>
        )}
        {startupWarning &&
          !spotifyPanel &&
          !showBrowserHelp &&
          startupWarning.key !== dismissedStartupWarning && (
            <div
              className={`context-help startup-connection-warning ${
                startupWarning.severity === 'error' ? 'error' : ''
              }`}
              role="status"
            >
              {startupWarning.severity === 'error' ? (
                <WifiOff size={16} aria-hidden="true" />
              ) : (
                <AlertTriangle size={16} aria-hidden="true" />
              )}
              <span>{startupWarning.message}</span>
              {startupWarning.actionKind === 'vk' ? (
                <button type="button" onClick={openVK}>
                  {startupWarning.actionLabel} <ArrowRight size={15} aria-hidden="true" />
                </button>
              ) : view !== 'connections' ? (
                <button type="button" onClick={() => setView('connections')}>
                  {startupWarning.actionLabel} <ArrowRight size={15} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={retryingChecks}
                  onClick={() => void retryStartupChecks()}
                >
                  {retryingChecks ? 'Проверяем…' : 'Повторить проверку'}
                </button>
              )}
              <IconButton
                title="Скрыть предупреждение"
                onClick={() => setDismissedStartupWarning(startupWarning.key)}
              >
                <X size={16} aria-hidden="true" />
              </IconButton>
            </div>
          )}
        <WorkspaceRoutes controller={controller} />
        {busy && (
          <div className="activity" role="status">
            <LoaderCircle className="spinning" size={15} aria-hidden="true" />
            {busy === 'extract'
              ? 'Собираем записи из VK. Это может занять время…'
              : busy === 'connect'
                ? 'Подтверди вход в браузере…'
                : 'Выполняется…'}
          </div>
        )}
      </main>
      <WorkspaceDialogs controller={controller} />
    </div>
  )
}
