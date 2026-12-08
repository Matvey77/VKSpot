import { formatCount, formatRecordsCount } from '../../shared/ru'
import type {
  Collection,
  PlanItem,
  PlaylistDiffMissingItem,
  PlaylistDiffReport,
  PreparedLocalTag,
} from '../../shared/types'

const norm = (value: string) => value.normalize('NFC').trim().toLowerCase()

function decodeSpotifyLocalPart(value: string): string | null {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '))
  } catch {
    return null
  }
}

export type ParsedSpotifyLocalUri = {
  artist: string
  album: string
  title: string
  duration: number
}

export function parseSpotifyLocalUri(uri: string): ParsedSpotifyLocalUri | null {
  if (!uri.startsWith('spotify:local:')) return null
  const parts = uri.split(':').slice(2)
  if (parts.length !== 4) return null
  const artist = decodeSpotifyLocalPart(parts[0])
  const album = decodeSpotifyLocalPart(parts[1])
  const title = decodeSpotifyLocalPart(parts[2])
  if (artist === null || album === null || title === null) return null
  const duration = parts[3].trim() === '' ? Number.NaN : Number(parts[3])
  if (!Number.isFinite(duration)) return null
  return { artist, album, title, duration }
}

export function formatPreparedTitle(title: string, version: string): string {
  const cleanTitle = title.trim()
  const cleanVersion = version.trim()
  if (!cleanVersion) return cleanTitle
  if (!cleanTitle) return cleanVersion
  if (norm(cleanTitle).includes(norm(cleanVersion))) return cleanTitle
  return `${cleanTitle} (${cleanVersion})`
}

export function buildPreparedTagPlan(
  localItems: readonly PlanItem[],
  collectionId: string,
): {
  albumTag: string
  tagsByRowId: Record<string, { artist: string; title: string; album: string }>
} {
  const albumTag = `VKSpot-${collectionId.slice(0, 8)}`
  const seenCounts = new Map<string, number>()
  const tagsByRowId: Record<string, { artist: string; title: string; album: string }> = {}
  for (const item of localItems) {
    const artist = item.artist.trim() || item.local?.artist.trim() || 'Unknown Artist'
    const title =
      formatPreparedTitle(item.title, item.version) || item.local?.title.trim() || 'Untitled'
    const key = `${norm(artist)}\u0000${norm(title)}`
    const count = (seenCounts.get(key) ?? 0) + 1
    seenCounts.set(key, count)
    const album = count === 1 ? albumTag : `${albumTag} #${count}`
    tagsByRowId[item.rowId] = { artist, title, album }
  }
  return { albumTag, tagsByRowId }
}

export function makePlan(
  collection: Collection,
  preparedByRowId?: Record<string, PreparedLocalTag>,
): PlanItem[] {
  return collection.rows
    .filter((r) => !r.working.excluded)
    .map((r) => {
      const w = r.working
      if (w.destination === 'spotify' && w.spotify)
        return {
          rowId: r.id,
          position: r.position,
          artist: w.artist,
          title: w.title,
          version: w.version,
          destination: 'spotify',
          uri: w.spotify.uri,
          local: null,
        }
      if (w.destination === 'local' && w.local)
        return {
          rowId: r.id,
          position: r.position,
          artist: w.artist,
          title: w.title,
          version: w.version,
          destination: 'local',
          uri: null,
          local: w.local,
          ...(preparedByRowId?.[r.id] ? { prepared: preparedByRowId[r.id] } : {}),
        }
      throw new Error(
        `Запись №${r.position} «${w.title}» не готова. Выбери совпадение, локальный файл или отметь «Исключить».`,
      )
    })
}

export function reconcilePrefix(expected: string[], actual: string[]): number {
  if (actual.length > expected.length || actual.some((uri, i) => uri !== expected[i]))
    throw new Error(
      'Состав плейлиста отличается от плана. Автоматическое продолжение остановлено для проверки.',
    )
  return actual.length
}

function localItemMatchesUri(
  item: PlanItem,
  parsed: ParsedSpotifyLocalUri,
  strictAlbum: boolean,
): boolean {
  const expectedArtist = item.prepared?.artist ?? item.local?.artist ?? ''
  const expectedTitle = item.prepared?.title ?? item.local?.title ?? ''
  const expectedDuration = item.prepared?.duration ?? item.local?.duration ?? null
  if (!expectedTitle.trim() || expectedDuration === null) return false
  if (norm(parsed.artist) !== norm(expectedArtist)) return false
  if (norm(parsed.title) !== norm(expectedTitle)) return false
  if (Math.abs(parsed.duration - expectedDuration) > 2) return false
  if (strictAlbum) {
    const expectedAlbum = item.prepared?.album ?? item.local?.album
    if (!expectedAlbum) return false
    return norm(parsed.album) === norm(expectedAlbum)
  }
  return true
}

