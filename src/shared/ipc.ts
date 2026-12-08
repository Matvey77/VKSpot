import type { StateCursor, StateSync } from './sync'
import type {
  AppState,
  ExportFormat,
  FfmpegStatus,
  ImportPreview,
  LocalFolderMatchReport,
  LocalPreflightReport,
  PlaylistDiffReport,
  PrepareLocalOptions,
  PrepareLocalProgressEvent,
  PreparedBundleResult,
  ProxyTestResult,
  Result,
  Settings,
  SpotifyConnectionStatus,
  SpotifyEmbedErrorEvent,
  SpotifyPreviewResult,
  StartTransferOptions,
  VKAudioStateEvent,
  VKExportProgress,
  VKExtractOptions,
  VKPlayTrackRequest,
  VKStatus,
  Working,
} from './types'

export type IpcInvokeMap = {
  state: { args: []; result: AppState }
  syncState: { args: [cursor: StateCursor | null]; result: StateSync }
  previewImport: { args: []; result: ImportPreview | null }
  importCollection: { args: [preview: ImportPreview]; result: string }
  renameCollection: { args: [id: string, name: string]; result: void }
  deleteCollection: { args: [id: string]; result: void }
  reorderCollections: { args: [ids: string[]]; result: void }
  repairCollection: {
    args: [id: string, preview: ImportPreview]
    result: { preservedCount: number; addedCount: number; totalCount: number }
  }
  exportCollection: { args: [id: string, format: ExportFormat]; result: string | null }
  patchRows: { args: [collectionId: string, ids: string[], patch: Partial<Working>]; result: void }
  confirmMetadataMatches: { args: [collectionId: string, ids: string[]]; result: number }
  undo: { args: [collectionId: string]; result: boolean }
  linkFile: { args: [collectionId: string, rowId: string]; result: void }
  scanLocalFolder: {
    args: [
      collectionId: string,
      options?: { folderPath?: string; paths?: string[]; includeUnresolved?: boolean },
    ]
    result: LocalFolderMatchReport | null
  }
  batchLinkLocalFiles: {
    args: [collectionId: string, items: { rowId: string; path: string }[]]
    result: number
  }
  requestLocalPreview: { args: [filePath: string]; result: { url: string; mimeType: string } }
  inspectLocalPreflight: { args: [collectionId: string]; result: LocalPreflightReport }
  refreshLocalHashes: { args: [collectionId: string, rowIds: string[]]; result: number }
  detectFfmpeg: { args: [customPath?: string]; result: FfmpegStatus }
  pickFolder: { args: [title?: string]; result: string | null }
  prepareLocalBundle: {
    args: [collectionId: string, options?: PrepareLocalOptions]
    result: PreparedBundleResult | null
  }
  saveSettings: { args: [settings: Settings]; result: void }
  connectSpotify: { args: []; result: void }
  disconnectSpotify: { args: []; result: void }
  checkSpotifyConnection: { args: []; result: SpotifyConnectionStatus }
  showSpotifyBrowser: {
    args: [bounds: { x: number; y: number; width: number; height: number } | null, owner?: string]
    result: void
  }
  reloadSpotifyBrowser: { args: [owner?: string]; result: void }
  continueSearchInBrowser: { args: [id: string]; result: void }
  startSearch: {
    args: [collectionId: string, rowIds: string[], background?: boolean]
    result: string
  }
  startTransfer: { args: [collectionId: string, options?: StartTransferOptions]; result: string }
  controlJob: { args: [id: string, action: 'pause' | 'resume']; result: void }
  archiveJob: { args: [id: string]; result: void }
  archiveFinishedJobs: { args: []; result: number }
  inspectPlaylistDiff: { args: [id: string]; result: PlaylistDiffReport }
  reconcileMixed: { args: [id: string]; result: void }
  recoverPlaylist: { args: [id: string, playlistId: string]; result: void }
  openVK: { args: []; result: void }
  checkVKConnection: { args: []; result: VKStatus }
  openVKReports: { args: []; result: void }
  extractVK: { args: [options?: VKExtractOptions]; result: ImportPreview }
  cancelVKExtraction: { args: []; result: void }
  clearVK: { args: []; result: void }
  prepareLocal: { args: [id: string]; result: string | null }
  openSpotifyDesktop: { args: [playlistId?: string]; result: void }
  openPreparedFolder: { args: [folderPath: string]; result: void }
  openExternal: { args: [url: string]; result: void }
  playVKTrack: { args: [track: VKPlayTrackRequest]; result: { playing: boolean; error?: string } }
  pauseVKTrack: { args: []; result: { playing: boolean } }
  resumeVKTrack: { args: []; result: { playing: boolean } }
  seekVKTrack: { args: [seconds: number]; result: { ok: boolean; elapsed?: number | null } }
  setVKVolume: { args: [volume: number]; result: { volume: number } }
  loadSpotifyPreview: { args: [trackId: string]; result: SpotifyPreviewResult }
  testProxy: { args: [proxyUrl: string, target?: 'spotify' | 'vk']; result: ProxyTestResult }
}

export type IpcEventMap = {
  change: []
  'vk-progress': [progress: VKExportProgress | null]
  'vk-audio-progress': [message: string]
  'vk-audio-state': [state: VKAudioStateEvent]
  'spotify-embed-error': [event: SpotifyEmbedErrorEvent]
  'inspector-escape': []
  'local-prepare-progress': [progress: PrepareLocalProgressEvent | null]
}

export type Bridge = {
  getPathForFile(file: File): string
  onChange(callback: () => void): () => void
  onVKProgress(callback: (progress: VKExportProgress | null) => void): () => void
  onVKAudioProgress(callback: (message: string) => void): () => void
  onVKAudioState(callback: (state: VKAudioStateEvent) => void): () => void
  onSpotifyEmbedError(callback: (event: SpotifyEmbedErrorEvent) => void): () => void
  onInspectorEscape(callback: () => void): () => void
  onLocalPrepareProgress(callback: (progress: PrepareLocalProgressEvent | null) => void): () => void
} & {
  [K in keyof IpcInvokeMap]: (
    ...args: IpcInvokeMap[K]['args']
  ) => Promise<Result<IpcInvokeMap[K]['result']>>
}

declare global {
  interface Window {
    vkspot: Bridge
  }
}
