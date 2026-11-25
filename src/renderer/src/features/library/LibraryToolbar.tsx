import { ListFilter, Search, ShieldCheck, X } from 'lucide-react'
import {
  destinationLabels as labels,
  librarySortLabels,
  type LibraryFilter,
  type LibrarySort,
} from '../../../../core/library'
import {
  reviewReasonLabels,
  searchResultLabels,
  type ReviewReason,
  type SearchResultGroup,
} from '../../../../core/matching'
import { formatCount } from '../../../../shared/ru'
import { SpotifyIcon } from '../../components/brand/BrandIcons'
import ExplainedButton from '../../components/ui/ExplainedButton'
import IconButton from '../../components/ui/IconButton'

const quickFilters: LibraryFilter[] = ['all', 'unresolved', 'spotify', 'local', 'excluded']
const reviewReasons: ReviewReason[] = ['duration', 'version', 'artist', 'mismatch']

export function CollectionQuickFilters({
  query,
  filter,
  resultFilter,
  destinationSummary,
  onSelectQuickFilter,
}: {
  query: string
  filter: LibraryFilter
  resultFilter: 'all' | SearchResultGroup
  destinationSummary: Record<LibraryFilter, number>
  onSelectQuickFilter: (value: LibraryFilter) => void
}) {
  return (
    <div className="collection-navigation">
      <div className="collection-facets" role="group" aria-label="Быстрые фильтры коллекции">
        {quickFilters.map((value) => (
          <button
            key={value}
            aria-pressed={filter === value && resultFilter === 'all' && !query}
            onClick={() => onSelectQuickFilter(value)}
          >
            {value === 'spotify' && <SpotifyIcon size={15} />}
            {labels[value]}
            <span>{formatCount(destinationSummary[value])}</span>
          </button>
        ))}
      </div>
      <span className="collection-safety">
        <ShieldCheck size={15} aria-hidden="true" /> Оригинал сохранён
      </span>
    </div>
  )
}

export function LibraryToolbar({
  query,
  onQueryChange,
  filter,
  onFilterChange,
  resultFilter,
  onResultFilterChange,
  reviewReason,
  onReviewReasonChange,
  reviewReasonCounts,
  sort,
  onSortChange,
  onResetFilters,
  baseCount,
  destinationCounts,
  resultCounts,
  visibleCount,
  matchingCount,
  busy,
  onSelectAllVisible,
  onSelectMatches,
}: {
  query: string
  onQueryChange: (q: string) => void
  filter: LibraryFilter
  onFilterChange: (f: LibraryFilter) => void
  resultFilter: 'all' | SearchResultGroup
  onResultFilterChange: (rf: 'all' | SearchResultGroup) => void
  reviewReason: 'all' | ReviewReason
  onReviewReasonChange: (reason: 'all' | ReviewReason) => void
  reviewReasonCounts: Record<ReviewReason, number>
  sort: LibrarySort
  onSortChange: (sort: LibrarySort) => void
  onResetFilters: () => void
  baseCount: number
  destinationCounts: Record<LibraryFilter, number>
  resultCounts: Record<SearchResultGroup, number>
  visibleCount: number
  matchingCount: number
  busy: boolean
  onSelectAllVisible: () => void
  onSelectMatches: () => void
}) {
  const hasActiveControls =
    Boolean(query) ||
    filter !== 'all' ||
    resultFilter !== 'all' ||
    reviewReason !== 'all' ||
    sort !== 'vk'
  return (
    <>
      <div className="library-tools">
        <div className="search-input">
          <Search size={17} aria-hidden="true" />
          <input
            aria-label="Найти запись"
            placeholder="Исполнитель, название или ID VK · «|» или, «-слово» исключить"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="search-clear-btn"
              aria-label="Очистить поиск"
              title="Очистить поиск"
              onClick={() => onQueryChange('')}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        <label className="library-filter">
          <span>Решение о переносе</span>
          <div className="filter-select">
            <ListFilter size={16} aria-hidden="true" />
            <select
              aria-label="Решение о переносе"
              value={filter}
              onChange={(e) => onFilterChange(e.target.value as LibraryFilter)}
            >
              {Object.entries(labels).map(([key, name]) => (
                <option key={key} value={key}>
                  {name} ({formatCount(destinationCounts[key as LibraryFilter])})
                </option>
              ))}
            </select>
          </div>
        </label>
        <label className="library-filter">
          <span>Результат поиска</span>
          <select
            aria-label="Результат поиска"
            title="Последняя выдача Spotify. Этот фильтр применяется вместе с решением и текстовым поиском."
            value={resultFilter}
            onChange={(event) =>
              onResultFilterChange(event.target.value as 'all' | SearchResultGroup)
            }
          >
            <option value="all">Все результаты ({formatCount(baseCount)})</option>
            {Object.entries(searchResultLabels).map(([group, label]) => (
              <option key={group} value={group}>
                {label} ({formatCount(resultCounts[group as SearchResultGroup])})
              </option>
            ))}
          </select>
        </label>
        {hasActiveControls && (
          <IconButton title="Сбросить фильтры" onClick={onResetFilters}>
            <X size={16} aria-hidden="true" />
          </IconButton>
        )}
      </div>
      {resultFilter === 'review' && resultCounts.review > 0 && (
        <div className="review-subfilters" role="group" aria-label="Причина проверки">
          <button
            type="button"
            aria-pressed={reviewReason === 'all'}
            onClick={() => onReviewReasonChange('all')}
          >
            Все <span>{formatCount(resultCounts.review)}</span>
          </button>
          {reviewReasons.map((reason) => {
            const count = reviewReasonCounts[reason]
            return (
              <button
                key={reason}
                type="button"
                disabled={!count && reviewReason !== reason}
                aria-pressed={reviewReason === reason}
                onClick={() => onReviewReasonChange(reason)}
              >
                {reviewReasonLabels[reason]} <span>{formatCount(count)}</span>
              </button>
            )
          })}
        </div>
      )}
      <div className="table-selection-tools">
        <button disabled={!visibleCount || busy} onClick={onSelectAllVisible}>
          Выделить выборку ({formatCount(visibleCount)})
        </button>
        <ExplainedButton
          hintLabel="Почему нельзя выделить совпадения"
          reason={
            busy
              ? 'Дождись завершения текущего действия.'
              : !matchingCount
                ? 'В этой выборке пока нет записей «Совпадают данные». Можно изменить фильтры или дождаться результатов поиска.'
                : undefined
          }
          onClick={onSelectMatches}
        >
          Выделить совпадения ({formatCount(matchingCount)})
        </ExplainedButton>
        <label className="library-sort">
          <span>Порядок</span>
          <select
            aria-label="Сортировка списка"
            title="Меняет только порядок показа в таблице. Исходный порядок VK в архиве и переносе сохраняется."
            value={sort}
            onChange={(event) => onSortChange(event.target.value as LibrarySort)}
          >
            {Object.entries(librarySortLabels).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <span className="selection-help">
          Shift + клик — выделить диапазон. Подтверждаются только записи без решения.
        </span>
      </div>
    </>
  )
}
