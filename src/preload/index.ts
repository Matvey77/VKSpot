import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Bridge, IpcEventMap, IpcInvokeMap } from '../shared/ipc'
import type { Result } from '../shared/types'

function invoke<K extends keyof IpcInvokeMap>(
  method: K,
  ...args: IpcInvokeMap[K]['args']
): Promise<Result<IpcInvokeMap[K]['result']>> {
  return ipcRenderer.invoke('vkspot:' + method, ...args)
}

function subscribe<K extends keyof IpcEventMap>(
  channel: K,
  callback: (...args: IpcEventMap[K]) => void,
): () => void {
  if (typeof callback !== 'function') return () => {}
  const eventName = 'vkspot:' + channel
  const listener = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => {
    callback(...(args as IpcEventMap[K]))
  }
  ipcRenderer.on(eventName, listener)
  return () => ipcRenderer.removeListener(eventName, listener)
}

const bridge: Bridge = {
  getPathForFile: (file) => webUtils.getPathForFile(file),
  state: () => invoke('state'),
  syncState: (cursor) => invoke('syncState', cursor),
  previewImport: () => invoke('previewImport'),
  importCollection: (p) => invoke('importCollection', p),
  renameCollection: (id, name) => invoke('renameCollection', id, name),
  deleteCollection: (id) => invoke('deleteCollection', id),
  reorderCollections: (ids) => invoke('reorderCollections', ids),
  repairCollection: (id, p) => invoke('repairCollection', id, p),
  exportCollection: (id, f) => invoke('exportCollection', id, f),
  patchRows: (id, ids, p) => invoke('patchRows', id, ids, p),
  confirmMetadataMatches: (id, ids) => invoke('confirmMetadataMatches', id, ids),
  undo: (id) => invoke('undo', id),
  linkFile: (id, row) => invoke('linkFile', id, row),
  scanLocalFolder: (id, options) => invoke('scanLocalFolder', id, options),
  batchLinkLocalFiles: (id, items) => invoke('batchLinkLocalFiles', id, items),
  requestLocalPreview: (filePath) => invoke('requestLocalPreview', filePath),
  inspectLocalPreflight: (id) => invoke('inspectLocalPreflight', id),
  refreshLocalHashes: (id, rowIds) => invoke('refreshLocalHashes', id, rowIds),
  detectFfmpeg: (customPath) => invoke('detectFfmpeg', customPath),
  pickFolder: (title) => invoke('pickFolder', title),
  prepareLocalBundle: (id, options) => invoke('prepareLocalBundle', id, options),
  saveSettings: (s) => invoke('saveSettings', s),
  connectSpotify: () => invoke('connectSpotify'),
  disconnectSpotify: () => invoke('disconnectSpotify'),
  checkSpotifyConnection: () => invoke('checkSpotifyConnection'),
  showSpotifyBrowser: (bounds, owner) => invoke('showSpotifyBrowser', bounds, owner),
  reloadSpotifyBrowser: (owner) => invoke('reloadSpotifyBrowser', owner),
  continueSearchInBrowser: (id) => invoke('continueSearchInBrowser', id),
  startSearch: (id, rows, background) => invoke('startSearch', id, rows, background),
  startTransfer: (id, options) => invoke('startTransfer', id, options),
  controlJob: (id, a) => invoke('controlJob', id, a),
  archiveJob: (id) => invoke('archiveJob', id),
  archiveFinishedJobs: () => invoke('archiveFinishedJobs'),
  inspectPlaylistDiff: (id) => invoke('inspectPlaylistDiff', id),
  reconcileMixed: (id) => invoke('reconcileMixed', id),
  recoverPlaylist: (id, playlistId) => invoke('recoverPlaylist', id, playlistId),
  openVK: () => invoke('openVK'),
  checkVKConnection: () => invoke('checkVKConnection'),
  openVKReports: () => invoke('openVKReports'),
  extractVK: (options) => invoke('extractVK', options),
  cancelVKExtraction: () => invoke('cancelVKExtraction'),
  clearVK: () => invoke('clearVK'),
  prepareLocal: (id) => invoke('prepareLocal', id),
  openSpotifyDesktop: (playlistId) => invoke('openSpotifyDesktop', playlistId),
  openPreparedFolder: (folderPath) => invoke('openPreparedFolder', folderPath),
  openExternal: (url) => invoke('openExternal', url),
  playVKTrack: (track) => invoke('playVKTrack', track),
  pauseVKTrack: () => invoke('pauseVKTrack'),
  resumeVKTrack: () => invoke('resumeVKTrack'),
  seekVKTrack: (seconds) => invoke('seekVKTrack', seconds),
  setVKVolume: (volume) => invoke('setVKVolume', volume),
  loadSpotifyPreview: (trackId) => invoke('loadSpotifyPreview', trackId),
  testProxy: (url, target) => invoke('testProxy', url, target),
  onChange: (callback) => subscribe('change', callback),
  onVKProgress: (callback) => subscribe('vk-progress', callback),
  onVKAudioProgress: (callback) => subscribe('vk-audio-progress', callback),
  onVKAudioState: (callback) => subscribe('vk-audio-state', callback),
  onSpotifyEmbedError: (callback) => subscribe('spotify-embed-error', callback),
  onInspectorEscape: (callback) => subscribe('inspector-escape', callback),
  onLocalPrepareProgress: (callback) => subscribe('local-prepare-progress', callback),
}
contextBridge.exposeInMainWorld('vkspot', bridge)