function matchPlanToActual(plan: readonly PlanItem[], actual: readonly string[]) {
  const parsedActual = actual.map((uri) => parseSpotifyLocalUri(uri))
  const used = new Set<number>()
  const matchedUriByPlanIndex = new Array<string | null>(plan.length).fill(null)

  // Pass 1: exact Spotify catalog URIs and strict local (artist + album + title + duration).
  for (let p = 0; p < plan.length; p++) {
    const item = plan[p]
    if (item.destination === 'spotify') {
      const idx = actual.findIndex((uri, i) => !used.has(i) && uri === item.uri)
      if (idx >= 0) {
        used.add(idx)
        matchedUriByPlanIndex[p] = actual[idx]
      }
      continue
    }
    if (!item.prepared?.album && !item.local?.album) continue
    const idx = parsedActual.findIndex(
      (parsed, i) => !used.has(i) && parsed !== null && localItemMatchesUri(item, parsed, true),
    )
    if (idx >= 0) {
      used.add(idx)
      matchedUriByPlanIndex[p] = actual[idx]
    }
  }

  // Pass 2: fallback local matching by (artist + title + duration) for older plans or untouched M4A.
  for (let p = 0; p < plan.length; p++) {
    if (matchedUriByPlanIndex[p] !== null) continue
    const item = plan[p]
    if (item.destination !== 'local') continue
    const idx = parsedActual.findIndex(
      (parsed, i) => !used.has(i) && parsed !== null && localItemMatchesUri(item, parsed, false),
    )
    if (idx >= 0) {
      used.add(idx)
      matchedUriByPlanIndex[p] = actual[idx]
    }
  }

  return { matchedUriByPlanIndex, used }
}

/** Computes a live diff between the planned mixed collection and current Spotify playlist items. */
export function diffMixedPlaylist(
  plan: readonly PlanItem[],
  actual: readonly string[],
): PlaylistDiffReport {
  const { matchedUriByPlanIndex, used } = matchPlanToActual(plan, actual)
  const missingItems: PlaylistDiffMissingItem[] = []
  let catalogMissing = 0
  let matchedLocalCount = 0
  let expectedLocalCount = 0

  for (let i = 0; i < plan.length; i++) {
    const item = plan[i]
    const matched = matchedUriByPlanIndex[i] !== null
    if (item.destination === 'local') {
      expectedLocalCount++
      if (matched) matchedLocalCount++
    } else if (!matched) {
      catalogMissing++
    }
    if (!matched) {
      missingItems.push({
        rowId: item.rowId,
        position: item.position,
        artist: item.artist,
        title: item.title,
        version: item.version,
        destination: item.destination,
        ...(item.prepared?.filename ? { filename: item.prepared.filename } : {}),
        ...(item.prepared?.album ? { albumTag: item.prepared.album } : {}),
      })
    }
  }

  const extraUris = actual.filter((_uri, index) => !used.has(index))
  const catalogOk = catalogMissing === 0
  const catalogMismatchMessage = catalogOk
    ? undefined
    : `В плейлисте не хватает ${formatRecordsCount(catalogMissing)} из каталога Spotify.`

  return {
    actualCount: actual.length,
    expectedCount: plan.length,
    catalogOk,
    catalogMismatchMessage,
    matchedLocalCount,
    expectedLocalCount,
    missingItems,
    extraUris,
    readyToReorder:
      catalogOk &&
      missingItems.length === 0 &&
      extraUris.length === 0 &&
      actual.length === plan.length,
  }
}

export function mixedOrder(plan: PlanItem[], actual: string[]): string[] {
  if (actual.length !== plan.length)
    throw new Error(
      `В плейлисте ${formatRecordsCount(actual.length)}, в плане — ${formatCount(plan.length)}. Добавь все локальные записи, включая повторы, и удали посторонние записи.`,
    )
  const { matchedUriByPlanIndex } = matchPlanToActual(plan, actual)
  return plan.map((item, i) => {
    const matched = matchedUriByPlanIndex[i]
    if (!matched)
      throw new Error(
        `Не удалось однозначно связать запись №${item.position} с плейлистом. Для локальных файлов нужны корректные теги исполнителя, названия и длительность. Сверь запись вручную; перестановка не начата.`,
      )
    return matched
  })
}

export type ReorderMove = {
  rangeStart: number
  insertBefore: number
  rangeLength: number
}

/** Plans minimal contiguous block moves (range_length >= 1) to reorder `actual` into `desired`. */
export function planReorderMoves(
  actual: readonly string[],
  desired: readonly string[],
  maxRangeLength = 100,
): ReorderMove[] {
  if (actual.length !== desired.length) {
    throw new Error('Длина списка плейлиста не совпадает с планом.')
  }
  const working = [...actual]
  const moves: ReorderMove[] = []
  let position = 0
  while (position < desired.length) {
    if (working[position] === desired[position]) {
      position++
      continue
    }
    const from = working.indexOf(desired[position], position + 1)
    if (from < 0) {
      throw new Error('Состав плейлиста изменился во время расчёта порядка.')
    }
    let rangeLength = 1
    while (
      rangeLength < maxRangeLength &&
      from + rangeLength < working.length &&
      position + rangeLength < desired.length &&
      working[from + rangeLength] === desired[position + rangeLength]
    ) {
      rangeLength++
    }
    moves.push({
      rangeStart: from,
      insertBefore: position,
      rangeLength,
    })
    const moved = working.splice(from, rangeLength)
    working.splice(position, 0, ...moved)
    position += rangeLength
  }
  return moves
}
