import { defaultMatchingRules } from '../shared/defaults'
import type {
  LocalFileCompatibility,
  LocalFolderMatchReport,
  LocalMatchCandidate,
  LocalMatchReason,
  LocalRowMatch,
  MatchingRules,
  ScannedLocalFile,
  SpotifyTrack,
  TrackRow,
} from '../shared/types'
import { assessTrackCandidate } from './matching'
import { normalized } from './matching-normalize'

const TRACK_NUMBER_DOT_RE = /^\s*\d{1,3}\s*[.)\]]\s+/
const TRACK_NUMBER_DASH_RE = /^\s*\d{2,3}\s*[-–—]\s+(?=.*?\s[-–—]\s)/
const DOWNLOADER_NOISE_RE =
  /\s*[[(]\s*(?:(?:128|192|256|320)\s*kbps|mp3|flac|vk\.com|vk\.ru|zaycev\.net|muzmo\.ru|mp3party\.net)\s*[\])]\s*$/gi
const DASH_SEPARATOR_RE = /\s+[-–—]\s+/

/** Classifies whether an audio file can be used directly in Spotify Local Files. */
export function classifyLocalCompatibility(file: {
  ext: string
  codec: string
  lossless?: boolean
  artist: string
  title: string
}): LocalFileCompatibility {
  const ext = file.ext.toLowerCase()
  if (ext === '.mp3') return 'ready'
  if (ext === '.m4a') {
    if (file.lossless === true || /\balac\b|lossless/i.test(file.codec)) {
      return 'needs-transcode'
    }
    if (!file.artist.trim() || !file.title.trim()) {
      return 'needs-tags'
    }
    return 'ready'
  }
  return 'needs-transcode'
}

/** Parses common audio filename patterns as a fallback when embedded tags are missing. */
export function parseAudioFilename(fileName: string): { artist: string; title: string } {
  const dot = fileName.lastIndexOf('.')
  let stem = (dot > 0 ? fileName.slice(0, dot) : fileName).trim()
  stem = stem.replace(TRACK_NUMBER_DOT_RE, '')
  stem = stem.replace(TRACK_NUMBER_DASH_RE, '')
  let previous = ''
  while (stem !== previous) {
    previous = stem
    stem = stem.replace(DOWNLOADER_NOISE_RE, '').trim()
  }
  stem = stem.replace(/\s+/g, ' ').trim()
  if (!stem) return { artist: '', title: '' }

  const match = DASH_SEPARATOR_RE.exec(stem)
  if (match && match.index > 0) {
    const artist = stem.slice(0, match.index).trim()
    const title = stem.slice(match.index + match[0].length).trim()
    if (artist && title) return { artist, title }
  }

  const normalizedUnderscores = stem.replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
  const underscoreDash = DASH_SEPARATOR_RE.exec(normalizedUnderscores)
  if (underscoreDash && underscoreDash.index > 0) {
    const artist = normalizedUnderscores.slice(0, underscoreDash.index).trim()
    const title = normalizedUnderscores
      .slice(underscoreDash.index + underscoreDash[0].length)
      .trim()
    if (artist && title) return { artist, title }
  }

  return { artist: '', title: stem }
}

type PreparedLocalEntry = {
  file: ScannedLocalFile
  tagTrack: SpotifyTrack | null
  filenameTrack: SpotifyTrack | null
  searchTokens: Set<string>
}

function tokenizeForPreFilter(value: string, rules: MatchingRules): string[] {
  const norm = normalized(value, rules)
  if (!norm) return []
  return norm.split(' ').filter((token) => token.length >= 2)
}

function titlesShareSignificantTokens(
  rowTitle: string,
  candTitle: string,
  rules: MatchingRules,
): boolean {
  const rowTokens = tokenizeForPreFilter(rowTitle, rules)
  const candTokens = tokenizeForPreFilter(candTitle, rules)
  if (!rowTokens.length || !candTokens.length) return false
  const candSet = new Set(candTokens)
  let shared = 0
  for (const token of rowTokens) {
    if (candSet.has(token)) shared++
  }
  const minLen = Math.min(rowTokens.length, candTokens.length)
  return shared > 0 && shared / minLen >= 0.5
}

