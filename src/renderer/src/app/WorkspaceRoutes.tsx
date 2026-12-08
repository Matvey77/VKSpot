import { LoaderCircle } from 'lucide-react'
import { lazy, Suspense, useCallback, useMemo } from 'react'
import { summarizeCollection, type LibraryFilter } from '../../../core/library'
import type { SearchResultGroup } from '../../../core/matching'
import type { CollectionStage, ExportFormat, ImportPreview, Settings } from '../../../shared/types'
import ErrorBoundary from '../components/ui/ErrorBoundary'
import CollectionsOverview from '../features/collections/CollectionsOverview'
import LibraryView from '../features/library/LibraryView'
import StartPage from '../features/start/StartPage'
import { api } from '../state/api'
import type { WorkspaceController } from './useWorkspaceController'

const Welcome = lazy(() => import('../features/start/Welcome'))
const ConnectionsView = lazy(() => import('../features/connections/ConnectionsView'))
const JobsView = lazy(() => import('../features/jobs/JobsView'))
const SettingsView = lazy(() => import('../features/settings/SettingsView'))
const LocalFilesStage = lazy(() => import('../features/transfer/LocalFilesStage'))
const VerifyCollectionStage = lazy(() => import('../features/transfer/VerifyCollectionStage'))
const TransferStage = lazy(() => import('../features/transfer/TransferStage'))

