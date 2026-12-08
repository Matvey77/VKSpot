import type { MatchingRules } from './defaults'

export type { MatchingRules }

export type RawTrack = {
  id: string
  artist: string
  title: string
  duration: number | null
  availability: 'available' | 'blocked' | 'unknown'
  url: string
  rawText: string
}

export type SpotifyTrack = {
  uri: string
  title: string
  artists: string[]
  duration: number
  url: string
  album: string
}

export type LocalFileCompatibility = 'ready' | 'needs-tags' | 'needs-transcode'

export type LocalFile = {
  path: string
  sha256: string
  artist: string
  title: string
  album?: string
  duration: number | null
  codec: string
  container?: string
  lossless?: boolean
  bitrate: number | null
  size: number
  compatibility?: LocalFileCompatibility
}

export type Working = {
  artist: string
  title: string
  version: string
  excluded: boolean
  note: string
  spotify: SpotifyTrack | null
  local: LocalFile | null
  destination: 'unresolved' | 'spotify' | 'local'
  candidates: SpotifyTrack[]
  searchedQuery: string | null
  localPending: boolean
  reviewDeferred: boolean
}

export type TrackRow = {
  id: string
  position: number
  source: RawTrack
  working: Working
}

export type CompletenessReason =
  | 'verified'
  | 'end-of-list'
  | 'count-mismatch'
  | 'cancelled'
  | 'timeout'
  | 'gap'
  | 'page-changed'
  | 'limit'
  | 'file-import'
  | 'unknown'

export type Completeness = {
  expected: number | null
  status: 'verified-count' | 'unverified'
  message: string
  reason?: CompletenessReason
}

export type Collection = {
  id: string
  name: string
  importedAt: string
  origin: string
  completeness: Completeness
  sourceHash: string
  rows: TrackRow[]
}

export type Archive = {
  format: 'vkspot'
  version: 1
  collection: Collection
}

export type Settings = {
  clientId: string
  spotifyProxy: string
  useProxyForVK: boolean
  vkProxy: string
  matchingRules: MatchingRules
  playlistName: string
  searchDelayMs: number
  autoResumeSearch: boolean
  checkConnectionsOnStartup: boolean
  searchProvider: 'browser' | 'api'
  theme: 'light' | 'dark'
  ffmpegPath?: string
}

export type PreparedLocalTag = {
  artist: string
  title: string
  album: string
  duration: number | null
  filename: string
  transcoded: boolean
}

export type PlanItem = {
  rowId: string
  position: number
  artist: string
  title: string
  version: string
  destination: 'spotify' | 'local'
  uri: string | null
  local: LocalFile | null
  prepared?: PreparedLocalTag
}

export type ReconcilePhase = 'idle' | 'waiting-local' | 'reordering' | 'verified'

export type Job = {
  id: string
  collectionId: string
  kind: 'search' | 'transfer'
  state: 'paused' | 'running' | 'pausing' | 'complete' | 'failed' | 'needs-review'
  cursor: number
  total: number
  message: string
  playlistId?: string
  playlistName?: string
  localBundleFolder?: string
  localAlbumTag?: string
  reconcilePhase?: ReconcilePhase
  reconcileCursor?: number
  reconcileTotal?: number
  rowIds: string[]
  plan?: PlanItem[]
  retryAt?: number
  waitReason?: 'quota' | 'rate-limit'
  backgroundSearch?: boolean
  refreshSearchResults?: boolean
  autoResume?: boolean
  searchProvider?: 'browser' | 'api'
  createdAt: string
  updatedAt: string
}

export type JobStatus = Omit<Job, 'rowIds' | 'plan'>

export type SpotifyBrowserState = {
  state: 'idle' | 'searching' | 'attention'
  message: string
  reason?: 'verification' | 'load' | 'read'
  page?: {
    state: 'idle' | 'loading' | 'ready' | 'error'
    message: string
  }
}

export type ConnectionCheckOrigin =
  'startup' | 'manual' | 'window' | 'playback' | 'browser' | 'auth'

export type SpotifyWebStatus = {
  state: 'unknown' | 'checking' | 'reachable' | 'error'
  message?: string
  checkedAt?: string
  reason?: 'network' | 'geo' | 'rate-limit' | 'error'
  latencyMs?: number
  origin?: ConnectionCheckOrigin
}

export type SpotifyApiCheckState = 'disconnected' | 'checking' | 'connected' | 'expired' | 'error'

export type SpotifyConnectionStatus = {
  connected: boolean
  name: string
  hasSession?: boolean
  state?: SpotifyApiCheckState
  message?: string
  checkedAt?: string
  origin?: ConnectionCheckOrigin
  web?: SpotifyWebStatus
}

export type VKStatus = {
  state: 'unknown' | 'checking' | 'connected' | 'sign-in' | 'error'
  message?: string
  checkedAt?: string
  sessionExpired?: boolean
  origin?: ConnectionCheckOrigin
}

export type AppState = {
  collections: Collection[]
  jobs: Job[]
  settings: Settings
  spotify: SpotifyConnectionStatus
  vk?: VKStatus
  spotifyBrowser?: SpotifyBrowserState
  dataPath: string
}

