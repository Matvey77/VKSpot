import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Link2, Undo2, Upload } from 'lucide-react'
import type { Collection, CollectionStage, Working } from '../../../../shared/types'
import type { JobSummary, ViewState } from '../../../../shared/sync'
import { CollectionStageBar } from '../transfer/CollectionStageBar'
import type { ReviewReason, SearchResultGroup } from '../../../../core/matching'
import {
  analyzeRow,
  librarySortLabels,
  patchLeavesFilter,
  type LibraryFilter,
  type LibrarySort,
} from '../../../../core/library'
import { formatCount, formatRecordsCount, formatRecordsGenitive } from '../../../../shared/ru'
import { isRowDraftModified } from '../../state/drafts'
import ExplainedButton from '../../components/ui/ExplainedButton'
import IconButton from '../../components/ui/IconButton'
import CompletenessNotice from '../collections/CompletenessNotice'
import { LibraryEmptyState } from './LibraryEmptyState'
import { CollectionQuickFilters, LibraryToolbar } from './LibraryToolbar'
import {
  DECISION_PATCHES,
  isEditableEventTarget,
  isInteractiveSpaceTarget,
} from './review-decisions'
import SearchControls from './SearchControls'
import { SelectionBulkBar } from './SelectionBulkBar'
import { TrackTable } from './table/TrackTable'
import { Inspector } from './inspector/Inspector'
import { useLibraryRows } from './useLibraryRows'
import { useInspectorLayout } from './inspector/useInspectorLayout'

const AUTO_ADVANCE_KEY = 'vkspot_auto_advance'
const SHOW_SHORTCUTS_KEY = 'vkspot_show_shortcuts'

function readAutoAdvance(): boolean {
  try {
    return localStorage.getItem(AUTO_ADVANCE_KEY) !== 'false'
  } catch {
    return true
  }
}

function saveAutoAdvance(value: boolean): void {
  try {
    localStorage.setItem(AUTO_ADVANCE_KEY, String(value))
  } catch {
    /* Optional preference. */
  }
}

function readShowShortcuts(): boolean {
  try {
    return localStorage.getItem(SHOW_SHORTCUTS_KEY) !== 'false'
  } catch {
    return true
  }
}

function saveShowShortcuts(value: boolean): void {
  try {
    localStorage.setItem(SHOW_SHORTCUTS_KEY, String(value))
  } catch {
    /* Optional preference. */
  }
}

export type Filter = LibraryFilter

export interface LibraryViewProps {
  collection: Collection | undefined
  collectionId: string
  data: ViewState
  busy: string
  recentExportId: string | null
  onDismissRecentExport: () => void
  counts?: Record<Filter, number>
  transferJob?: JobSummary
  onSelectStage?: (stage: CollectionStage) => void
  focusId: string
  onFocusIdChange: (id: string) => void
  query: string
  onQueryChange: (q: string) => void
  filter: Filter
  onFilterChange: (f: Filter) => void
  resultFilter: 'all' | SearchResultGroup
  onResultFilterChange: (rf: 'all' | SearchResultGroup) => void
  selected: Set<string>
  onSelectedChange: React.Dispatch<React.SetStateAction<Set<string>>>
  onImportFile: () => void
  onOpenVK: () => void
  onOpenVKWindow?: () => void
  onTransferClick: () => void
  onUndo: () => void
  onOpenSpotifyPanel: (jobId?: string) => void
  onContinueSearch: (id: string, browser: boolean) => void
  onSearch: (ids: string[], background?: boolean) => Promise<string | undefined>
  onControlJob: (id: string, action: 'pause' | 'resume') => void
  onPatch: (ids: string[], value: Partial<Working>) => Promise<boolean>
  onConfirmMetadata: (ids: string[]) => Promise<boolean>
  onLinkFile: (rowId: string) => Promise<boolean>
  onBatchLinkLocal?: (items: { rowId: string; path: string }[]) => Promise<number | undefined>
  onOpenExternal: (url: string) => void
  onBackToOverview?: () => void
  onInspectorOverlayChange?: (open: boolean) => void
}