export function WorkspaceRoutes({ controller }: { controller: WorkspaceController }) {
  const {
    view,
    setView,
    showGuide,
    setShowGuide,
    goHome,
    openCollection,
    openCollectionStage,
    selectCollection,
    openCollectionsOverview,
    openReviewQueue,
    recentExportId,
    setRecentExportId,
    openedCollectionId,
    setOpenedCollectionId,
    collectionStage,
    setCollectionStage,
    setInspectorOverlayOpen,
    focusId,
    setFocusId,
    query,
    setQuery,
    filter,
    setFilter,
    resultFilter,
    setResultFilter,
    selected,
    setSelected,
    vkExpected,
    setVKExpected,
    vkProgress,
    prepareProgress,
    repeatManualItems,
    setNotice,
    busy,
    data,
    vkExpectedCount,
    invalidVKCount,
    run,
    collection,
    counts,
    patch,
    importFile,
    search,
    setAutoResume,
    beginSearch,
    continueSearch,
    openSpotifyPanel,
    confirmMetadata,
    linkFile,
    batchLinkLocalFiles,
    startPipelineTransfer,
    exported,
    renameCollection,
    deleteCollection,
    reorderCollections,
    openRepair,
    openVK,
    cancelVKExtraction,
    setPreview,
    prepareLocal,
  } = controller

  const handleNotify = useCallback(
    (message: string, error = false) => setNotice({ message, error }),
    [setNotice],
  )

  const handleStartVK = useCallback(() => {
    setView('connections')
    openVK()
  }, [openVK, setView])

  const handleStartLibrary = useCallback(() => {
    if (collection) {
      openCollectionStage(collection.id, 'review')
    } else {
      setView('library')
    }
  }, [collection, openCollectionStage, setView])

  const handleStartStage = useCallback(
    (stage: CollectionStage) => {
      if (!collection) return
      openCollectionStage(collection.id, stage)
    },
    [collection, openCollectionStage],
  )

  const handleStartReview = useCallback(
    (decision: LibraryFilter, result: 'all' | SearchResultGroup) => {
      openReviewQueue(decision, result, collection?.id)
    },
    [collection?.id, openReviewQueue],
  )

  const handleStartBrowser = useCallback(() => openSpotifyPanel(), [openSpotifyPanel])

  const handleStartTransfer = useCallback(() => {
    if (!collection) return
    const summary = summarizeCollection(collection, data?.settings.matchingRules)
    const activeJob = data?.jobs.find(
      (job) => job.collectionId === collection.id && job.kind === 'transfer',
    )
    if (activeJob) {
      openCollectionStage(collection.id, 'transfer')
      return
    }
    if (
      summary.destinations['local-pending'] > 0 &&
      summary.destinations.unresolved === 0 &&
      summary.destinations.deferred === 0
    ) {
      openCollectionStage(collection.id, 'local')
      return
    }
    openCollectionStage(collection.id, 'verify')
  }, [collection, data?.jobs, data?.settings.matchingRules, openCollectionStage])

  const handleShowGuide = useCallback(() => setShowGuide(true), [setShowGuide])
  const handleGoJobs = useCallback(() => setView('jobs'), [setView])
  const handleGoConnections = useCallback(() => setView('connections'), [setView])
  const handleGoLibrary = useCallback(() => setView('library'), [setView])

  const handleGuideNavigate = useCallback(
    (destination: 'library' | 'collections' | 'connections' | 'jobs') => {
      if (destination === 'collections') {
        openCollectionsOverview()
        return
      }
      if (destination === 'library') {
        setOpenedCollectionId(collection?.id ?? null)
        setCollectionStage('review')
      }
      setView(destination)
    },
    [collection?.id, openCollectionsOverview, setCollectionStage, setOpenedCollectionId, setView],
  )

  const handleImport = useCallback(() => {
    void importFile()
  }, [importFile])

  const handleExportCollection = useCallback(
    (id: string, format: ExportFormat) => exported(format, id),
    [exported],
  )

  const handleDismissRecentExport = useCallback(() => setRecentExportId(null), [setRecentExportId])

  const handleLibraryTransfer = useCallback(() => {
    if (!collection) return
    const summary = summarizeCollection(collection, data?.settings.matchingRules)
    const activeJob = data?.jobs.find(
      (job) => job.collectionId === collection.id && job.kind === 'transfer',
    )
    if (activeJob) {
      setCollectionStage('transfer')
      return
    }
    if (
      summary.destinations.unresolved + summary.destinations.deferred === 0 &&
      summary.destinations['local-pending'] > 0
    ) {
      setCollectionStage('local')
      return
    }
    if (
      summary.destinations.unresolved +
        summary.destinations.deferred +
        summary.destinations['local-pending'] ===
      0
    ) {
      setCollectionStage('verify')
      return
    }
    setNotice({
      message:
        'Для завершения разбора выбери совпадение Spotify, «Нужен локальный файл» или «Исключить» для каждой записи.',
      error: false,
    })
  }, [collection, data?.jobs, data?.settings.matchingRules, setCollectionStage, setNotice])

  const handleUndo = useCallback(() => {
    if (!collection) return
    void run('undo', () => api.undo(collection.id)).then((ok) => {
      if (ok === false) setNotice({ message: 'Нет изменений для отмены.', error: false })
    })
  }, [collection, run, setNotice])

  const handleControlJob = useCallback(
    (id: string, action: 'pause' | 'resume') =>
      void run('control', () => api.controlJob(id, action)),
    [run],
  )

  const handleOpenExternal = useCallback(
    (url: string) => void run('link', () => api.openExternal(url)),
    [run],
  )

  const handleOpenSpotifyDesktop = useCallback(
    (playlistId?: string) => void run('spotify-desktop', () => api.openSpotifyDesktop(playlistId)),
    [run],
  )

  const handleOpenPreparedFolder = useCallback(
    (folderPath: string) => void run('open-folder', () => api.openPreparedFolder(folderPath)),
    [run],
  )

  const handleBackToOverview = useCallback(() => {
    setOpenedCollectionId(null)
    setCollectionStage('review')
  }, [setCollectionStage, setOpenedCollectionId])

  const handleClearVK = useCallback(
    () => void run('clear', () => api.clearVK(), 'Сессия VK очищена.'),
    [run],
  )

  const handleSaveVKSettings = useCallback(
    (value: Settings) =>
      void run('settings', () => api.saveSettings(value), 'Настройки сети VK сохранены.'),
    [run],
  )

  const handleSaveSpotifySettings = useCallback(
    (value: Settings) =>
      void run('settings', () => api.saveSettings(value), 'Настройки Spotify сохранены.'),
    [run],
  )

  const handleConnectSpotify = useCallback(
    () => void run('connect', () => api.connectSpotify(), 'Spotify подключён.'),
    [run],
  )

  const handleDisconnectSpotify = useCallback(
    () => void run('disconnect', () => api.disconnectSpotify(), 'Spotify отключён.'),
    [run],
  )

  const handleOpenSpotifyDev = useCallback(
    () => void run('link', () => api.openExternal('https://developer.spotify.com/dashboard')),
    [run],
  )

  const handleCollectionsExtractVK = useCallback(() => {
    if (data?.vk?.state !== 'connected') {
      void run(
        'vk',
        () => api.openVK(),
        'Окно VK открыто. Войди в аккаунт, перейди в раздел «Моя музыка» и нажми «Выгрузить из VK» ещё раз.',
      )
      return
    }
    void run<ImportPreview | null>('extract', async () => {
      const result = await api.extractVK({ expectedCount: vkExpectedCount })
      if (!result.ok && /Сначала открой/i.test(result.error)) {
        setNotice({
          message:
            'Окно VK открыто. Перейди в раздел «Моя музыка» и нажми «Выгрузить из VK» ещё раз.',
          error: false,
        })
        return { ok: true as const, value: null }
      }
      return result
    }).then((value) => {
      if (value) setPreview(value)
    })
  }, [data?.vk?.state, run, setNotice, setPreview, vkExpectedCount])

  const handleArchiveFinishedJobs = useCallback(
    () =>
      void run(
        'archive-jobs',
        () => api.archiveFinishedJobs(),
        'Завершённые задания архивированы.',
      ),
    [run],
  )

  const handleArchiveJob = useCallback(
    (id: string) => void run('archive-job', () => api.archiveJob(id)),
    [run],
  )

  const handlePauseJob = useCallback(
    (id: string) => void run('pause', () => api.controlJob(id, 'pause')),
    [run],
  )

  const handleResumeJob = useCallback(
    (id: string) => void run('resume', () => api.controlJob(id, 'resume')),
    [run],
  )

  const handleContinueSearchInBrowser = useCallback(
    (id: string) => continueSearch(id, true),
    [continueSearch],
  )

  const handleOpenPlaylistWeb = useCallback(
    (playlistId: string) =>
      void run('link', () => api.openExternal(`https://open.spotify.com/playlist/${playlistId}`)),
    [run],
  )

  const handleReconcileMixed = useCallback(
    async (id: string) => {
      await run('mixed', () => api.reconcileMixed(id), 'Смешанный порядок сверён.')
    },
    [run],
  )

  const handleRecoverPlaylist = useCallback(
    (jobId: string, playlistId: string) =>
      void run(
        'recover',
        () => api.recoverPlaylist(jobId, playlistId),
        'Плейлист сверён. Теперь можно продолжить.',
      ),
    [run],
  )

  const handleSaveSettings = useCallback(
    (value: Settings) =>
      void run('settings', () => api.saveSettings(value), 'Настройки сохранены.'),
    [run],
  )

  const openedCollection =
    view === 'library' && openedCollectionId
      ? data?.collections.find((c) => c.id === openedCollectionId)
      : undefined

  const openedSummary = useMemo(
    () => summarizeCollection(openedCollection, data?.settings.matchingRules),
    [openedCollection, data?.settings.matchingRules],
  )

  const openedTransferJob = useMemo(
    () =>
      openedCollection
        ? data?.jobs.find(
            (job) => job.collectionId === openedCollection.id && job.kind === 'transfer',
          )
        : undefined,
    [data?.jobs, openedCollection],
  )

  return (
    <ErrorBoundary
      resetKey={`${view}:${showGuide ? 'guide' : 'main'}:${openedCollectionId ?? ''}:${collectionStage}`}
      onReset={goHome}
    >
      <Suspense
        fallback={
          <div className="loading" role="status">
            Открываем раздел…
          </div>
        }
      >
        {!data ? (
          <div className="loading" role="status">
            <LoaderCircle className="spinning" size={24} aria-hidden="true" />
            Открываем локальную коллекцию…
          </div>
        ) : (
          <>
            {view === 'welcome' && !showGuide && (
              <StartPage
                data={data}
                collection={collection}
                busy={!!busy}
                onImport={handleImport}
                onVK={handleStartVK}
                onLibrary={handleStartLibrary}
                onStage={handleStartStage}
                onCollections={openCollectionsOverview}
                onSelectCollection={selectCollection}
                onReview={handleStartReview}
                onSearch={beginSearch}
                onBrowser={handleStartBrowser}
                onResume={continueSearch}
                onTransfer={handleStartTransfer}
                onHelp={handleShowGuide}
                onJobs={handleGoJobs}
                onConnect={handleGoConnections}
              />
            )}
            {view === 'welcome' && showGuide && (
              <Suspense
                fallback={
                  <div role="status" className="loading">
                    Открываем руководство…
                  </div>
                }
              >
                <Welcome
                  theme={data.settings.theme}
                  hasCollection={!!collection}
                  busy={!!busy}
                  navigate={handleGuideNavigate}
                  importFile={handleImport}
                />
              </Suspense>
            )}
            {view === 'library' && !openedCollection && (
              <CollectionsOverview
                collections={data.collections}
                matchingRules={data.settings.matchingRules}
                onOpenCollection={openCollection}
                onRenameCollection={renameCollection}
                onDeleteCollection={deleteCollection}
                onReorderCollections={reorderCollections}
                onImportFile={handleImport}
                onExtractVK={handleCollectionsExtractVK}
                onOpenVK={openVK}
                onOpenRepair={openRepair}
                onExportCollection={handleExportCollection}
                busy={busy}
              />
            )}
            {view === 'library' && openedCollection && collectionStage === 'review' && (
              <LibraryView
                collection={openedCollection}
                collectionId={openedCollection.id}
                data={data}
                busy={busy}
                recentExportId={recentExportId}
                onDismissRecentExport={handleDismissRecentExport}
                counts={counts}
                transferJob={openedTransferJob}
                onSelectStage={setCollectionStage}
                focusId={focusId}
                onFocusIdChange={setFocusId}
                query={query}
                onQueryChange={setQuery}
                filter={filter}
                onFilterChange={setFilter}
                resultFilter={resultFilter}
                onResultFilterChange={setResultFilter}
                selected={selected}
                onSelectedChange={setSelected}
                onImportFile={handleImport}
                onOpenVK={handleGoConnections}
                onOpenVKWindow={openVK}
                onTransferClick={handleLibraryTransfer}
                onUndo={handleUndo}
                onOpenSpotifyPanel={openSpotifyPanel}
                onContinueSearch={continueSearch}
                onSearch={search}
                onControlJob={handleControlJob}
                onPatch={patch}
                onConfirmMetadata={confirmMetadata}
                onLinkFile={linkFile}
                onBatchLinkLocal={batchLinkLocalFiles}
                onOpenExternal={handleOpenExternal}
                onBackToOverview={handleBackToOverview}
                onInspectorOverlayChange={setInspectorOverlayOpen}
              />
            )}
            {view === 'library' && openedCollection && collectionStage === 'local' && (
              <LocalFilesStage
                collection={openedCollection}
                summary={openedSummary}
                transferJob={openedTransferJob}
                busy={busy}
                onSelectStage={setCollectionStage}
                onBackToOverview={handleBackToOverview}
                onLinkFile={linkFile}
                onBatchLink={batchLinkLocalFiles}
                onPatch={patch}
                onUndo={handleUndo}
                onExport={(format) => exported(format, openedCollection.id)}
                onOpenExternal={handleOpenExternal}
                onNotify={handleNotify}
              />
            )}
            {view === 'library' && openedCollection && collectionStage === 'verify' && (
              <VerifyCollectionStage
                collection={openedCollection}
                summary={openedSummary}
                settings={data.settings}
                spotifyConnected={data.spotify.connected}
                transferJob={openedTransferJob}
                busy={busy}
                onSelectStage={setCollectionStage}
                onBackToOverview={handleBackToOverview}
                onOpenConnections={handleGoConnections}
                onPatch={patch}
                onLinkFile={linkFile}
                onStartPipelineTransfer={startPipelineTransfer}
                onNotify={handleNotify}
              />
            )}
            {view === 'library' && openedCollection && collectionStage === 'transfer' && (
              <TransferStage
                collection={openedCollection}
                summary={openedSummary}
                data={data}
                transferJob={openedTransferJob}
                prepareProgress={prepareProgress}
                repeatManualItems={repeatManualItems}
                busy={busy}
                onSelectStage={setCollectionStage}
                onBackToOverview={handleBackToOverview}
                onPauseJob={handlePauseJob}
                onResumeJob={handleResumeJob}
                onRecoverPlaylist={handleRecoverPlaylist}
                onReconcileMixed={handleReconcileMixed}
                onOpenSpotifyDesktop={handleOpenSpotifyDesktop}
                onOpenPlaylistWeb={handleOpenPlaylistWeb}
                onOpenPreparedFolder={handleOpenPreparedFolder}
                onPrepareLocalFallback={prepareLocal}
                onNotify={handleNotify}
              />
            )}
            {view === 'connections' && (
              <ConnectionsView
                data={data}
                busy={busy}
                collection={collection}
                vkExpected={vkExpected}
                onVKExpectedChange={setVKExpected}
                invalidVKCount={invalidVKCount}
                vkExpectedCount={vkExpectedCount}
                vkProgress={vkProgress}
                onOpenVK={openVK}
                onExtractVK={controller.extractVKPreview}
                onClearVK={handleClearVK}
                onCancelVKExtraction={cancelVKExtraction}
                onSaveVKSettings={handleSaveVKSettings}
                onOpenSpotifyPanel={handleStartBrowser}
                onSaveSpotifySettings={handleSaveSpotifySettings}
                onConnectSpotify={handleConnectSpotify}
                onDisconnectSpotify={handleDisconnectSpotify}
                onOpenSpotifyDev={handleOpenSpotifyDev}
                onOpenSpotifyDesktop={() => handleOpenSpotifyDesktop()}
                onOpenLocalStage={() => collection && openCollectionStage(collection.id, 'local')}
              />
            )}
            {view === 'jobs' && (
              <JobsView
                data={data}
                busy={busy}
                onArchiveFinishedJobs={handleArchiveFinishedJobs}
                onArchiveJob={handleArchiveJob}
                onPauseJob={handlePauseJob}
                onResumeJob={handleResumeJob}
                onContinueSearchInBrowser={handleContinueSearchInBrowser}
                onOpenSpotifyPanel={openSpotifyPanel}
                onOpenPlaylistDesktop={handleOpenSpotifyDesktop}
                onOpenPlaylistWeb={handleOpenPlaylistWeb}
                onOpenTransferStage={(collectionId) =>
                  openCollectionStage(collectionId, 'transfer')
                }
                onReconcileMixed={(id) => void handleReconcileMixed(id)}
                onRecoverPlaylist={handleRecoverPlaylist}
                onSetAutoResume={setAutoResume}
                onGoToLibrary={handleGoLibrary}
              />
            )}
            {view === 'settings' && (
              <SettingsView
                settings={data.settings}
                dataPath={data.dataPath}
                busy={busy}
                onSaveSettings={handleSaveSettings}
              />
            )}
          </>
        )}
      </Suspense>
    </ErrorBoundary>
  )
}
