import { describe, expect, it } from 'vitest'
import { createCollection, parseImport } from '../../src/core/collection'
import { defaultMatchingRules } from '../../src/shared/defaults'
import {
  analyzeRow,
  destinationLabels,
  filterLibraryRows,
  formatDuration,
  parseSearchQuery,
  patchLeavesFilter,
  summarizeCollection,
} from '../../src/core/library'
import {
  searchResultLabels,
  searchText,
  type ReviewReason,
  type SearchResultGroup,
} from '../../src/core/matching'

function fixture() {
  const collection = createCollection(
    parseImport(
      Array.from({ length: 7 }, (_, i) => `Artist - Song ${i}`).join('\n'),
      '.txt',
      'Filters',
    ),
  )
  for (const row of collection.rows) {
    row.source.duration = 180
    row.working.searchedQuery = searchText(row.working)
    row.working.candidates = [
      {
        uri: 'spotify:track:' + 'a'.repeat(22),
        title: row.working.title,
        artists: ['Artist'],
        duration: 180,
        url: '',
        album: '',
      },
    ]
  }
  collection.rows[1].working.destination = 'spotify'
  collection.rows[1].working.spotify = collection.rows[1].working.candidates[0]
  collection.rows[2].working.excluded = true
  collection.rows[3].working.localPending = true
  collection.rows[4].working.reviewDeferred = true
  collection.rows[5].working.candidates = []
  collection.rows[5].source.availability = 'blocked'
  collection.rows[6].working.candidates = []
  collection.rows[6].working.searchedQuery = null
  return collection
}

