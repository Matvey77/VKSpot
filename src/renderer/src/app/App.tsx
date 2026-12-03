import { ArrowRight, LoaderCircle, X } from 'lucide-react'
import { useCallback, useEffect } from 'react'
import IconButton from '../components/ui/IconButton'
import { AppSidebar } from './AppSidebar'
import { findPausedBrowserJobId } from './browser-job'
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

  const handleImportFile = useCallback(() => {
    void importFile()
  }, [importFile])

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
        {data?.spotifyBrowser?.state === 'attention' &&
          !spotifyPanel &&
          data.spotifyBrowser.message !== dismissedHelp && (
            <div className="context-help" role="status">
              <span>
                {data.spotifyBrowser.reason === 'verification'
                  ? 'Spotify просит войти или пройти проверку.'
                  : data.spotifyBrowser.reason === 'load'
                    ? 'Не удалось загрузить страницу Spotify.'
                    : 'Не удалось прочитать результаты Spotify.'}
              </span>
              <button onClick={() => openSpotifyPanel(findPausedBrowserJobId(data.jobs))}>
                Открыть Spotify здесь <ArrowRight size={15} aria-hidden="true" />
              </button>
              <IconButton
                title="Скрыть подсказку"
                onClick={() => setDismissedHelp(data.spotifyBrowser!.message)}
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