function toSyntheticTrack(
  file: ScannedLocalFile,
  artist: string,
  title: string,
): SpotifyTrack | null {
  const cleanTitle = title.trim()
  if (!cleanTitle) return null
  return {
    uri: `spotify:track:${'0'.repeat(22)}`,
    title: cleanTitle,
    artists: artist.trim() ? [artist.trim()] : [],
    duration: file.duration ?? Number.NaN,
    url: '',
    album: file.album,
  }
}

function evaluateFileForRow(
  row: TrackRow,
  entry: PreparedLocalEntry,
  rules: MatchingRules,
): LocalMatchCandidate | null {
  let best: LocalMatchCandidate | null = null

  const consider = (track: SpotifyTrack | null, matchedBy: 'tags' | 'filename') => {
    if (!track) return
    const assessment = assessTrackCandidate(row, track, rules)
    if (!assessment.artistMatches && !assessment.titleMatches) return
    // Require at least title match OR (artist match with partial filename/title overlap).
    if (!assessment.titleMatches && !assessment.artistMatches) return
    const tagBonus = matchedBy === 'tags' ? 15 : 0
    const score = assessment.score + tagBonus
    if (!best || score > best.score) {
      best = {
        file: entry.file,
        matchedBy,
        artistMatches: assessment.artistMatches,
        titleMatches: assessment.titleMatches,
        versionConflict: assessment.versionConflict,
        durationDifference: assessment.durationDifference,
        score,
      }
    }
  }

  consider(entry.tagTrack, 'tags')
  consider(entry.filenameTrack, 'filename')
  return best
}

function isExactLocalCandidate(
  candidate: LocalMatchCandidate,
  sourceDuration: number | null,
  tolerance: number,
): boolean {
  if (!candidate.artistMatches || !candidate.titleMatches || candidate.versionConflict) {
    return false
  }
  if (candidate.durationDifference !== null) {
    return candidate.durationDifference <= tolerance
  }
  // Without duration verification, require embedded tags (filename-only goes to review).
  return sourceDuration === null && candidate.matchedBy === 'tags'
}

function diagnoseReviewReason(
  best: LocalMatchCandidate,
  exactCount: number,
  tolerance: number,
): LocalMatchReason {
  if (exactCount > 1) return 'ambiguous'
  if (best.artistMatches && best.titleMatches && !best.versionConflict) {
    if (best.durationDifference !== null && best.durationDifference > tolerance) return 'duration'
    if (best.matchedBy === 'filename') return 'filename-only'
  }
  if (best.artistMatches && best.versionConflict) return 'version'
  return 'partial'
}

