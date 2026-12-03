import { useCallback, useDeferredValue, useMemo } from 'react'
import type { Collection, MatchingRules, TrackRow } from '../../../../shared/types'
import {
  analyzeRow,
  filterLibraryRows,
  summarizeCollection,
  type LibraryFilter,
  type LibrarySort,
} from '../../../../core/library'
import type { ReviewReason, SearchResultGroup } from '../../../../core/matching'
import { getRowPositions } from '../../state/replica'

export function useLibraryRows(
  collection: Collection | undefined,
  rules: MatchingRules,
  query: string,
  filter: LibraryFilter,
  resultFilter: 'all' | SearchResultGroup,
  selected: Set<string>,
  reviewReason: 'all' | ReviewReason = 'all',
  sort: LibrarySort = 'vk',
) {
  const deferredQuery = useDeferredValue(query)
  const summary = useMemo(() => summarizeCollection(collection, rules), [collection, rules])
  const replicaPositions = getRowPositions(collection?.rows)
  const fallbackRowById = useMemo(() => {
    if (replicaPositions) return null
    const map = new Map<string, TrackRow>()
    for (const row of collection?.rows ?? []) map.set(row.id, row)
    return map
  }, [collection?.rows, replicaPositions])

  const getRowById = useCallback(
    (id: string): TrackRow | undefined => {
      if (!collection || !id) return undefined
      if (replicaPositions) {
        const index = replicaPositions.get(id)
        return index === undefined ? undefined : collection.rows[index]
      }
      return fallbackRowById?.get(id)
    },
    [collection, fallbackRowById, replicaPositions],
  )

  const filtered = useMemo(
    () =>
      filterLibraryRows(collection, rules, deferredQuery, filter, resultFilter, reviewReason, sort),
    [collection, rules, deferredQuery, filter, resultFilter, reviewReason, sort],
  )

  const selectedMatches = useMemo(() => {
    if (!selected.size || !collection?.rows.length) return 0
    let count = 0
    if (selected.size < collection.rows.length) {
      for (const id of selected) {
        const row = getRowById(id)
        if (row && analyzeRow(row, rules).group === 'exact') count++
      }
    } else {
      for (const row of collection.rows) {
        if (selected.has(row.id) && analyzeRow(row, rules).group === 'exact') count++
      }
    }
    return count
  }, [collection, getRowById, rules, selected])

  const hiddenSelected = useMemo(() => {
    if (!selected.size) return 0
    if (selected.size <= filtered.rows.length) {
      let hidden = 0
      for (const id of selected) {
        if (!filtered.visibleIndexById.has(id)) hidden++
      }
      return hidden
    }
    let visibleSelected = 0
    for (const row of filtered.rows) {
      if (selected.has(row.id)) visibleSelected++
    }
    return selected.size - visibleSelected
  }, [selected, filtered.rows, filtered.visibleIndexById])

  return { ...filtered, deferredQuery, getRowById, selectedMatches, hiddenSelected, summary }
}