export type ImportPreview = {
  name: string
  origin: string
  tracks: RawTrack[]
  completeness: Completeness
  restored?: Collection
  range?: {
    from: number
    to: number
  }
}

export type ExportFormat =
  'archive' | 'raw-json' | 'csv' | 'm3u8' | 'plan' | 'local-pending-txt' | 'local-pending-csv'

export type CollectionStage = 'review' | 'local' | 'verify' | 'transfer'

export type ScannedLocalFile = {
  path: string
  fileName: string
  ext: string
  artist: string
  title: string
  album: string
  duration: number | null
  codec: string
  container: string
  lossless: boolean
  bitrate: number | null
  size: number
  compatibility: LocalFileCompatibility
}

export type LocalMatchReason =
  'exact' | 'filename-only' | 'duration' | 'version' | 'ambiguous' | 'partial'

export type LocalMatchCandidate = {
  file: ScannedLocalFile
  matchedBy: 'tags' | 'filename'
  artistMatches: boolean
  titleMatches: boolean
  versionConflict: boolean
  durationDifference: number | null
  score: number
}

export type LocalRowMatch = {
  rowId: string
  position: number
  artist: string
  title: string
  version: string
  sourceDuration: number | null
  kind: 'exact' | 'review' | 'unmatched'
  reason: LocalMatchReason | null
  best: LocalMatchCandidate | null
  candidates: LocalMatchCandidate[]
}

export type LocalFolderMatchReport = {
  folderPath: string
  scannedFileCount: number
  skippedFileCount: number
  exact: LocalRowMatch[]
  review: LocalRowMatch[]
  unmatched: LocalRowMatch[]
}

export type FfmpegStatus = {
  available: boolean
  path: string
  version: string
  hasMp3Encoder: boolean
  error?: string
}

export type LocalPreflightIssue =
  'missing-file' | 'not-regular-file' | 'hash-changed' | 'unsupported-format' | 'missing-tags'

export type LocalPreflightItem = {
  rowId: string
  position: number
  artist: string
  title: string
  version: string
  path: string
  ext: string
  codec: string
  compatibility: LocalFileCompatibility
  issues: LocalPreflightIssue[]
  message: string
}

export type LocalPreflightReport = {
  totalLocal: number
  readyCount: number
  needsTranscodeCount: number
  needsTagsCount: number
  missingCount: number
  hashChangedCount: number
  duplicateCount: number
  ffmpeg: FfmpegStatus
  items: LocalPreflightItem[]
  blockingCount: number
}

export type PrepareLocalOptions = {
  targetParentDir?: string
  transcodeUnsupported?: boolean
  writeTags?: boolean
}

export type PrepareLocalProgressEvent = {
  processed: number
  total: number
  currentFile: string
  phase: 'copy' | 'transcode' | 'tag' | 'manifest'
}

export type RepeatManualItem = {
  position: number
  artist: string
  title: string
  count: number
}

export type PreparedBundleResult = {
  folderPath: string
  albumTag: string
  preparedCount: number
  transcodedCount: number
  preparedByRowId: Record<string, PreparedLocalTag>
  repeatManualItems: RepeatManualItem[]
}

export type StartTransferOptions = {
  playlistName?: string
  localBundle?: {
    folderPath: string
    albumTag: string
    preparedByRowId: Record<string, PreparedLocalTag>
  }
}

export type PlaylistDiffMissingItem = {
  rowId: string
  position: number
  artist: string
  title: string
  version: string
  destination: 'spotify' | 'local'
  filename?: string
  albumTag?: string
}

export type PlaylistDiffReport = {
  actualCount: number
  expectedCount: number
  catalogOk: boolean
  catalogMismatchMessage?: string
  matchedLocalCount: number
  expectedLocalCount: number
  missingItems: PlaylistDiffMissingItem[]
  extraUris: string[]
  readyToReorder: boolean
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

export type VKExportProgress = {
  collected: number
  expected: number | null
  message: string
}

export type VKExtractOptions = {
  expectedCount?: number | null
  rangeFrom?: number | null
  rangeTo?: number | null
  limit?: number | null
}

export type VKPlayTrackRequest = {
  id?: string
  artist: string
  title: string
  duration?: number | null
  position?: number
  volume?: number
}

export type VKAudioStateEvent = {
  status: 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error'
  trackKey?: string | null
  elapsed?: number | null
  duration?: number | null
  advertising?: boolean
  message?: string
  error?: string
}

export type SpotifyPreviewResult =
  | { kind: 'audio'; mimeType: string; bytes: Uint8Array }
  | { kind: 'embed-only'; reason: string }
  | {
      kind: 'error'
      errorKind: 'network' | 'geo' | 'rate-limit' | 'unavailable' | 'timeout'
      message: string
    }

export type SpotifyEmbedErrorEvent = {
  trackId: string
  errorKind: 'network' | 'geo' | 'rate-limit' | 'unavailable' | 'timeout'
  message: string
}

export type ProxyTestResult =
  { ok: true; latencyMs: number; status: number } | { ok: false; error: string }