/** Matches scanned local audio files to target collection rows using VKSpot's matching rules. */
export function matchLocalFilesToRows(
  rows: readonly TrackRow[],
  files: readonly ScannedLocalFile[],
  rules: MatchingRules = defaultMatchingRules,
  folderPath = '',
  skippedFileCount = 0,
): LocalFolderMatchReport {
  const tolerance = rules.extendedDurationTolerance ? 5 : 2

  const preparedFiles: PreparedLocalEntry[] = files.map((file) => {
    const parsedName = parseAudioFilename(file.fileName)
    const tagTrack = toSyntheticTrack(file, file.artist, file.title)
    const filenameTrack = toSyntheticTrack(file, parsedName.artist, parsedName.title)
    const tokens = new Set<string>([
      ...tokenizeForPreFilter(file.artist, rules),
      ...tokenizeForPreFilter(file.title, rules),
      ...tokenizeForPreFilter(parsedName.artist, rules),
      ...tokenizeForPreFilter(parsedName.title, rules),
    ])
    return { file, tagTrack, filenameTrack, searchTokens: tokens }
  })

  // Build an inverted token index when scanning large folders to stay fast on thousands of files.
  const useIndex = preparedFiles.length > 80
  const index = new Map<string, PreparedLocalEntry[]>()
  if (useIndex) {
    for (const entry of preparedFiles) {
      for (const token of entry.searchTokens) {
        let bucket = index.get(token)
        if (!bucket) {
          bucket = []
          index.set(token, bucket)
        }
        bucket.push(entry)
      }
    }
  }

  const exact: LocalRowMatch[] = []
  const review: LocalRowMatch[] = []
  const unmatched: LocalRowMatch[] = []

  for (const row of rows) {
    let pool: PreparedLocalEntry[]
    if (!useIndex) {
      pool = preparedFiles
    } else {
      const rowTokens = [
        ...tokenizeForPreFilter(row.working.title, rules),
        ...tokenizeForPreFilter(row.working.artist, rules),
      ]
      const seen = new Set<PreparedLocalEntry>()
      pool = []
      for (const token of rowTokens) {
        const bucket = index.get(token)
        if (!bucket) continue
        for (const entry of bucket) {
          if (!seen.has(entry)) {
            seen.add(entry)
            pool.push(entry)
          }
        }
      }
      // Fallback to full scan if transliteration/short titles produced no shared token hits.
      if (pool.length === 0 && preparedFiles.length <= 2000) {
        pool = preparedFiles
      }
    }

    const candidates: LocalMatchCandidate[] = []
    for (const entry of pool) {
      const match = evaluateFileForRow(row, entry, rules)
      if (!match) continue
      const candTitle =
        match.matchedBy === 'tags'
          ? entry.file.title
          : parseAudioFilename(entry.file.fileName).title
      const titleOverlap =
        match.titleMatches || titlesShareSignificantTokens(row.working.title, candTitle, rules)
      if (match.titleMatches || (match.artistMatches && titleOverlap)) {
        candidates.push(match)
      }
    }

    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      const aDiff = a.durationDifference ?? Number.POSITIVE_INFINITY
      const bDiff = b.durationDifference ?? Number.POSITIVE_INFINITY
      if (aDiff !== bDiff) return aDiff - bDiff
      const aReady = a.file.compatibility === 'ready' ? 1 : 0
      const bReady = b.file.compatibility === 'ready' ? 1 : 0
      if (bReady !== aReady) return bReady - aReady
      return a.file.fileName.localeCompare(b.file.fileName, 'ru')
    })

    const topCandidates = candidates.slice(0, 5)
    const best = topCandidates[0] ?? null
    const exactCandidates = topCandidates.filter((item) =>
      isExactLocalCandidate(item, row.source.duration, tolerance),
    )

    // Multiple exact candidates are unambiguous if they have matching duration and compatibility,
    // or if one strictly outranks the others by tags/duration.
    const unambiguousExact =
      exactCandidates.length === 1 ||
      (exactCandidates.length > 1 && exactCandidates[0].score > exactCandidates[1].score + 10)

    const baseRow: Omit<LocalRowMatch, 'kind' | 'reason'> = {
      rowId: row.id,
      position: row.position,
      artist: row.working.artist,
      title: row.working.title,
      version: row.working.version,
      sourceDuration: row.source.duration,
      best,
      candidates: topCandidates,
    }

    if (best && unambiguousExact && isExactLocalCandidate(best, row.source.duration, tolerance)) {
      exact.push({ ...baseRow, kind: 'exact', reason: 'exact' })
    } else if (best && (best.titleMatches || best.artistMatches)) {
      review.push({
        ...baseRow,
        kind: 'review',
        reason: diagnoseReviewReason(best, exactCandidates.length, tolerance),
      })
    } else {
      unmatched.push({ ...baseRow, kind: 'unmatched', reason: null })
    }
  }

  return {
    folderPath,
    scannedFileCount: files.length,
    skippedFileCount,
    exact,
    review,
    unmatched,
  }
}