describe('independent library filters', () => {
  it('retains search evidence after decisions, and matches text across title and artist fields', () => {
    const collection = fixture()
    const exact = filterLibraryRows(collection, defaultMatchingRules, 'Song Artist', 'all', 'exact')
    expect(exact.rows.map((row) => row.position)).toEqual([1, 2, 3, 4, 5])
    expect(exact.matchingIds).toEqual([collection.rows[0].id])
    expect(exact.destinationCounts).toMatchObject({
      all: 5,
      spotify: 1,
      excluded: 1,
      'local-pending': 1,
      deferred: 1,
    })
    expect(
      filterLibraryRows(collection, defaultMatchingRules, '', 'spotify', 'exact').rows,
    ).toEqual([collection.rows[1]])
    expect(
      filterLibraryRows(collection, defaultMatchingRules, '', 'excluded', 'exact').rows,
    ).toEqual([collection.rows[2]])
    expect(
      filterLibraryRows(collection, defaultMatchingRules, '', 'deferred', 'exact').rows,
    ).toEqual([collection.rows[4]])
    expect(
      filterLibraryRows(collection, defaultMatchingRules, '', 'blocked', 'missing').rows,
    ).toEqual([collection.rows[5]])
    expect(
      filterLibraryRows(collection, defaultMatchingRules, '', 'all', 'missing').matchingIds,
    ).toEqual([])
  })

  it('every facet count equals the actual row count after choosing that option', () => {
    const collection = fixture()
    const groups = ['all', ...Object.keys(searchResultLabels)] as ('all' | SearchResultGroup)[]
    for (const query of ['', 'Song 3', 'Artist Song', 'missing']) {
      for (const filter of Object.keys(destinationLabels) as (keyof typeof destinationLabels)[]) {
        for (const resultFilter of groups) {
          const result = filterLibraryRows(
            collection,
            defaultMatchingRules,
            query,
            filter,
            resultFilter,
          )
          for (const choice of Object.keys(
            destinationLabels,
          ) as (keyof typeof destinationLabels)[]) {
            expect(result.destinationCounts[choice]).toBe(
              filterLibraryRows(collection, defaultMatchingRules, query, choice, resultFilter).rows
                .length,
            )
          }
          for (const choice of groups) {
            expect(choice === 'all' ? result.baseCount : result.resultCounts[choice]).toBe(
              filterLibraryRows(collection, defaultMatchingRules, query, filter, choice).rows
                .length,
            )
          }
        }
      }
    }
  })

  it('counts summary.localPending consistently with destinations and excludes excluded rows', () => {
    const collection = createCollection(parseImport('A - One\nA - Two', '.txt', 'Summary'))
    collection.rows[0].working.localPending = true
    collection.rows[1].working.localPending = true
    collection.rows[1].working.excluded = true

    const summary = summarizeCollection(collection, defaultMatchingRules)
    expect(summary.localPending).toBe(1)
    expect(summary.destinations['local-pending']).toBe(1)
    expect(summary.destinations.excluded).toBe(1)
  })

  it('formats durations safely including invalid values and >= 1 hour tracks', () => {
    expect(formatDuration(null)).toBe('—')
    expect(formatDuration(Number.NaN)).toBe('—')
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('—')
    expect(formatDuration(-5)).toBe('—')
    expect(formatDuration(0)).toBe('0:00')
    expect(formatDuration(65)).toBe('1:05')
    expect(formatDuration(3599)).toBe('59:59')
    expect(formatDuration(3600)).toBe('1:00:00')
    expect(formatDuration(3900)).toBe('1:05:00')
  })

  it('computes lazy search across edited source.artist and Cyrillic/diacritic titles', () => {
    const collection = createCollection(
      parseImport(
        JSON.stringify([
          { artist: 'Original Кириллица', title: 'Йошкар-Ола', duration: 180 },
          { artist: 'JAŸ-Z', title: 'Café', duration: 200 },
        ]),
        '.json',
        'LazySearch',
      ),
    )
    collection.rows[0].working.artist = 'Edited Artist'

    // Empty-query pass and summary succeed before query filtering
    const summary = summarizeCollection(collection, defaultMatchingRules)
    expect(summary.destinations.all).toBe(2)
    expect(filterLibraryRows(collection, defaultMatchingRules, '', 'all', 'all').rows).toHaveLength(
      2,
    )

    // Filter by original source.artist even after working.artist changed
    const bySourceArtist = filterLibraryRows(
      collection,
      defaultMatchingRules,
      'кириллица',
      'all',
      'all',
    )
    expect(bySourceArtist.rows.map((r) => r.position)).toEqual([1])

    // Filter by working.title with Cyrillic й and diacritic NFKC/lowercase handling
    expect(
      filterLibraryRows(collection, defaultMatchingRules, 'йошкар', 'all', 'all').rows.map(
        (r) => r.position,
      ),
    ).toEqual([1])
    expect(
      filterLibraryRows(collection, defaultMatchingRules, 'café', 'all', 'all').rows.map(
        (r) => r.position,
      ),
    ).toEqual([2])
    expect(analyzeRow(collection.rows[0], defaultMatchingRules).search).toContain(
      'original кириллица',
    )
  })

  it('supports OR branches and leading-dash exclusions without breaking hyphenated names', () => {
    const collection = createCollection(
      parseImport(
        JSON.stringify([
          { artist: 'Кар-Мэн', title: 'Лондон, гудбай', duration: 180 },
          { artist: 'Artist A', title: 'Track (MASH)', duration: 180 },
          { artist: 'Artist B', title: 'Track [DJ edit]', duration: 180 },
          { artist: 'Artist B', title: 'Track [DJ edit] (Live)', duration: 180 },
        ]),
        '.json',
        'QuerySyntax',
      ),
    )

    expect(parseSearchQuery('кар-мэн')).toEqual([{ include: ['кар-мэн'], exclude: [] }])
    expect(parseSearchQuery('mash | edit -live')).toEqual([
      { include: ['mash'], exclude: [] },
      { include: ['edit'], exclude: ['live'] },
    ])

    expect(
      filterLibraryRows(collection, defaultMatchingRules, 'кар-мэн', 'all', 'all').rows.map(
        (r) => r.position,
      ),
    ).toEqual([1])
    expect(
      filterLibraryRows(
        collection,
        defaultMatchingRules,
        'mash | edit -live',
        'all',
        'all',
      ).rows.map((r) => r.position),
    ).toEqual([2, 3])
  })

  it('computes reviewReason sub-filters, visual sorting and filter departure checks', () => {
    const collection = createCollection(
      parseImport(
        JSON.stringify([
          { artist: 'Zed', title: 'Exact', duration: 180 },
          { artist: 'Beta', title: 'Version (Remix)', duration: 180 },
          { artist: 'Alpha', title: 'Almost', duration: 180 },
          { artist: 'Gamma', title: 'Mismatch', duration: 180 },
          { artist: 'Delta', title: 'Wrong Artist', duration: 180 },
        ]),
        '.json',
        'ReviewSubfilters',
      ),
    )
    const makeCand = (artist: string, title: string, duration = 180) => ({
      uri: 'spotify:track:' + 'a'.repeat(22),
      title,
      artists: [artist],
      duration,
      url: '',
      album: '',
    })
    collection.rows[0].working.candidates = [makeCand('Zed', 'Exact', 180)]
    collection.rows[1].working.candidates = [makeCand('Beta', 'Version', 180)]
    collection.rows[2].working.candidates = [makeCand('Alpha', 'Almost', 192)]
    collection.rows[3].working.candidates = [makeCand('Other', 'Unrelated', 180)]
    collection.rows[4].working.candidates = [makeCand('Other', 'Wrong Artist', 180)]
    for (const row of collection.rows) {
      row.working.searchedQuery = searchText(row.working)
    }

    const reviewAll = filterLibraryRows(collection, defaultMatchingRules, '', 'all', 'review')
    expect(reviewAll.reviewReasonCounts).toEqual({
      duration: 1,
      version: 1,
      artist: 1,
      mismatch: 1,
    })
    expect(reviewAll.rows.map((r) => r.position)).toEqual([2, 3, 4, 5])

    for (const [reason, expectedPos] of [
      ['duration', [3]],
      ['version', [2]],
      ['artist', [5]],
      ['mismatch', [4]],
    ] as [ReviewReason, number[]][]) {
      const filtered = filterLibraryRows(
        collection,
        defaultMatchingRules,
        '',
        'all',
        'review',
        reason,
      )
      expect(filtered.rows.map((r) => r.position)).toEqual(expectedPos)
    }

    const byArtist = filterLibraryRows(
      collection,
      defaultMatchingRules,
      '',
      'all',
      'all',
      'all',
      'artist',
    )
    expect(byArtist.rows.map((r) => r.working.artist)).toEqual([
      'Alpha',
      'Beta',
      'Delta',
      'Gamma',
      'Zed',
    ])

    const bySimilarity = filterLibraryRows(
      collection,
      defaultMatchingRules,
      '',
      'all',
      'all',
      'all',
      'similarity',
    )
    expect(bySimilarity.rows.map((r) => r.position)).toEqual([1, 3, 5, 2, 4])

    expect(patchLeavesFilter('all', { excluded: true })).toBe(false)
    expect(patchLeavesFilter('unresolved', { excluded: true })).toBe(true)
    expect(patchLeavesFilter('excluded', { excluded: true })).toBe(false)
    expect(patchLeavesFilter('excluded', { excluded: false })).toBe(true)
    expect(patchLeavesFilter('unresolved', { destination: 'unresolved', localPending: true })).toBe(
      true,
    )
    expect(
      patchLeavesFilter('local-pending', { destination: 'unresolved', localPending: true }),
    ).toBe(false)
    expect(patchLeavesFilter('unresolved', { destination: 'spotify' })).toBe(true)
  })

  it('preserves position tie-breakers for case-equal artists and exposes accurate visibleIndexById', () => {
    const collection = createCollection(
      parseImport(
        'artist - Track 1\nArtist - Track 2\nАртист 10 - Track 3\nАртист 2 - Track 4\nartist - Track 5',
        '.txt',
        'SortAndIndex',
      ),
    )
    collection.rows[0].working.searchedQuery = searchText(collection.rows[0].working)
    collection.rows[0].working.candidates = [
      {
        uri: 'spotify:track:' + 'a'.repeat(22),
        title: 'Different',
        artists: ['Other'],
        duration: 200,
        url: '',
        album: '',
      },
    ]
    collection.rows[4].working.searchedQuery = searchText(collection.rows[4].working)
    collection.rows[4].working.candidates = [
      {
        uri: 'spotify:track:' + 'b'.repeat(22),
        title: 'Track 5',
        artists: ['artist'],
        duration: 200,
        url: '',
        album: '',
      },
    ]

    const byArtist = filterLibraryRows(
      collection,
      defaultMatchingRules,
      '',
      'all',
      'all',
      'all',
      'artist',
    )
    expect(byArtist.rows.map((r) => r.position)).toEqual([4, 3, 1, 2, 5])
    for (let i = 0; i < byArtist.rows.length; i++) {
      expect(byArtist.visibleIndexById.get(byArtist.rows[i].id)).toBe(i)
    }

    const bySim = filterLibraryRows(
      collection,
      defaultMatchingRules,
      '',
      'all',
      'all',
      'all',
      'similarity',
    )
    expect(bySim.rows.map((r) => r.position)).toEqual([5, 1, 2, 3, 4])
    for (let i = 0; i < bySim.rows.length; i++) {
      expect(bySim.visibleIndexById.get(bySim.rows[i].id)).toBe(i)
    }
  })
})
