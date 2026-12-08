import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import {
  buildPreparedTagPlan,
  createCollection,
  diffMixedPlaylist,
  makePlan,
  mixedOrder,
  parseImport,
  planReorderMoves,
} from '../../src/core/collection'
import type { PlanItem } from '../../src/shared/types'

function buildSampleMixedCollection() {
  const preview = parseImport(
    JSON.stringify({
      expectedCount: 4,
      tracks: [
        { id: '1', artist: 'Band A', title: 'Track 1', duration: 200 },
        { id: '2', artist: 'Кино', title: 'Редкий микс', duration: 180 },
        { id: '3', artist: 'Band B', title: 'Track 2', duration: 210 },
        { id: '4', artist: 'Кино', title: 'Редкий микс', duration: 180 },
      ],
    }),
    '.json',
    'Mixed',
  )
  const collection = createCollection(preview)
  collection.rows[0].working = {
    ...collection.rows[0].working,
    destination: 'spotify',
    spotify: {
      uri: 'spotify:track:' + 'a'.repeat(22),
      title: 'Track 1',
      artists: ['Band A'],
      album: 'Alb',
      duration: 200,
      url: '',
    },
  }
  collection.rows[2].working = {
    ...collection.rows[2].working,
    destination: 'spotify',
    spotify: {
      uri: 'spotify:track:' + 'b'.repeat(22),
      title: 'Track 2',
      artists: ['Band B'],
      album: 'Alb',
      duration: 210,
      url: '',
    },
  }
  const localMeta = {
    path: 'D:/Music/rare.mp3',
    sha256: 'abc123',
    artist: '',
    title: '',
    duration: 180,
    codec: 'MP3',
    bitrate: 320000,
    size: 4096,
  }
  collection.rows[1].working = {
    ...collection.rows[1].working,
    destination: 'local',
    local: localMeta,
  }
  collection.rows[3].working = {
    ...collection.rows[3].working,
    destination: 'local',
    local: localMeta,
  }
  return collection
}

describe('prepared local tag plan, live diff, and mixed ordering', () => {
  it('assigns unique Album tags for repeating local tracks and matches them strictly in diffMixedPlaylist & mixedOrder', () => {
    const collection = buildSampleMixedCollection()
    const basePlan = makePlan(collection)
    const localItems = basePlan.filter((item) => item.destination === 'local')
    const { albumTag, tagsByRowId } = buildPreparedTagPlan(localItems, collection.id)

    expect(albumTag).toBe(`VKSpot-${collection.id.slice(0, 8)}`)
    expect(tagsByRowId[collection.rows[1].id].album).toBe(albumTag)
    expect(tagsByRowId[collection.rows[3].id].album).toBe(`${albumTag} #2`)

    const preparedByRowId = Object.fromEntries(
      localItems.map((item) => [
        item.rowId,
        {
          ...tagsByRowId[item.rowId],
          duration: item.local!.duration,
          filename: `${item.position}.mp3`,
          transcoded: false,
        },
      ]),
    )
    const plan = makePlan(collection, preparedByRowId)

    const enc = (value: string) => encodeURIComponent(value).replace(/%20/g, '+')
    const localUri1 = `spotify:local:${enc('Кино')}:${enc(albumTag)}:${enc('Редкий микс')}:180`
    const localUri2 = `spotify:local:${enc('Кино')}:${enc(`${albumTag} #2`)}:${enc('Редкий микс')}:180`
    const sp1 = 'spotify:track:' + 'a'.repeat(22)
    const sp2 = 'spotify:track:' + 'b'.repeat(22)

    // Before second repeat is added -> diff reports exact missing item.
    const partialDiff = diffMixedPlaylist(plan, [sp1, sp2, localUri1])
    expect(partialDiff.readyToReorder).toBe(false)
    expect(partialDiff.matchedLocalCount).toBe(1)
    expect(partialDiff.expectedLocalCount).toBe(2)
    expect(partialDiff.missingItems.map((item) => item.position)).toEqual([4])

    // Once both local URIs are added at the end (even swapped) -> readyToReorder and exact mixedOrder.
    const actual = [sp1, sp2, localUri2, localUri1]
    const fullDiff = diffMixedPlaylist(plan, actual)
    expect(fullDiff.readyToReorder).toBe(true)
    expect(fullDiff.missingItems).toEqual([])
    expect(fullDiff.extraUris).toEqual([])

    const desired = mixedOrder(plan, actual)
    expect(desired).toEqual([sp1, localUri1, sp2, localUri2])
  })

  it('falls back to artist+title+duration matching when legacy PlanItems have no prepared album tag', () => {
    const plan: PlanItem[] = [
      {
        rowId: 'r1',
        position: 1,
        artist: 'Artist',
        title: 'Rare',
        version: '',
        destination: 'local',
        uri: null,
        local: {
          path: 'a.mp3',
          sha256: '1',
          artist: 'Artist',
          title: 'Rare',
          duration: 120,
          codec: 'MP3',
          bitrate: 320000,
          size: 100,
        },
      },
    ]
    const actual = ['spotify:local:Artist:Original+Album:Rare:120']
    expect(diffMixedPlaylist(plan, actual).readyToReorder).toBe(true)
    expect(mixedOrder(plan, actual)).toEqual(actual)
  })
})

describe('planReorderMoves', () => {
  it('merges contiguous runs into a single rangeLength > 1 move', () => {
    const actual = ['a', 'b', 'x', 'y', 'z']
    const desired = ['x', 'y', 'z', 'a', 'b']
    const moves = planReorderMoves(actual, desired)
    expect(moves).toEqual([{ rangeStart: 2, insertBefore: 0, rangeLength: 3 }])
  })

  it('always transforms any permutation (including duplicates) into desired order', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f'), { minLength: 0, maxLength: 30 }),
        fc.integer({ min: 0, max: 10_000 }),
        (base, seed) => {
          const desired = [...base]
          const actual = [...base]
          let s = seed
          for (let i = actual.length - 1; i > 0; i--) {
            s = (s * 1664525 + 1013904223) >>> 0
            const j = s % (i + 1)
            ;[actual[i], actual[j]] = [actual[j], actual[i]]
          }
          const moves = planReorderMoves(actual, desired)
          const sim = [...actual]
          for (const move of moves) {
            expect(move.rangeLength).toBeGreaterThanOrEqual(1)
            expect(move.rangeStart).toBeGreaterThanOrEqual(0)
            expect(move.rangeStart + move.rangeLength).toBeLessThanOrEqual(sim.length)
            const block = sim.splice(move.rangeStart, move.rangeLength)
            sim.splice(move.insertBefore, 0, ...block)
          }
          expect(sim).toEqual(desired)
        },
      ),
    )
  })
})
