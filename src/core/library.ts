import { defaultMatchingRules } from '../shared/defaults'
import { type Collection, type MatchingRules, type TrackRow, type Working } from '../shared/types'
import {
  diagnoseReviewRow,
  reviewGroup,
  searchResultGroup,
  type ReviewDiagnosis,
  type ReviewReason,
  type ReviewGroup,
  type SearchResultGroup,
} from './matching'
import { hasNonAscii, matchingRulesMask } from './matching-normalize'

export type LibraryFilter =
  'all' | 'unresolved' | 'spotify' | 'local' | 'local-pending' | 'deferred' | 'excluded' | 'blocked'
export type LibrarySort = 'vk' | 'artist' | 'similarity'
export const librarySortLabels: Record<LibrarySort, string> = {
  vk: 'Порядок VK',
  artist: 'По исполнителю',
  similarity: 'Сначала похожие',
}
export const destinationLabels: Record<LibraryFilter, string> = {
  all: 'Все записи',
  unresolved: 'Нужен выбор',
  spotify: 'Spotify',
  local: 'Локальные',
  'local-pending': 'Нужен файл',
  deferred: 'На потом',
  excluded: 'Исключённые',
  blocked: 'Недоступные в VK',
}
export const emptyGroups = (): Record<ReviewGroup, number> => ({
  pending: 0,
  exact: 0,
  review: 0,
  missing: 0,
  'local-pending': 0,
  deferred: 0,
  ready: 0,
})
export const emptyDestinations = (): Record<LibraryFilter, number> => ({
  all: 0,
  unresolved: 0,
  spotify: 0,
  local: 0,
  'local-pending': 0,
  deferred: 0,
  excluded: 0,
  blocked: 0,
})
export const emptyReviewReasons = (): Record<ReviewReason, number> => ({
  duration: 0,
  version: 0,
  artist: 0,
  mismatch: 0,
})
export const destinationStatus = (row: TrackRow): LibraryFilter =>
  row.working.excluded
    ? 'excluded'
    : row.working.localPending && row.working.destination === 'unresolved'
      ? 'local-pending'
      : row.working.reviewDeferred && row.working.destination === 'unresolved'
        ? 'deferred'
        : row.working.destination