export function LibraryView({
  collection,
  collectionId,
  data,
  busy,
  recentExportId,
  onDismissRecentExport,
  counts,
  transferJob,
  onSelectStage,
  focusId,
  onFocusIdChange,
  query,
  onQueryChange,
  filter,
  onFilterChange,
  resultFilter,
  onResultFilterChange,
  selected,
  onSelectedChange,
  onImportFile,
  onOpenVK,
  onOpenVKWindow,
  onTransferClick,
  onUndo,
  onOpenSpotifyPanel,
  onContinueSearch,
  onSearch,
  onControlJob,
  onPatch,
  onConfirmMetadata,
  onLinkFile,
  onBatchLinkLocal,
  onOpenExternal,
  onBackToOverview,
  onInspectorOverlayChange,
}: LibraryViewProps) {
  const inspector = useInspectorLayout()
  const [reviewReason, setReviewReason] = useState<'all' | ReviewReason>('all')
  const [sort, setSort] = useState<LibrarySort>('vk')
  const [autoAdvance, setAutoAdvance] = useState(readAutoAdvance)
  const [showShortcuts, setShowShortcuts] = useState(readShowShortcuts)
  const vkToggleRef = useRef<(() => void) | null>(null)
  const spotifyToggleRef = useRef<(() => void) | null>(null)
  const lastFocusedIndexRef = useRef(-1)

  useEffect(() => {
    setReviewReason('all')
    setSort('vk')
  }, [collectionId])

  useEffect(() => {
    if (resultFilter !== 'review') setReviewReason('all')
  }, [resultFilter])

  const {
    baseCount,
    rows,
    visibleIndexById,
    deferredQuery,
    getRowById,
    matchingIds,
    resultCounts,
    destinationCounts,
    reviewReasonCounts,
    selectedMatches,
    hiddenSelected,
    summary,
  } = useLibraryRows(
    collection,
    data.settings.matchingRules,
    query,
    filter,
    resultFilter,
    selected,
    reviewReason,
    sort,
  )

  const focused = useMemo(() => (focusId ? getRowById(focusId) : undefined), [getRowById, focusId])
  const effectiveCounts = counts ?? summary.destinations
  const searchCounts = { pending: summary.groups.pending, resolved: summary.groups.ready }
  const focusedIndex = focusId ? (visibleIndexById.get(focusId) ?? -1) : -1
  useEffect(() => {
    if (!focusId) lastFocusedIndexRef.current = -1
    else if (focusedIndex >= 0) lastFocusedIndexRef.current = focusedIndex
  }, [focusId, focusedIndex])

  const { prevTargetIndex, nextTargetIndex } = useMemo(() => {
    if (!focused || !rows.length) return { prevTargetIndex: -1, nextTargetIndex: -1 }
    if (focusedIndex >= 0) {
      return {
        prevTargetIndex: focusedIndex > 0 ? focusedIndex - 1 : -1,
        nextTargetIndex: focusedIndex < rows.length - 1 ? focusedIndex + 1 : -1,
      }
    }
    const anchor = Math.max(0, Math.min(rows.length, lastFocusedIndexRef.current))
    return {
      prevTargetIndex: anchor > 0 ? anchor - 1 : -1,
      nextTargetIndex: anchor < rows.length ? anchor : -1,
    }
  }, [focused, focusedIndex, rows.length])

  const compactOverlayOpen = !!focused && inspector.overlay

  const overlayCallbackRef = useRef(onInspectorOverlayChange)
  overlayCallbackRef.current = onInspectorOverlayChange
  useEffect(() => {
    onInspectorOverlayChange?.(compactOverlayOpen)
  }, [compactOverlayOpen, onInspectorOverlayChange])
  useEffect(() => () => overlayCallbackRef.current?.(false), [])

  const confirmSelection = useCallback(async () => {
    const ids = [...selected]
    const ok = await onConfirmMetadata(ids)
    if (ok) {
      const applied = new Set(ids)
      onSelectedChange((current) => new Set([...current].filter((id) => !applied.has(id))))
    }
  }, [selected, onConfirmMetadata, onSelectedChange])

  const handleFocusRow = useCallback(
    (id: string) => {
      onFocusIdChange(id)
    },
    [onFocusIdChange],
  )

  const handleAutoAdvanceChange = useCallback((value: boolean) => {
    setAutoAdvance(value)
    saveAutoAdvance(value)
  }, [])

  const handleToggleShortcuts = useCallback(() => {
    setShowShortcuts((current) => {
      const next = !current
      saveShowShortcuts(next)
      return next
    })
  }, [])

  const closeInspector = useCallback(() => {
    const activeRow = document.querySelector<HTMLElement>('.table-row.focused')
    onFocusIdChange('')
    requestAnimationFrame(() => {
      const target = activeRow?.isConnected
        ? activeRow
        : document.querySelector<HTMLInputElement>('.library-tools input')
      target?.focus()
    })
  }, [onFocusIdChange])

  const navigateReview = useCallback(
    (index: number, action: 'prev' | 'next') => {
      const targetRow = rows[index]
      if (!targetRow) return
      handleFocusRow(targetRow.id)
      requestAnimationFrame(() => {
        const target =
          inspector.panel.current?.querySelector<HTMLButtonElement>(
            `button[data-inspector-action="${action}"]:not(:disabled)`,
          ) ??
          inspector.panel.current?.querySelector<HTMLButtonElement>(
            '.inspector-track-navigation button:not(:disabled)',
          ) ??
          inspector.panel.current?.querySelector<HTMLButtonElement>(
            'button[data-inspector-action="close"]',
          )
        target?.focus()
      })
    },
    [rows, handleFocusRow, inspector.panel],
  )

  const handleInspectorDecision = useCallback(
    async (value: Partial<Working>, options?: { advance?: boolean }): Promise<boolean> => {
      if (!focused) return false
      const currentId = focused.id
      const willLeave = patchLeavesFilter(filter, value)
      let nextId: string | null = null
      if (options?.advance && autoAdvance) {
        if (focusedIndex >= 0) {
          if (focusedIndex < rows.length - 1) {
            nextId = rows[focusedIndex + 1].id
          } else if (willLeave && focusedIndex > 0) {
            nextId = rows[focusedIndex - 1].id
          }
        } else if (rows.length > 0) {
          const anchor = Math.max(0, Math.min(rows.length - 1, lastFocusedIndexRef.current))
          nextId = rows[anchor]?.id ?? null
        }
      }
      const ok = await onPatch([currentId], value)
      if (!ok) return false
      if (willLeave && selected.has(currentId)) {
        onSelectedChange((current) => {
          if (!current.has(currentId)) return current
          const next = new Set(current)
          next.delete(currentId)
          return next
        })
      }
      if (nextId) onFocusIdChange(nextId)
      return true
    },
    [
      autoAdvance,
      filter,
      focused,
      focusedIndex,
      onFocusIdChange,
      onPatch,
      onSelectedChange,
      rows,
      selected,
    ],
  )

  const handleSelectQuickFilter = useCallback(
    (value: Filter) => {
      onFilterChange(value)
      onResultFilterChange('all')
      setReviewReason('all')
      onQueryChange('')
    },
    [onFilterChange, onResultFilterChange, onQueryChange],
  )

  const handleResultFilterChange = useCallback(
    (value: 'all' | SearchResultGroup) => {
      onResultFilterChange(value)
      if (value !== 'review') setReviewReason('all')
    },
    [onResultFilterChange],
  )

  const handleResetFilters = useCallback(() => {
    onQueryChange('')
    onFilterChange('all')
    onResultFilterChange('all')
    setReviewReason('all')
    setSort('vk')
  }, [onQueryChange, onFilterChange, onResultFilterChange])

  const handleSelectAllVisible = useCallback(
    () => onSelectedChange(new Set(rows.map((row) => row.id))),
    [onSelectedChange, rows],
  )

  const handleSelectMatches = useCallback(() => {
    onSelectedChange(new Set(matchingIds))
    onResultFilterChange('exact')
  }, [onSelectedChange, matchingIds, onResultFilterChange])

  const handleStartSearch = useCallback(() => {
    if (!collection) return
    void onSearch(
      collection.rows
        .filter((row) => analyzeRow(row, data.settings.matchingRules).group === 'pending')
        .map((row) => row.id),
      true,
    )
  }, [collection, data.settings.matchingRules, onSearch])

  const handleOpenBrowser = useCallback(() => onOpenSpotifyPanel(), [onOpenSpotifyPanel])
  const handleBrowserResume = useCallback(
    (id: string) => onContinueSearch(id, true),
    [onContinueSearch],
  )
  const handlePatchSelected = useCallback(
    async (value: Partial<Working>) => {
      const ids = [...selected]
      const ok = await onPatch(ids, value)
      if (ok && patchLeavesFilter(filter, value)) {
        const applied = new Set(ids)
        onSelectedChange((current) => new Set([...current].filter((id) => !applied.has(id))))
      }
    },
    [filter, onPatch, onSelectedChange, selected],
  )
  const handleRepeatSearch = useCallback(() => void onSearch([...selected]), [onSearch, selected])
  const handleKeepVisibleOnly = useCallback(
    () => onSelectedChange(new Set([...selected].filter((id) => visibleIndexById.has(id)))),
    [onSelectedChange, selected, visibleIndexById],
  )
  const handleClearSelection = useCallback(() => onSelectedChange(new Set()), [onSelectedChange])

  const keyDownRef = useRef<(event: KeyboardEvent) => void>(() => {})
  keyDownRef.current = (event: KeyboardEvent) => {
    if (!collection || busy) return
    if (document.querySelector('[role="dialog"]:not(.inspector)')) return

    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
      if (event.code === 'KeyZ' && !isEditableEventTarget(event.target)) {
        if (event.repeat) return
        event.preventDefault()
        onUndo()
      }
      return
    }

    if (event.ctrlKey || event.metaKey || event.altKey || isEditableEventTarget(event.target))
      return
    if (!focused) return

    if (event.code === 'ArrowDown' || event.code === 'KeyJ') {
      if (nextTargetIndex >= 0 && rows[nextTargetIndex]) {
        event.preventDefault()
        handleFocusRow(rows[nextTargetIndex].id)
      }
      return
    }
    if (event.code === 'ArrowUp' || event.code === 'KeyK') {
      if (prevTargetIndex >= 0 && rows[prevTargetIndex]) {
        event.preventDefault()
        handleFocusRow(rows[prevTargetIndex].id)
      }
      return
    }

    if (event.repeat) return

    const candidateIndex =
      event.code >= 'Digit1' && event.code <= 'Digit5'
        ? Number(event.code.slice(5)) - 1
        : event.code >= 'Numpad1' && event.code <= 'Numpad5'
          ? Number(event.code.slice(6)) - 1
          : -1
    if (candidateIndex >= 0) {
      const candidate = focused.working.candidates[candidateIndex]
      if (candidate && !focused.working.excluded && !isRowDraftModified(focused)) {
        event.preventDefault()
        void handleInspectorDecision(
          { spotify: candidate, destination: 'spotify' },
          { advance: true },
        )
      }
      return
    }

    if (event.code === 'KeyQ') {
      if (!focused.working.excluded && !isRowDraftModified(focused)) {
        event.preventDefault()
        void handleInspectorDecision(DECISION_PATCHES.localPending, { advance: true })
      }
      return
    }
    if (event.code === 'KeyW') {
      if (!focused.working.excluded && !isRowDraftModified(focused)) {
        event.preventDefault()
        void handleInspectorDecision(DECISION_PATCHES.defer, { advance: true })
      }
      return
    }
    if (event.code === 'KeyE') {
      event.preventDefault()
      void handleInspectorDecision(
        focused.working.excluded ? DECISION_PATCHES.restore : DECISION_PATCHES.exclude,
        { advance: !focused.working.excluded },
      )
      return
    }
    if (event.code === 'KeyR') {
      const hasDecision =
        focused.working.excluded ||
        focused.working.destination !== 'unresolved' ||
        focused.working.localPending ||
        focused.working.reviewDeferred
      if (hasDecision) {
        event.preventDefault()
        void handleInspectorDecision(DECISION_PATCHES.reset, { advance: false })
      }
      return
    }
    if (event.code === 'Space') {
      if (!isInteractiveSpaceTarget(event.target)) {
        if (event.shiftKey) {
          event.preventDefault()
          spotifyToggleRef.current?.()
        } else if (focused.source.availability !== 'blocked') {
          event.preventDefault()
          vkToggleRef.current?.()
        }
      }
    }
  }

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => keyDownRef.current(event)
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  const canSearch = data.settings.searchProvider === 'browser' || data.spotify.connected
  const unresolvedNonLocal = summary.destinations.unresolved + summary.destinations.deferred
  const localPendingCount = summary.destinations['local-pending']
  const nextStageLabel = transferJob
    ? 'Перенос в Spotify'
    : unresolvedNonLocal === 0 && localPendingCount > 0
      ? `Локальные файлы (${formatCount(localPendingCount)})`
      : unresolvedNonLocal === 0 && localPendingCount === 0
        ? 'Проверка коллекции'
        : 'Завершить разбор'
  const nextStageHint = transferJob
    ? 'Открыть экран переноса этой коллекции в Spotify.'
    : unresolvedNonLocal === 0 && localPendingCount > 0
      ? 'Разбор завершён. Переходи к подбору локальных файлов.'
      : unresolvedNonLocal === 0 && localPendingCount === 0
        ? 'Все записи готовы. Переходи к финальной проверке перед переносом.'
        : `Осталось разобрать: ${formatCount(unresolvedNonLocal)}. Выбери Spotify, «Нужен локальный файл» или «Исключить».`

  return (
    <>
      <div className="page-heading library-heading">
        <div>
          {onBackToOverview && (
            <button type="button" onClick={onBackToOverview} className="collection-back">
              <ArrowLeft size={14} aria-hidden="true" /> Все коллекции
            </button>
          )}
          <h1>{collection?.name ?? 'Твоя музыка, целиком'}</h1>
          <p>
            {collection
              ? `${formatRecordsCount(collection.rows.length)} · исходный порядок сохранён`
              : 'Сначала сохраним исходный список. Затем выберем путь для каждой записи.'}
          </p>
        </div>
        {collection ? (
          <div className="heading-actions library-actions">
            <ExplainedButton
              className="primary"
              hintLabel="Следующий этап переноса"
              hint={nextStageHint}
              reason={busy ? 'Дождись завершения текущего действия.' : undefined}
              onClick={onTransferClick}
            >
              {nextStageLabel}
              <ArrowRight size={16} aria-hidden="true" />
            </ExplainedButton>
            <IconButton title="Отменить последнюю правку" disabled={!!busy} onClick={onUndo}>
              <Undo2 size={18} aria-hidden="true" />
            </IconButton>
          </div>
        ) : (
          <div className="heading-actions">
            <button onClick={onImportFile} disabled={!!busy}>
              <Upload size={16} aria-hidden="true" />
              Импорт списка
            </button>
            <button className="primary" onClick={onOpenVK}>
              <Link2 size={16} aria-hidden="true" />
              Открыть VK
            </button>
          </div>
        )}
      </div>
      {collection && onSelectStage && (
        <CollectionStageBar
          stage="review"
          summary={summary}
          transferJob={transferJob}
          onSelectStage={onSelectStage}
        />
      )}
      {!collection ? (
        <LibraryEmptyState busy={!!busy} onImportFile={onImportFile} onOpenVK={onOpenVK} />
      ) : (
        <>
          {recentExportId === collection.id && collection.completeness.status === 'unverified' && (
            <CompletenessNotice
              completeness={collection.completeness}
              totalCount={collection.rows.length}
              onDismiss={onDismissRecentExport}
            />
          )}
          <CollectionQuickFilters
            query={query}
            filter={filter}
            resultFilter={resultFilter}
            destinationSummary={summary.destinations}
            onSelectQuickFilter={handleSelectQuickFilter}
          />
          <div className={`library-panel collection-work ${focused ? 'with-inspector' : ''}`}>
            <div className="table-workspace library-list-pane" inert={compactOverlayOpen}>
              <SearchControls
                compact
                collectionId={collection.id}
                jobs={data.jobs}
                busy={!!busy}
                connected={canSearch}
                provider={data.settings.searchProvider}
                onOpenBrowser={handleOpenBrowser}
                onBrowserResume={handleBrowserResume}
                pending={searchCounts.pending}
                resolved={searchCounts.resolved}
                total={collection.rows.length}
                autoResume={data.settings.autoResumeSearch}
                onStart={handleStartSearch}
                onControl={onControlJob}
              />
              <LibraryToolbar
                query={query}
                onQueryChange={onQueryChange}
                filter={filter}
                onFilterChange={onFilterChange}
                resultFilter={resultFilter}
                onResultFilterChange={handleResultFilterChange}
                reviewReason={reviewReason}
                onReviewReasonChange={setReviewReason}
                reviewReasonCounts={reviewReasonCounts}
                sort={sort}
                onSortChange={setSort}
                onResetFilters={handleResetFilters}
                baseCount={baseCount}
                destinationCounts={destinationCounts}
                resultCounts={resultCounts}
                visibleCount={rows.length}
                matchingCount={matchingIds.length}
                busy={!!busy}
                onSelectAllVisible={handleSelectAllVisible}
                onSelectMatches={handleSelectMatches}
              />
              {selected.size > 0 && (
                <SelectionBulkBar
                  selectedCount={selected.size}
                  hiddenSelected={hiddenSelected}
                  selectedMatches={selectedMatches}
                  busy={!!busy}
                  canRepeatSearch={canSearch}
                  onConfirmSelection={() => void confirmSelection()}
                  onPatchSelected={(value) => void handlePatchSelected(value)}
                  onRepeatSearch={handleRepeatSearch}
                  onKeepVisibleOnly={handleKeepVisibleOnly}
                  onClearSelection={handleClearSelection}
                />
              )}
              <TrackTable
                rows={rows}
                visibleIndexById={visibleIndexById}
                selected={selected}
                onSelect={onSelectedChange}
                focusedId={focusId}
                onFocus={handleFocusRow}
                onReview={handleFocusRow}
                resetKey={`${collectionId}:${deferredQuery}:${filter}:${resultFilter}:${reviewReason}:${sort}`}
                matchingRules={data.settings.matchingRules}
              />
              <footer className="collection-footer">
                <span>
                  {formatCount(rows.length)} из {formatRecordsGenitive(effectiveCounts.all)}
                  {effectiveCounts.excluded > 0 && (
                    <> · {formatCount(effectiveCounts.excluded)} исключено, сохранено в списке</>
                  )}
                </span>
                {sort === 'vk' ? (
                  <span>Порядок VK сохранён</span>
                ) : (
                  <span className="sort-order-note">
                    Вид: {librarySortLabels[sort].toLowerCase()} · порядок VK сохранён
                    <button
                      type="button"
                      className="text-button inline-reset-sort"
                      onClick={() => setSort('vk')}
                    >
                      Вернуть
                    </button>
                  </span>
                )}
              </footer>
            </div>
            {focused && (
              <>
                <div
                  className="inspector-resizer"
                  onPointerDown={inspector.startResize}
                  onKeyDown={inspector.resizeWithKeyboard}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Ширина инспектора"
                  aria-valuenow={inspector.width}
                  aria-valuemin={340}
                  aria-valuemax={800}
                  tabIndex={0}
                  title="Потяни, чтобы изменить ширину панели"
                />
                <Inspector
                  row={focused}
                  matchingRules={data.settings.matchingRules}
                  busy={!!busy}
                  jobs={data.jobs}
                  spotifyConnected={canSearch}
                  autoAdvance={autoAdvance}
                  onAutoAdvanceChange={handleAutoAdvanceChange}
                  showShortcuts={showShortcuts}
                  onToggleShortcuts={handleToggleShortcuts}
                  onClose={closeInspector}
                  onPatch={(value) => onPatch([focused.id], value)}
                  onQuickDecision={handleInspectorDecision}
                  onLink={() => void onLinkFile(focused.id)}
                  onDropLocalFile={
                    onBatchLinkLocal
                      ? (filePath) => void onBatchLinkLocal([{ rowId: focused.id, path: filePath }])
                      : undefined
                  }
                  onSearch={() => onSearch([focused.id])}
                  onExternal={onOpenExternal}
                  onOpenVK={onOpenVKWindow ?? onOpenVK}
                  theme={data.settings.theme}
                  vkToggleRef={vkToggleRef}
                  spotifyToggleRef={spotifyToggleRef}
                  width={inspector.width}
                  panelRef={inspector.panel}
                  layout={inspector.layout}
                  isOverlay={compactOverlayOpen}
                  onLayoutChange={inspector.changeLayout}
                  onPrevious={
                    prevTargetIndex >= 0 ? () => navigateReview(prevTargetIndex, 'prev') : undefined
                  }
                  onNext={
                    nextTargetIndex >= 0 ? () => navigateReview(nextTargetIndex, 'next') : undefined
                  }
                />
              </>
            )}
          </div>
        </>
      )}
    </>
  )
}

export default LibraryView