export const formatDuration = (seconds: number | null): string => {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.floor(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${minutes}:${String(secs).padStart(2, '0')}`
}

function normalizeSearchText(value: string): string {
  return hasNonAscii(value) ? value.normalize('NFKC').toLowerCase() : value.toLowerCase()
}

export type SearchQueryBranch = {
  include: string[]
  exclude: string[]
}

export function parseSearchQuery(raw: string): SearchQueryBranch[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  const normalized = normalizeSearchText(trimmed)
  const branches: SearchQueryBranch[] = []
  for (const rawBranch of normalized.split('|')) {
    const branchText = rawBranch.trim()
    if (!branchText) continue
    const include: string[] = []
    const exclude: string[] = []
    for (const token of branchText.split(/\s+/)) {
      if (!token) continue
      if (token.startsWith('-') && token.length > 1) {
        exclude.push(token.slice(1))
      } else {
        include.push(token)
      }
    }
    if (include.length > 0 || exclude.length > 0) {
      branches.push({ include, exclude })
    }
  }
  return branches
}

function matchesSearchQuery(haystack: string, branches: SearchQueryBranch[]): boolean {
  if (!branches.length) return true
  return branches.some(
    (branch) =>
      branch.include.every((term) => haystack.includes(term)) &&
      branch.exclude.every((term) => !haystack.includes(term)),
  )
}

function buildRowSearch(row: TrackRow): string {
  const { working, source } = row
  const parts = [working.artist, working.title]
  if (working.version) parts.push(working.version)
  if (source.artist !== working.artist) parts.push(source.artist)
  if (source.title !== working.title) parts.push(source.title)
  if (source.id) parts.push(source.id)
  if (working.note) parts.push(working.note)
  return normalizeSearchText(parts.join('\u0000'))
}

export type AnalyzedRow = {
  group: ReviewGroup
  searchGroup: SearchResultGroup
  destination: LibraryFilter
  readonly search: string
  readonly reviewDiagnosis: ReviewDiagnosis | null
}
const rowCache = new WeakMap<TrackRow, { key: number; result: AnalyzedRow }>()

/** Delta synchronization keeps these identities stable; only edited rows are recomputed. */
export function analyzeRow(
  row: TrackRow,
  rules: MatchingRules = defaultMatchingRules,
): AnalyzedRow {
  return analyzeRowWithKey(row, rules, matchingRulesMask(rules))
}

function analyzeRowWithKey(row: TrackRow, rules: MatchingRules, key: number): AnalyzedRow {
  const cache = rowCache.get(row)
  let result = cache?.key === key ? cache.result : undefined
  if (!result) {
    const group = reviewGroup(row, rules)
    const searchGroupValue =
      group === 'ready' || group === 'local-pending' || group === 'deferred'
        ? searchResultGroup(row, rules)
        : group
    let cachedSearch: string | null = null
    let cachedDiagnosis: ReviewDiagnosis | null | undefined = undefined
    result = {
      group,
      searchGroup: searchGroupValue,
      destination: destinationStatus(row),
      get search() {
        if (cachedSearch === null) {
          cachedSearch = buildRowSearch(row)
        }
        return cachedSearch
      },
      get reviewDiagnosis() {
        if (cachedDiagnosis === undefined) {
          cachedDiagnosis = searchGroupValue === 'review' ? diagnoseReviewRow(row, rules) : null
        }
        return cachedDiagnosis
      },
    }
    rowCache.set(row, { key, result })
  }
  return result
}

const artistCollator = new Intl.Collator('ru', { sensitivity: 'base', numeric: true })

function similarityRank(item: AnalyzedRow): number {
  switch (item.searchGroup) {
    case 'exact':
      return 0
    case 'review':
      switch (item.reviewDiagnosis?.reason) {
        case 'duration':
          return 1
        case 'artist':
          return 2
        case 'version':
          return 3
        default:
          return 4
      }
    case 'missing':
      return 5
    case 'pending':
      return 6
  }
}

export function patchLeavesFilter(filter: LibraryFilter, patch: Partial<Working>): boolean {
  if (filter === 'all' || filter === 'blocked') return false
  if (patch.excluded === true) return filter !== 'excluded'
  if (patch.excluded === false && patch.destination === undefined) return filter === 'excluded'
  if (patch.destination === 'spotify') return filter !== 'spotify'
  if (patch.destination === 'local') return filter !== 'local'
  if (patch.destination === 'unresolved') {
    if (patch.localPending) return filter !== 'local-pending'
    if (patch.reviewDeferred) return filter !== 'deferred'
    return filter !== 'unresolved'
  }
  return false
}

/** Facet counts include the text query and the other facet, but not their own selection. */
export function filterLibraryRows(
  collection: Collection | undefined,
  rules: MatchingRules,
  query: string,
  filter: LibraryFilter,
  resultFilter: 'all' | SearchResultGroup,
  reviewReason: 'all' | ReviewReason = 'all',
  sort: LibrarySort = 'vk',
) {
  const branches = parseSearchQuery(query)
  const resultCounts: Record<SearchResultGroup, number> = {
    pending: 0,
    exact: 0,
    review: 0,
    missing: 0,
  }
  const destinationCounts = emptyDestinations()
  const reviewReasonCounts = emptyReviewReasons()
  const key = matchingRulesMask(rules)
  const activeReason = resultFilter === 'review' ? reviewReason : 'all'
  const needDiagnosis = resultFilter === 'review' || sort === 'similarity'
  let baseCount = 0
  const rows: TrackRow[] = []
  const matchingIds: string[] = []
  for (const row of collection?.rows ?? []) {
    const item = analyzeRowWithKey(row, rules, key)
    if (branches.length && !matchesSearchQuery(item.search, branches)) continue
    const matchesDestination =
      filter === 'all' ||
      (filter === 'blocked' ? row.source.availability === 'blocked' : item.destination === filter)
    const matchesResult = resultFilter === 'all' || item.searchGroup === resultFilter
    const diagnosis = needDiagnosis && item.searchGroup === 'review' ? item.reviewDiagnosis : null
    const matchesReason = activeReason === 'all' || diagnosis?.reason === activeReason

    if (matchesResult && matchesReason) {
      destinationCounts.all++
      destinationCounts[item.destination]++
      if (row.source.availability === 'blocked') destinationCounts.blocked++
    }
    if (matchesDestination) {
      baseCount++
      resultCounts[item.searchGroup]++
      if (diagnosis) {
        reviewReasonCounts[diagnosis.reason]++
      }
    }
    if (matchesDestination && matchesResult && matchesReason) {
      rows.push(row)
      if (item.group === 'exact') matchingIds.push(row.id)
    }
  }

  if (sort === 'artist' && rows.length > 1) {
    const trimmedArtists = rows.map((row) => (row.working.artist || row.source.artist).trim())
    const uniqueArtists = [...new Set(trimmedArtists)].sort(artistCollator.compare)
    const artistRank = new Map<string, number>()
    let currentRank = 0
    for (let i = 0; i < uniqueArtists.length; i++) {
      if (i > 0 && artistCollator.compare(uniqueArtists[i - 1], uniqueArtists[i]) !== 0) {
        currentRank++
      }
      artistRank.set(uniqueArtists[i], currentRank)
    }
    const keyed = rows.map((row, index) => ({
      row,
      rank: artistRank.get(trimmedArtists[index])!,
    }))
    keyed.sort((a, b) => a.rank - b.rank || a.row.position - b.row.position)
    for (let i = 0; i < keyed.length; i++) rows[i] = keyed[i].row
  } else if (sort === 'similarity' && rows.length > 1) {
    const keyed = rows.map((row) => {
      const item = analyzeRowWithKey(row, rules, key)
      const rank = similarityRank(item)
      const diag = item.reviewDiagnosis
      return {
        row,
        rank,
        diff: rank === 1 ? (diag?.durationDifference ?? Number.POSITIVE_INFINITY) : 0,
        score: diag?.bestScore ?? 0,
      }
    })
    keyed.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank
      if (a.diff !== b.diff) return a.diff - b.diff
      if (a.score !== b.score) return b.score - a.score
      return a.row.position - b.row.position
    })
    for (let i = 0; i < keyed.length; i++) rows[i] = keyed[i].row
  }

  const visibleIndexById = new Map<string, number>()
  for (let i = 0; i < rows.length; i++) {
    visibleIndexById.set(rows[i].id, i)
  }

  return {
    baseCount,
    rows,
    visibleIndexById,
    matchingIds,
    resultCounts,
    destinationCounts,
    reviewReasonCounts,
  }
}

export type CollectionSummary = {
  groups: Record<ReviewGroup, number>
  destinations: Record<LibraryFilter, number>
  unresolved: number
  localPending: number
}
const summaryCache = new WeakMap<TrackRow[], Map<number, CollectionSummary>>()

export function summarizeCollection(
  collection: Collection | undefined,
  rules: MatchingRules = defaultMatchingRules,
): CollectionSummary {
  if (!collection)
    return {
      groups: emptyGroups(),
      destinations: emptyDestinations(),
      unresolved: 0,
      localPending: 0,
    }
  let cache = summaryCache.get(collection.rows)
  if (!cache) {
    cache = new Map()
    summaryCache.set(collection.rows, cache)
  }
  const key = matchingRulesMask(rules)
  let result = cache.get(key)
  if (!result) {
    result = {
      groups: emptyGroups(),
      destinations: emptyDestinations(),
      unresolved: 0,
      localPending: 0,
    }
    result.destinations.all = collection.rows.length
    for (const row of collection.rows) {
      const item = analyzeRowWithKey(row, rules, key)
      result.groups[item.group]++
      result.destinations[item.destination]++
      if (row.source.availability === 'blocked') result.destinations.blocked++
      if (!row.working.excluded && row.working.destination === 'unresolved') result.unresolved++
      if (item.destination === 'local-pending') result.localPending++
    }
    cache.set(key, result)
  }
  return result
}
